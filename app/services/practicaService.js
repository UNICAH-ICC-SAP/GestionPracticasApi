'use strict';

const db = require('../config/db');
const rules = require('./practicaRules');
const { canAccessStudent } = require('./accessService');
const mail = require('./practicaMailService');

function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function id(value) {
    if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) fail(400, 'La terna no es válida.');
    return Number(value);
}
async function access(user, ternaId, transaction, lock = false) {
    const terna = await db.terna.findByPk(id(ternaId), { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) });
    if (!terna || !await canAccessStudent(user, terna.alumnoId)) fail(403, 'No tienes acceso a esta terna.');
    return terna;
}
async function documents(terna, transaction) {
    const processes = await db.terna.findAll({ where: { alumnoId: terna.alumnoId }, attributes: ['ternaId'], transaction,
        ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
    if (processes.length !== 1 || Number(processes[0].ternaId) !== Number(terna.ternaId)) {
        fail(409, 'La documentación del alumno no puede atribuirse a una única terna. Requiere revisión administrativa.');
    }
    return db.file.findAll({ where: { userId: terna.alumnoId, fileTypeId: { [db.Sequelize.Op.in]: [1, 2, 3, 4, 5, 6, 7, 8] } },
        order: [['archivoId', 'DESC']], transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
}
function data(row, now = new Date()) {
    return row ? { ...rules.practiceIndicators(row, now), supervisorDocenteId: row.supervisorDocenteId,
        supervisadaEn: row.supervisadaEn, observacion: row.observacion, historial: row.historial || [] } : null;
}
async function advance(row, transaction, now) {
    const estado = rules.practiceState(row, now);
    if (estado && row.estado !== estado) await row.update({ estado,
        historial: [...(row.historial || []), { accion: 'transicion', anterior: row.estado, estado, fecha: now.toISOString(), automatico: true }] }, { transaction });
    return data(row, now);
}
async function reminders(row, terna, transaction, now) {
    const indicators = rules.practiceIndicators(row, now);
    if (indicators.supervisionPendiente) await mail.queue(terna, 'SUPERVISION', `${terna.ternaId}:${row.fecha_final}`, ['student', 'coordina'], transaction, now);
    if (indicators.puedeEntregarMonografia) {
        const mono = await db.file.findOne({ where: { userId: terna.alumnoId, fileTypeId: 6 }, transaction });
        if (!mono || mono.status !== 'UPLOADED') await mail.queue(terna, 'MONOGRAFIA_HABILITADA',
            `${terna.ternaId}:${row.fecha_final}`, ['student'], transaction, now);
    }
    const files = await documents(terna, transaction);
    if ([1, 2, 3, 4, 5].some(type => rules.administrativeStatus(files.find(file => Number(file.fileTypeId) === type)) !== 'APROBADO')) {
        await mail.queue(terna, 'DOCUMENTACION', `${terna.ternaId}`, ['admin'], transaction, now);
    }
}
async function configure(user, ternaId, body, now = new Date()) {
    if (Number(user.roleId) !== 1) fail(403, 'Solo el coordinador académico puede configurar las fechas de práctica.');
    const values = rules.validateDates(body, now);
    return db.sequelizeInstance.transaction(async transaction => {
        const terna = await access(user, ternaId, transaction, true);
        let row = await db.practica.findByPk(terna.ternaId, { transaction, lock: transaction.LOCK.UPDATE });
        const mono = await db.file.findOne({ where: { userId: terna.alumnoId, fileTypeId: 6 }, transaction });
        if (row && mono?.status === 'UPLOADED' && mono.revision?.etapa !== 'defensa' &&
            row.fecha_final !== values.fecha_final && rules.daysBefore(values.fecha_final, 14) > rules.localDate(now)) {
            fail(409, 'La nueva fecha pospone una revisión en curso. Se conserva el proceso hasta definir el tratamiento de sus correcciones.');
        }
        const changes = { fecha_inicio: values.fecha_inicio, fecha_final: values.fecha_final,
            estado: row?.estado || (values.iniciada ? 'INICIADA' : 'PENDIENTE_DE_INICIO') };
        const entry = { accion: row ? 'fechas' : 'creacion', usuario: user.userId, fecha: now.toISOString(),
            fecha_inicio: values.fecha_inicio, fecha_final: values.fecha_final, iniciada: values.iniciada };
        const created = !row;
        if (row) await row.update({ ...changes, historial: [...row.historial, entry] }, { transaction });
        else row = await db.practica.create({ ternaId: terna.ternaId, ...changes, historial: [entry],
            supervisorDocenteId: null, supervisadaEn: null, observacion: null }, { transaction });
        const result = await advance(row, transaction, now);
        if (created) await mail.queue(terna, 'TERNA', String(terna.ternaId), ['members'], transaction, now);
        await reminders(row, terna, transaction, now);
        return { ternaId: terna.ternaId, practica: result };
    });
}
async function supervise(user, ternaId, body, now = new Date()) {
    if (Number(user.roleId) !== 2) fail(403, 'Solo el coordinador de terna puede confirmar la supervisión.');
    const observacion = typeof body.observacion === 'string' ? body.observacion.trim() : '';
    if (observacion.length > 2000) fail(400, 'La observación admite hasta 2000 caracteres.');
    return db.sequelizeInstance.transaction(async transaction => {
        const terna = await access(user, ternaId, transaction, true);
        const coordinator = await db.detalleTerna.findOne({ where: { ternaId: terna.ternaId, docenteId: user.userId, rol: 'coordina' }, transaction });
        if (!coordinator) fail(403, 'No eres el coordinador de esta terna.');
        const row = await db.practica.findByPk(terna.ternaId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!row || rules.practiceState(row, now) === 'PENDIENTE_DE_INICIO') fail(409, 'La práctica debe estar configurada e iniciada.');
        if (!row.supervisadaEn) await row.update({ supervisorDocenteId: user.userId, supervisadaEn: now, observacion,
            historial: [...row.historial, { accion: 'supervision', usuario: user.userId, observacion, fecha: now.toISOString() }] }, { transaction });
        return { ternaId: terna.ternaId, practica: await advance(row, transaction, now) };
    });
}
async function read(user, ternaId, now = new Date()) {
    const terna = await access(user, ternaId);
    const [row, files, details] = await Promise.all([db.practica.findByPk(terna.ternaId), documents(terna),
        db.detalleTerna.findAll({ where: { ternaId: terna.ternaId } })]);
    return { ternaId: terna.ternaId, practica: data(row, now), monografia: rules.monographState(files.find(file => Number(file.fileTypeId) === 6)),
        requisitos: rules.defenseRequirements(row, files, now), puedeEditar: Number(user.roleId) === 1,
        puedeSupervisar: Number(user.roleId) === 2 && details.some(detail => detail.rol === 'coordina' && String(detail.docenteId) === String(user.userId)) &&
            Boolean(row && !row.supervisadaEn && rules.practiceState(row, now) === 'INICIADA') };
}
async function processBatch(now = new Date(), limit = 25, cursor = 0) {
    const rows = await db.practica.findAll({ where: { ternaId: { [db.Sequelize.Op.gt]: cursor } }, order: [['ternaId', 'ASC']],
        attributes: ['ternaId'], limit });
    for (const candidate of rows) {
        try {
            await db.sequelizeInstance.transaction(async transaction => {
                const terna = await db.terna.findByPk(candidate.ternaId, { transaction, lock: transaction.LOCK.UPDATE });
                const row = await db.practica.findByPk(candidate.ternaId, { transaction, lock: transaction.LOCK.UPDATE });
                if (!terna || !row) return;
                await advance(row, transaction, now); await reminders(row, terna, transaction, now);
            });
        } catch { console.error('No se completó una operación automática de práctica.'); }
    }
    return rows.length === limit ? Number(rows[rows.length - 1].ternaId) : 0;
}

module.exports = { access, id, data, documents, read, configure, supervise, processBatch };
