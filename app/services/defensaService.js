'use strict';

const db = require('../config/db');
const { canAccessStudent } = require('./accessService');
const { effectiveClass } = require('./availabilityRules');
const { randomUUID } = require('node:crypto');
const practice = require('./practicaService');
const rules = require('./practicaRules');
const mail = require('./practicaMailService');

function minutes(time) {
    const match = /^(\d{2}):(\d{2})(?::[0-5]\d)?$/.exec(time || '');
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return NaN;
    return Number(match[1]) * 60 + Number(match[2]);
}

function time(value) {
    return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function overlaps(start, end, otherStart, otherEnd) {
    return start < otherEnd && end > otherStart;
}

function covers(rows, start, end) {
    let cursor = start;
    for (const row of rows.slice().sort((a, b) => minutes(a.franja_inicio) - minutes(b.franja_inicio))) {
        const from = minutes(row.franja_inicio);
        const to = minutes(row.franja_fin);
        if (from <= cursor && to > cursor) cursor = to;
        if (cursor >= end) return true;
    }
    return false;
}

function available(context, start, end, exceptional = false) {
    return context.docentes.every(id => {
        if (!exceptional && !covers(context.disponibilidad.filter(row => String(row.docenteId) === id && Number(row.disponible) === 1), start, end)) return false;
        if (context.clases.some(row => String(row.docenteId) === id &&
            context.dia >= row.dia_inicio && context.dia <= row.dia_final &&
            overlaps(start, end, minutes(row.hora_inicio), minutes(row.hora_final)))) return false;
        return !context.reservas.some(row => row.docentes.map(String).includes(id) && overlaps(start, end, minutes(row.inicio), minutes(row.fin)));
    });
}

async function context(user, ternaId, fecha, transaction, { ignoreRequest, requireMonograph = true, now = new Date() } = {}) {
    ternaId = practice.id(ternaId);
    if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(fecha)) ||
        new Date(fecha).toISOString().slice(0, 10) !== fecha) throw { status: 400, message: 'Fecha no válida.' };
    const terna = await db.terna.findByPk(ternaId, { transaction });
    if (!terna || !await canAccessStudent(user, terna.alumnoId)) throw { status: 403, message: 'No tienes acceso a la terna.' };
    const details = await db.detalleTerna.findAll({ where: { ternaId }, transaction });
    if (details.length !== 3 || ['tecnico', 'estilo', 'coordina'].some(rol => details.filter(row => row.rol === rol).length !== 1) ||
        new Set(details.map(row => String(row.docenteId))).size !== 3) {
        throw { status: 409, message: 'La terna debe tener tres docentes distintos con sus roles asignados.' };
    }
    const docentes = details.map(row => String(row.docenteId)).sort();
    if (transaction) {
        // Las reservas y los cambios de disponibilidad se serializan por los tres docentes.
        await db.docente.findAll({ where: { docenteId: docentes }, order: [['docenteId', 'ASC']], transaction, lock: transaction.LOCK.UPDATE });
        await terna.reload({ transaction, lock: transaction.LOCK.UPDATE });
        const current = await db.detalleTerna.findAll({ where: { ternaId }, transaction, lock: transaction.LOCK.UPDATE });
        if (current.length !== details.length || current.some(row => !details.some(previous =>
            String(previous.docenteId) === String(row.docenteId) && previous.rol === row.rol))) {
            throw { status: 409, message: 'Los integrantes cambiaron durante la operación. Actualiza la terna.' };
        }
    }
    const mono = await db.file.findOne({ where: { userId: terna.alumnoId, fileTypeId: 6 }, order: [['archivoId', 'DESC']], transaction });
    if (requireMonograph && (mono?.revision?.etapa !== 'defensa' || mono.fileStatus !== 'DELIVERED' || mono.status !== 'UPLOADED')) {
        throw { status: 409, message: 'La monografía debe ser aprobada por técnico, estilos y coordinador antes de planificar la defensa.' };
    }
    const periods = await db.periodos.findAll({ transaction });
    const [disponibilidad, clases, scheduled] = await Promise.all([
        db.horario_disponibilidad.findAll({ where: { docenteId: docentes, tipo: 'defensa', fecha }, transaction }),
        db.detalle_periodo.findAll({ where: { docenteId: docentes }, transaction }),
        db.terna.findAll({ transaction })
    ]);
    const provisional = await db.defensaSolicitud.findAll({ where: { fecha, estado: 'SOLICITADA', venceEn: { [db.Sequelize.Op.gt]: now } }, transaction });
    const reservas = [...scheduled.map(row => row.defensa).filter(row => row && row.fecha === fecha && (!ignoreRequest || row.solicitudId !== ignoreRequest)),
        ...provisional.filter(row => row.solicitudId !== ignoreRequest).map(row => ({
            docentes: row.participantes.map(person => String(person.docenteId)), inicio: row.inicio, fin: row.fin
        }))];
    const clasesEnFecha = clases.filter(row => effectiveClass(row, periods.find(period => period.id_periodo === row.id_periodo), fecha));
    return { terna, details, docentes, disponibilidad, clases: clasesEnFecha, reservas, dia: new Date(`${fecha}T12:00:00Z`).getUTCDay() || 7 };
}

async function slots(user, ternaId, fecha, duracion, now = new Date()) {
    const duration = Number(duracion);
    if (!Number.isInteger(duration) || duration < 15 || duration > 240) throw { status: 400, message: 'Duración válida: entre 15 y 240 minutos.' };
    const data = await context(user, ternaId, fecha);
    await requireRequirements(data.terna, undefined, now);
    return slotList(data, duration, fecha, now);
}

function slotList(data, duration, fecha, now) {
    const result = [];
    // Además de la cuadrícula visual, conservar límites reales (p. ej. 08:05)
    // para no declarar inexistente una coincidencia que sí cubre la duración.
    const candidates = new Set(Array.from({ length: 144 }, (_, index) => index * 10));
    data.disponibilidad.forEach(row => candidates.add(minutes(row.franja_inicio)));
    data.clases.forEach(row => candidates.add(minutes(row.hora_final)));
    data.reservas.forEach(row => candidates.add(minutes(row.fin)));
    candidates.add(Math.floor((now.getTime() - Date.parse(`${fecha}T00:00:00-06:00`)) / 60000) + 1);
    for (const start of [...candidates].sort((a, b) => a - b)) {
        if (!Number.isInteger(start) || start < 0 || start + duration >= 1440) continue;
        if (Date.parse(`${fecha}T${time(start)}:00-06:00`) > now.getTime() && available(data, start, start + duration)) {
            result.push({ inicio: time(start), fin: time(start + duration) });
        }
    }
    return result;
}

async function schedule(user, body) {
    if (!body.solicitudId) fail(409, 'El alumno debe solicitar la defensa y los tres integrantes deben confirmar esa propuesta.');
    return respond(user, { ...body, aceptar: true });
}

function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function requestId(value) {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
        fail(400, 'La identidad de la solicitud no es válida.');
    }
    return value;
}
const activeStates = ['SOLICITADA', 'PROGRAMADA', 'PENDIENTE_DE_EVALUACION'];

async function requireRequirements(terna, transaction, now) {
    const row = await db.practica.findByPk(terna.ternaId, { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
    const result = rules.defenseRequirements(row, await practice.documents(terna, transaction), now);
    if (!result.habilitada) fail(409, result.pendientes.join(' '));
    return result;
}

function event(row, accion, user, now, extra = {}) {
    return [...(row.historial || []), { accion, usuario: user?.userId || null, fecha: now.toISOString(), ...extra }];
}
function isCoordinator(data, user) {
    return Number(user.roleId) === 2 && data.details.some(row => row.rol === 'coordina' && String(row.docenteId) === String(user.userId));
}
function sameParticipants(row, data) {
    return row.participantes.length === 3 && row.participantes.every(person =>
        data.details.some(detail => String(detail.docenteId) === String(person.docenteId) && detail.rol === person.rol));
}
function projection(row) {
    return { solicitudId: row.solicitudId, fecha: row.fecha, inicio: row.inicio.slice(0, 5), fin: row.fin.slice(0, 5),
        docentes: row.participantes.map(person => String(person.docenteId)), zonaHoraria: 'America/Tegucigalpa' };
}
async function expire(row, terna, transaction, now) {
    if (row.estado !== 'SOLICITADA' || new Date(row.venceEn) > now) return false;
    await row.update({ estado: 'VENCIDA', activaTernaId: null, historial: event(row, 'vencimiento', null, now) }, { transaction });
    await mail.queue(terna, 'VENCIDA', row.solicitudId, ['student'], transaction, now);
    return true;
}
async function request(user, body, now = new Date()) {
    const clock = arguments.length >= 3 ? () => now : () => new Date();
    if (Number(user.roleId) !== 3) fail(403, 'La solicitud de defensa corresponde al alumno.');
    let times = rules.proposalTimes(body, now);
    if (!['ORDINARIA', 'EXCEPCIONAL'].includes(body.modalidad)) fail(400, 'Selecciona la modalidad de propuesta.');
    return db.sequelizeInstance.transaction({ isolationLevel: db.Sequelize.Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async transaction => {
        const data = await context(user, body.ternaId, body.fecha, transaction, { now });
        now = clock(); times = rules.proposalTimes(body, now);
        if (String(data.terna.alumnoId) !== String(user.userId)) fail(403, 'La terna no corresponde al alumno.');
        await requireRequirements(data.terna, transaction, now);
        const previous = await db.defensaSolicitud.findAll({ where: { ternaId: data.terna.ternaId }, transaction, lock: transaction.LOCK.UPDATE });
        for (const row of previous) await expire(row, data.terna, transaction, now);
        if (data.terna.defensa || previous.some(row => activeStates.includes(row.estado) || row.resultado)) {
            fail(409, 'Ya existe una defensa, una solicitud activa o un resultado. La continuidad tras reprobación requiere un procedimiento administrativo aún diferido.');
        }
        const exceptional = body.modalidad === 'EXCEPCIONAL';
        if (exceptional && slotList(data, times.duracion, body.fecha, now).length) fail(409, 'Existen intervalos comunes para esa fecha y duración. Selecciona uno de ellos.');
        if (!available(data, minutes(times.inicio), minutes(times.fin), exceptional)) fail(409, 'El intervalo coincide con carga académica, defensa o reserva, o no cubre la disponibilidad.');
        let origin = null;
        if (body.alternativaDe) {
            const source = previous.find(row => row.solicitudId === body.alternativaDe && row.estado === 'RECHAZADA');
            if (!source?.alternativa || source.alternativa.fecha !== body.fecha || source.alternativa.inicio !== times.inicio || source.alternativa.fin !== times.fin) {
                fail(409, 'La alternativa no corresponde a una propuesta rechazada de esta terna.');
            }
            origin = source.solicitudId;
        }
        const teachers = await db.docente.findAll({ where: { docenteId: data.docentes }, attributes: ['docenteId', 'nombre'], transaction });
        const row = await db.defensaSolicitud.create({ solicitudId: randomUUID(), ternaId: data.terna.ternaId,
            alumnoId: data.terna.alumnoId, activaTernaId: data.terna.ternaId, fecha: body.fecha, ...times,
            modalidad: body.modalidad, estado: 'SOLICITADA', creadaEn: now, participantes: data.details.map(detail => ({
                docenteId: String(detail.docenteId), rol: detail.rol, nombre: teachers.find(teacher => String(teacher.docenteId) === String(detail.docenteId))?.nombre || null
            })), confirmaciones: [], evaluaciones: [], historial: [{ accion: 'solicitud', usuario: user.userId,
                fecha: now.toISOString(), alternativaDe: origin }], alternativa: null, realizacion: null, resultado: null }, { transaction });
        await mail.queue(data.terna, 'SOLICITUD', row.solicitudId, ['members'], transaction, now);
        return { solicitudId: row.solicitudId, estado: row.estado };
    });
}

async function respond(user, body, now = new Date()) {
    const clock = arguments.length >= 3 ? () => now : () => new Date();
    if (Number(user.roleId) !== 2 || typeof body.aceptar !== 'boolean') fail(403, 'Cada integrante debe aceptar o rechazar su propuesta.');
    const found = await db.defensaSolicitud.findByPk(requestId(body.solicitudId));
    if (!found) fail(404, 'Solicitud no encontrada.');
    const result = await db.sequelizeInstance.transaction({ isolationLevel: db.Sequelize.Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async transaction => {
        const data = await context(user, found.ternaId, found.fecha, transaction, { ignoreRequest: found.solicitudId, requireMonograph: false, now });
        const row = await db.defensaSolicitud.findByPk(body.solicitudId, { transaction, lock: transaction.LOCK.UPDATE });
        now = clock();
        if (!sameParticipants(row, data) || !row.participantes.some(person => String(person.docenteId) === String(user.userId))) fail(403, 'No perteneces a la propuesta vigente.');
        if (await expire(row, data.terna, transaction, now)) return { expired: true };
        if (row.estado !== 'SOLICITADA') fail(409, 'La solicitud ya no admite confirmaciones.');
        if (!body.aceptar) {
            const comentario = typeof body.comentario === 'string' ? body.comentario.trim() : '';
            if (!comentario || comentario.length > 2000) fail(400, 'Indica el motivo del rechazo (hasta 2000 caracteres).');
            let alternativa = null;
            if (body.alternativa) {
                const proposal = rules.proposalTimes(body.alternativa, now);
                alternativa = { fecha: body.alternativa.fecha, inicio: proposal.inicio, fin: proposal.fin, docenteId: user.userId };
            }
            await row.update({ estado: 'RECHAZADA', activaTernaId: null, alternativa,
                historial: event(row, 'rechazo', user, now, { comentario, alternativa }) }, { transaction });
            await mail.queue(data.terna, 'RECHAZADA', row.solicitudId, ['student'], transaction, now);
            if (alternativa) await mail.queue(data.terna, 'ALTERNATIVA', row.solicitudId, ['student'], transaction, now);
            return { solicitudId: row.solicitudId, estado: row.estado };
        }
        const current = row.confirmaciones.find(person => String(person.docenteId) === String(user.userId));
        if (current) return { solicitudId: row.solicitudId, estado: row.estado };
        const confirmaciones = [...row.confirmaciones, { docenteId: String(user.userId), fecha: now.toISOString(), solicitudId: row.solicitudId }];
        await requireRequirements(data.terna, transaction, now);
        if (!available(data, minutes(row.inicio), minutes(row.fin), row.modalidad === 'EXCEPCIONAL')) fail(409, 'La propuesta dejó de estar disponible. Consulta de nuevo su horario.');
        now = clock();
        if (await expire(row, data.terna, transaction, now)) return { expired: true };
        if (confirmaciones.length === 3) {
            now = clock();
            if (await expire(row, data.terna, transaction, now)) return { expired: true };
            if (data.terna.defensa) fail(409, 'Ya hay una defensa programada.');
            await row.update({ confirmaciones, estado: 'PROGRAMADA', historial: event(row, 'programacion', user, now) }, { transaction });
            await data.terna.update({ defensa: projection(row), idEstadoTerna: 4 }, { transaction });
            await mail.queue(data.terna, 'PROGRAMADA', row.solicitudId, ['student', 'members'], transaction, now);
        } else await row.update({ confirmaciones, historial: event(row, 'confirmacion', user, now) }, { transaction });
        return { solicitudId: row.solicitudId, estado: row.estado };
    });
    if (result.expired) fail(409, 'La solicitud venció y su reserva fue liberada.');
    return result;
}

async function cancel(user, ternaId, now = new Date()) {
    return db.sequelizeInstance.transaction(async transaction => {
        const current = await db.terna.findByPk(ternaId, { transaction });
        if (!current?.defensa) throw { status: 409, message: 'La terna no tiene una defensa agendada.' };
        const data = await context(user, ternaId, current.defensa.fecha, transaction, { requireMonograph: false, now });
        if (!isCoordinator(data, user)) fail(403, 'Solo el coordinador puede cancelar la defensa.');
        if (!data.terna.defensa || Number(data.terna.idEstadoTerna) !== 4 ||
            Date.parse(`${data.terna.defensa.fecha}T${data.terna.defensa.inicio.slice(0, 5)}:00-06:00`) <= now.getTime()) {
            throw { status: 409, message: 'Solo se puede cancelar una defensa futura.' };
        }
        const row = await currentRequest(data, transaction, now);
        if (row.realizacion || row.resultado || row.estado !== 'PROGRAMADA') fail(409, 'La defensa ya no admite cancelación.');
        await row.update({ estado: 'CANCELADA', activaTernaId: null, historial: event(row, 'cancelacion', user, now) }, { transaction });
        await data.terna.update({ defensa: null, idEstadoTerna: 3 }, { transaction });
        await mail.queue(data.terna, 'CANCELADA', row.solicitudId, ['student', 'members'], transaction, now);
        return { message: 'Defensa cancelada. Puedes elegir otro horario.' };
    });
}

function matchesProjection(terna, row) {
    return terna.defensa?.solicitudId === row.solicitudId && terna.defensa.fecha === row.fecha &&
        Array.isArray(terna.defensa.docentes) && typeof terna.defensa.inicio === 'string' && typeof terna.defensa.fin === 'string' &&
        terna.defensa.inicio.slice(0, 5) === row.inicio.slice(0, 5) && terna.defensa.fin.slice(0, 5) === row.fin.slice(0, 5) &&
        [...terna.defensa.docentes].map(String).sort().join(',') === row.participantes.map(person => String(person.docenteId)).sort().join(',');
}
async function currentRequest(data, transaction, now) {
    const projected = data.terna.defensa;
    if (!projected) fail(409, 'No existe una defensa programada.');
    if (projected.solicitudId) {
        const row = await db.defensaSolicitud.findByPk(projected.solicitudId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!row || !matchesProjection(data.terna, row)) fail(409, 'La proyección de la defensa no coincide con su solicitud. Requiere revisión administrativa.');
        return row;
    }
    // Regularización explícita al operar una reserva heredada; no se inventan confirmaciones anteriores.
    if (!Array.isArray(projected.docentes) || projected.docentes.map(String).sort().join(',') !== data.docentes.join(',') ||
        !Number.isInteger(minutes(projected.inicio)) || !Number.isInteger(minutes(projected.fin)) || minutes(projected.fin) <= minutes(projected.inicio)) {
        fail(409, 'La programación heredada no coincide con los integrantes u horario acreditados. Requiere revisión administrativa.');
    }
    const row = await db.defensaSolicitud.create({ solicitudId: randomUUID(), ternaId: data.terna.ternaId,
        alumnoId: data.terna.alumnoId, activaTernaId: data.terna.ternaId, fecha: projected.fecha,
        inicio: projected.inicio, fin: projected.fin, duracion: minutes(projected.fin) - minutes(projected.inicio),
        modalidad: 'HEREDADA', estado: 'PROGRAMADA', creadaEn: now,
        venceEn: new Date(`${projected.fecha}T${projected.inicio.slice(0, 5)}:00-06:00`),
        participantes: data.details.map(person => ({ docenteId: String(person.docenteId), rol: person.rol, nombre: null })),
        confirmaciones: [], evaluaciones: [], alternativa: null, realizacion: null, resultado: null,
        historial: [{ accion: 'programacion_heredada', fecha: now.toISOString(), origen: 'terna.defensa' }] }, { transaction });
    await data.terna.update({ defensa: projection(row) }, { transaction });
    return row;
}
async function realize(user, body, now = new Date()) {
    return db.sequelizeInstance.transaction(async transaction => {
        const terna = await practice.access(user, body.ternaId, transaction);
        if (!terna.defensa) fail(409, 'No hay una defensa programada.');
        const data = await context(user, terna.ternaId, terna.defensa.fecha, transaction, { requireMonograph: false, now });
        if (!isCoordinator(data, user)) fail(403, 'Solo el coordinador de terna confirma la realización.');
        const row = await currentRequest(data, transaction, now);
        if (body.solicitudId && row.solicitudId !== body.solicitudId) fail(409, 'La defensa seleccionada cambió.');
        if (!sameParticipants(row, data)) fail(409, 'Los integrantes cambiaron después de programar la defensa. Requiere revisión administrativa.');
        if (row.realizacion) return { solicitudId: row.solicitudId, estado: row.estado };
        if (row.estado !== 'PROGRAMADA' || Date.parse(`${row.fecha}T${row.fin.slice(0, 5)}:00-06:00`) > now.getTime()) fail(409, 'Confirma la realización después del horario programado.');
        await requireRequirements(data.terna, transaction, now);
        await row.update({ estado: 'PENDIENTE_DE_EVALUACION', realizacion: { usuario: user.userId, confirmadaEn: now.toISOString(), fecha: row.fecha },
            historial: event(row, 'realizacion', user, now) }, { transaction });
        await mail.queue(data.terna, 'EVALUACION', row.solicitudId, ['members'], transaction, now);
        return { solicitudId: row.solicitudId, estado: row.estado };
    });
}
async function evaluate(user, body, now = new Date()) {
    if (Number(user.roleId) !== 2 || typeof body.aprobado !== 'boolean' || typeof body.distincion !== 'boolean') fail(400, 'Indica aprobación y distinción como valores booleanos.');
    if (!body.aprobado && body.distincion) fail(400, 'Una evaluación reprobada no admite distinción.');
    return db.sequelizeInstance.transaction(async transaction => {
        const found = await db.defensaSolicitud.findByPk(requestId(body.solicitudId), { transaction });
        if (!found) fail(404, 'Solicitud no encontrada.');
        const data = await context(user, found.ternaId, found.fecha, transaction, { requireMonograph: false, now });
        const row = await db.defensaSolicitud.findByPk(body.solicitudId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!matchesProjection(data.terna, row)) fail(409, 'La proyección de la defensa cambió.');
        if (!sameParticipants(row, data)) fail(409, 'Los integrantes cambiaron después de programar la defensa.');
        if (!row.participantes.some(person => String(person.docenteId) === String(user.userId))) fail(403, 'No perteneces a esta defensa.');
        if (!row.realizacion || row.resultado || row.estado !== 'PENDIENTE_DE_EVALUACION') fail(409, 'La defensa no admite evaluaciones.');
        const previous = row.evaluaciones.find(vote => String(vote.docenteId) === String(user.userId));
        if (previous) {
            if (previous.aprobado !== body.aprobado || previous.distincion !== body.distincion) fail(409, 'Ya registraste una decisión para esta defensa.');
            return { solicitudId: row.solicitudId, estado: row.estado };
        }
        const evaluaciones = [...row.evaluaciones, { docenteId: String(user.userId), aprobado: body.aprobado, distincion: body.distincion, fecha: now.toISOString() }];
        rules.academicResult(evaluaciones, row.participantes.map(person => person.docenteId));
        await row.update({ evaluaciones, historial: event(row, 'evaluacion', user, now) }, { transaction });
        if (evaluaciones.length === 3) await mail.queue(data.terna, 'RESULTADO_PENDIENTE', row.solicitudId, ['coordina'], transaction, now);
        return { solicitudId: row.solicitudId, estado: row.estado };
    });
}
async function recordResult(user, body, now = new Date()) {
    return db.sequelizeInstance.transaction(async transaction => {
        const found = await db.defensaSolicitud.findByPk(requestId(body.solicitudId), { transaction });
        if (!found) fail(404, 'Solicitud no encontrada.');
        const data = await context(user, found.ternaId, found.fecha, transaction, { requireMonograph: false, now });
        const row = await db.defensaSolicitud.findByPk(body.solicitudId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!isCoordinator(data, user) || !sameParticipants(row, data)) fail(403, 'Solo el coordinador de esta defensa registra el resultado.');
        if (!matchesProjection(data.terna, row) || !row.realizacion) fail(409, 'Se requiere una defensa realizada y una proyección consistente.');
        const computed = rules.academicResult(row.evaluaciones, row.participantes.map(person => person.docenteId));
        if (!computed) fail(409, 'Faltan evaluaciones individuales.');
        if (body.resultado !== computed) fail(400, 'El resultado no corresponde a las tres evaluaciones.');
        if (!row.resultado) {
            await row.update({ resultado: { clasificacion: computed, usuario: user.userId, fecha: now.toISOString(),
                autorizacionPendiente: computed === 'REPROBADO' }, historial: event(row, 'resultado', user, now) }, { transaction });
            await data.terna.update({ idEstadoTerna: 5 }, { transaction });
            await mail.queue(data.terna, 'RESULTADO', row.solicitudId, ['student', 'admin'], transaction, now);
        }
        return { solicitudId: row.solicitudId, resultado: row.resultado };
    });
}
async function read(user, ternaId, now = new Date()) {
    const terna = await practice.access(user, ternaId);
    const rows = await db.defensaSolicitud.findAll({ where: { ternaId: terna.ternaId }, order: [['creadaEn', 'DESC']] });
    const details = await db.detalleTerna.findAll({ where: { ternaId: terna.ternaId } });
    const requirements = rules.defenseRequirements(await db.practica.findByPk(terna.ternaId), await practice.documents(terna), now);
    return { solicitudes: rows.map(row => {
        const value = row.get({ plain: true });
        return { ...value, estado: row.estado === 'SOLICITADA' && new Date(row.venceEn) <= now ? 'VENCIDA' : row.estado,
            confirmacionesRecibidas: row.confirmaciones.length,
            clasificacionPropuesta: row.realizacion ? rules.academicResult(row.evaluaciones, row.participantes.map(person => person.docenteId)) : null,
            advertencias: ['PROGRAMADA', 'PENDIENTE_DE_EVALUACION'].includes(row.estado) ? requirements.pendientes : [],
            proyeccionConsistente: !['PROGRAMADA', 'PENDIENTE_DE_EVALUACION'].includes(row.estado) || matchesProjection(terna, row) };
    }), defensaHeredada: terna.defensa && !terna.defensa.solicitudId ? terna.defensa : null,
    puedeRealizarHeredada: Number(user.roleId) === 2 && details.some(person => person.rol === 'coordina' && String(person.docenteId) === String(user.userId)),
    puedeSolicitar: Number(user.roleId) === 3 && requirements.habilitada && !terna.defensa &&
        !rows.some(row => row.resultado || (activeStates.includes(row.estado) && !(row.estado === 'SOLICITADA' && new Date(row.venceEn) <= now))),
    estadoInicial: requirements.habilitada ? 'PENDIENTE_DE_SOLICITUD' : 'NO_HABILITADA' };
}
async function expireBatch(now = new Date(), limit = 25) {
    const rows = await db.defensaSolicitud.findAll({ where: { estado: 'SOLICITADA', venceEn: { [db.Sequelize.Op.lte]: now } },
        order: [['venceEn', 'ASC']], limit, attributes: ['solicitudId', 'ternaId'] });
    for (const candidate of rows) {
        try {
            await db.sequelizeInstance.transaction(async transaction => {
                const terna = await db.terna.findByPk(candidate.ternaId, { transaction, lock: transaction.LOCK.UPDATE });
                const row = await db.defensaSolicitud.findByPk(candidate.solicitudId, { transaction, lock: transaction.LOCK.UPDATE });
                if (terna && row) await expire(row, terna, transaction, now);
            });
        } catch { console.error('No se pudo liberar una reserva de defensa vencida.'); }
    }
}

module.exports = { minutes, available, slots, schedule, cancel, request, respond, realize, evaluate, recordResult, read, expireBatch };
