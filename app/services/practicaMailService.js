'use strict';

const { randomUUID } = require('node:crypto');
const db = require('../config/db');
const email = require('./emailService');

const EVENTS = Object.freeze({
    TERNA: 'Asignación de terna',
    SUPERVISION: 'Supervisión de práctica pendiente', DOCUMENTACION: 'Documentación inicial pendiente',
    ENTREGA_ADMIN: 'Nueva entrega administrativa', CAMBIOS_ADMIN: 'Cambios administrativos solicitados',
    MONOGRAFIA_HABILITADA: 'Entrega de monografía habilitada', REVISION: 'Monografía pendiente de revisión',
    CAMBIOS_MONOGRAFIA: 'Cambios de monografía solicitados', CORRECCION: 'Corrección de monografía recibida',
    MONOGRAFIA_APROBADA: 'Monografía aprobada', SOLICITUD: 'Solicitud de defensa',
    RECHAZADA: 'Propuesta de defensa rechazada', VENCIDA: 'Propuesta de defensa vencida',
    ALTERNATIVA: 'Propuesta alternativa de defensa', PROGRAMADA: 'Defensa programada',
    EVALUACION: 'Evaluación académica pendiente', RESULTADO_PENDIENTE: 'Resultado académico pendiente de registro',
    RESULTADO: 'Resultado académico registrado', CANCELADA: 'Defensa cancelada'
});

async function recipients(terna, audiences, transaction) {
    const result = new Map();
    if (audiences.includes('student')) {
        const alumno = await db.alumno.findByPk(terna.alumnoId, { attributes: ['alumnoId', 'nombre', 'email'], transaction });
        if (alumno) result.set(String(alumno.alumnoId), { id: String(alumno.alumnoId), correo: alumno.email, ruta: '/terna' });
    }
    const details = await db.detalleTerna.findAll({ where: { ternaId: terna.ternaId }, transaction });
    const teacherIds = details.filter(row => audiences.includes('members') || audiences.includes(row.rol)).map(row => String(row.docenteId));
    if (audiences.includes('admin')) {
        const admins = await db.users.findAll({ where: { roleId: 1 }, attributes: ['userId'], transaction });
        teacherIds.push(...admins.map(row => String(row.userId)));
        admins.forEach(row => result.set(String(row.userId), { id: String(row.userId), correo: '', ruta: '/ternas/modificarTernas' }));
    }
    if (teacherIds.length) {
        const teachers = await db.docente.findAll({ where: { docenteId: [...new Set(teacherIds)] }, attributes: ['docenteId', 'email'], transaction });
        teachers.forEach(row => result.set(String(row.docenteId), { id: String(row.docenteId), correo: row.email,
            ruta: result.get(String(row.docenteId))?.ruta || '/ternas' }));
    }
    return [...result.values()];
}

async function queue(terna, event, identity, audiences, transaction, now = new Date()) {
    if (!EVENTS[event]) throw new Error('Evento de correo no reconocido.');
    for (const recipient of await recipients(terna, audiences, transaction)) {
        const correo = email.normalizeEmail(recipient.correo);
        const valid = email.isValidEmail(correo);
        await db.correoEvento.findOrCreate({ where: { clave: `${event}:${identity}:${recipient.id}` }, transaction,
            defaults: { eventoId: randomUUID(), clave: `${event}:${identity}:${recipient.id}`, destinatarioId: recipient.id,
                correo, accion: `GP005_${event}`, contexto: { evento: EVENTS[event], ternaId: terna.ternaId,
                    mensaje: 'Consulta los detalles y las acciones pendientes de tu proceso en la aplicación.', ruta: recipient.ruta },
                estado: valid ? 'PENDIENTE' : 'FALLIDO', intentos: 0, creadaEn: now, proximoIntento: now,
                leaseHasta: null, leaseId: null, error: valid ? null : 'DESTINATARIO_SIN_CORREO_VALIDO' } });
    }
}

async function processPending(now = new Date(), limit = 25, send = email.sendTemplate) {
    const { Op } = db.Sequelize;
    const candidates = await db.correoEvento.findAll({ where: {
        [Op.or]: [{ estado: 'PENDIENTE', proximoIntento: { [Op.lte]: now } },
            { estado: 'PROCESANDO', leaseHasta: { [Op.lte]: now } }]
    }, order: [['creadaEn', 'ASC']], limit, attributes: ['eventoId'] });
    for (const candidate of candidates) {
        try {
            let claimed;
            await db.sequelizeInstance.transaction(async transaction => {
                const row = await db.correoEvento.findByPk(candidate.eventoId, { transaction, lock: transaction.LOCK.UPDATE });
                if (!row || !((row.estado === 'PENDIENTE' && new Date(row.proximoIntento) <= now) ||
                    (row.estado === 'PROCESANDO' && row.leaseHasta && new Date(row.leaseHasta) <= now))) return;
                if (row.intentos >= 5) {
                    await row.update({ estado: 'FALLIDO', leaseId: null, leaseHasta: null, error: 'INTENTOS_AGOTADOS' }, { transaction });
                    return;
                }
                const leaseId = randomUUID();
                await row.update({ estado: 'PROCESANDO', leaseId, leaseHasta: new Date(now.getTime() + 5 * 60000), intentos: row.intentos + 1 }, { transaction });
                claimed = { ...row.get({ plain: true }), leaseId };
            });
            if (!claimed) continue;
            let failure;
            try { await send(claimed.accion, { ...claimed.contexto, correoDestino: claimed.correo }); }
            catch (error) { failure = error.status === 404 ? 'PLANTILLA_NO_CONFIGURADA' : 'ENTREGA_SMTP_NO_CONFIRMADA'; }
            await db.sequelizeInstance.transaction(async transaction => {
                const row = await db.correoEvento.findByPk(claimed.eventoId, { transaction, lock: transaction.LOCK.UPDATE });
                if (!row || row.leaseId !== claimed.leaseId || row.estado !== 'PROCESANDO') return;
                await row.update({ estado: failure ? (row.intentos >= 5 ? 'FALLIDO' : 'PENDIENTE') : 'ENVIADO',
                    enviadaEn: failure ? null : new Date(), leaseId: null, leaseHasta: null, error: failure || null,
                    proximoIntento: new Date(now.getTime() + Math.min(60, 2 ** row.intentos) * 60000) }, { transaction });
            });
        } catch { console.error('No se pudo procesar un evento de correo; se recuperará en un ciclo posterior.'); }
    }
}

module.exports = { EVENTS, queue, processPending };
