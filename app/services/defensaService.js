'use strict';

const db = require('../config/db');
const { canAccessStudent } = require('./accessService');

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

function available(context, start, end) {
    return context.docentes.every(id => {
        if (!covers(context.disponibilidad.filter(row => String(row.docenteId) === id && Number(row.disponible) === 1), start, end)) return false;
        if (context.clases.some(row => String(row.docenteId) === id &&
            context.dia >= row.dia_inicio && context.dia <= row.dia_final &&
            overlaps(start, end, minutes(row.hora_inicio), minutes(row.hora_final)))) return false;
        return !context.reservas.some(row => row.docentes.map(String).includes(id) && overlaps(start, end, minutes(row.inicio), minutes(row.fin)));
    });
}

async function context(user, ternaId, fecha, transaction) {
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
    }
    const mono = await db.file.findOne({ where: { userId: terna.alumnoId, fileTypeId: 6 }, order: [['archivoId', 'DESC']], transaction });
    if (mono?.revision?.etapa !== 'defensa' || mono.fileStatus !== 'DELIVERED' || mono.status !== 'UPLOADED') {
        throw { status: 409, message: 'La monografía debe ser aprobada por técnico, estilos y coordinador antes de planificar la defensa.' };
    }
    const periods = await db.periodos.findAll({ where: { fecha_inicio: { [db.Sequelize.Op.lte]: fecha }, fecha_final: { [db.Sequelize.Op.gte]: fecha } }, transaction });
    const [disponibilidad, clases, scheduled] = await Promise.all([
        db.horario_disponibilidad.findAll({ where: { docenteId: docentes, tipo: 'defensa', fecha }, transaction }),
        db.detalle_periodo.findAll({ where: { docenteId: docentes, id_periodo: periods.map(row => row.id_periodo) }, transaction }),
        db.terna.findAll({ where: { idEstadoTerna: 4 }, transaction })
    ]);
    const reservas = scheduled.map(row => row.defensa).filter(row => row && row.fecha === fecha);
    const clasesEnFecha = clases.filter(row => {
        const dates = /\[SAP (\d{4}-\d{2}-\d{2}) (\d{4}-\d{2}-\d{2})\]/.exec(row.observacion || '');
        return !dates || (dates[1] <= fecha && dates[2] >= fecha);
    });
    return { terna, details, docentes, disponibilidad, clases: clasesEnFecha, reservas, dia: new Date(`${fecha}T12:00:00Z`).getUTCDay() || 7 };
}

async function slots(user, ternaId, fecha, duracion) {
    const duration = Number(duracion);
    if (!Number.isInteger(duration) || duration < 15 || duration > 240) throw { status: 400, message: 'Duración válida: entre 15 y 240 minutos.' };
    const data = await context(user, ternaId, fecha);
    const result = [];
    for (let start = 0; start + duration < 1440; start += 10) {
        if (Date.parse(`${fecha}T${time(start)}:00-06:00`) > Date.now() && available(data, start, start + duration)) {
            result.push({ inicio: time(start), fin: time(start + duration) });
        }
    }
    return result;
}

async function schedule(user, body) {
    return db.sequelizeInstance.transaction({ isolationLevel: db.Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE }, async transaction => {
        const data = await context(user, body.ternaId, body.fecha, transaction);
        const coordinator = data.details.find(row => row.rol === 'coordina');
        if (String(coordinator.docenteId) !== String(user.userId)) throw { status: 403, message: 'Solo el coordinador puede agendar la defensa.' };
        const start = minutes(body.inicio);
        const end = minutes(body.fin);
        if (!Number.isInteger(start) || !Number.isInteger(end) || end - start < 15 || end - start > 240 ||
            Date.parse(`${body.fecha}T${time(start)}:00-06:00`) <= Date.now()) throw { status: 400, message: 'Horario futuro no válido (duración: 15 a 240 minutos).' };
        if (Number(data.terna.idEstadoTerna) !== 3 || data.terna.defensa) throw { status: 409, message: 'La terna ya tiene defensa o no está en revisión.' };
        if (!available(data, start, end)) throw { status: 409, message: 'El horario no está disponible para los tres docentes o coincide con clases u otra defensa.' };
        const defensa = { fecha: body.fecha, inicio: time(start), fin: time(end), docentes: data.docentes, zonaHoraria: 'America/Tegucigalpa' };
        await data.terna.update({ defensa, idEstadoTerna: 4 }, { transaction });
        return defensa;
    });
}

async function cancel(user, ternaId) {
    return db.sequelizeInstance.transaction(async transaction => {
        const current = await db.terna.findByPk(ternaId, { transaction });
        if (!current?.defensa) throw { status: 409, message: 'La terna no tiene una defensa agendada.' };
        const data = await context(user, ternaId, current.defensa.fecha, transaction);
        const coordinator = data.details.find(row => row.rol === 'coordina');
        if (String(coordinator.docenteId) !== String(user.userId)) throw { status: 403, message: 'Solo el coordinador puede cancelar la defensa.' };
        if (!data.terna.defensa || Number(data.terna.idEstadoTerna) !== 4 ||
            Date.parse(`${data.terna.defensa.fecha}T${data.terna.defensa.inicio}:00-06:00`) <= Date.now()) {
            throw { status: 409, message: 'Solo se puede cancelar una defensa futura.' };
        }
        await data.terna.update({ defensa: null, idEstadoTerna: 3 }, { transaction });
        return { message: 'Defensa cancelada. Puedes elegir otro horario.' };
    });
}

module.exports = { minutes, available, slots, schedule, cancel };
