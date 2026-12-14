'use strict';

const db = require('../config/db');
const { validDate, effectiveClass, overlap, subtract } = require('./availabilityRules');
const { effectiveSchedule } = require('./classScheduleService');

async function classes(user, docenteId, fecha) {
    if (![1, 2].includes(Number(user.roleId)) || typeof docenteId !== 'string' || !docenteId.trim() ||
        (Number(user.roleId) !== 1 && String(user.userId) !== docenteId)) {
        throw { status: 403, message: 'Solo puedes consultar tu propia disponibilidad.' };
    }
    if (!validDate(fecha)) throw { status: 400, message: 'Fecha no válida.' };
    const monday = new Date(`${fecha}T12:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() || 7) - 1));
    const dates = Array.from({ length: 6 }, (_, index) => {
        const date = new Date(monday);
        date.setUTCDate(date.getUTCDate() + index);
        return date.toISOString().slice(0, 10);
    });
    const [assignments, periods] = await Promise.all([
        db.detalle_periodo.findAll({ where: { docenteId }, include: [{ model: db.carrera_clase_bloque, as: 'ccb',
            include: [{ model: db.clases }] }] }),
        db.periodos.findAll()
    ]);
    const projected = assignments.flatMap(instance => {
        const row = instance.get ? instance.get({ plain: true }) : instance;
        if (String(row.docenteId) !== docenteId) return [];
        const period = periods.find(item => item.id_periodo === row.id_periodo);
        // The same daily rule used by defenses resolves metadata, discontinuous days and validity.
        const days = dates.flatMap((date, index) => effectiveClass(row, period, date) ? [index + 1] : []);
        if (!days.length) return [];
        const schedule = effectiveSchedule({ ...row, creditos: row.creditos ?? row.ccb?.clase?.creditos }, period);
        return [{ asignacionId: row.id_detalle, seccion: row.seccion, periodo: row.id_periodo,
            claseId: row.ccb?.clase?.id_clase || '', clase: row.ccb?.clase?.nombre_clase || '',
            inicio: row.hora_inicio, fin: row.hora_final, dias: days,
            creditos: typeof schedule.creditos === 'number' && Number.isInteger(schedule.creditos) && schedule.creditos >= 0
                ? schedule.creditos : null }];
    });
    return { docenteId, fecha, desde: dates[0], hasta: dates[5], clases: projected, zonaHoraria: 'America/Tegucigalpa' };
}

async function get(user, docenteId, fecha) {
    if (![1, 2].includes(Number(user.roleId)) || !docenteId ||
        (Number(user.roleId) !== 1 && String(user.userId) !== String(docenteId))) {
        throw { status: 403, message: 'Solo puedes consultar tu propia disponibilidad.' };
    }
    if (!validDate(fecha)) throw { status: 400, message: 'Fecha no válida.' };
    const [declared, assignments, periods, scheduled] = await Promise.all([
        db.horario_disponibilidad.findAll({ where: { docenteId, tipo: 'defensa', fecha, disponible: 1 } }),
        db.detalle_periodo.findAll({ where: { docenteId }, include: [{ model: db.carrera_clase_bloque, as: 'ccb',
            include: [{ model: db.clases }] }] }),
        db.periodos.findAll(),
        db.terna.findAll({ attributes: ['ternaId', 'defensa'] })
    ]);
    const declarada = declared.map(row => ({ inicio: row.franja_inicio.slice(0, 5), fin: row.franja_fin.slice(0, 5) }));
    const clases = assignments.filter(row => effectiveClass(row, periods.find(period => period.id_periodo === row.id_periodo), fecha))
        .map(row => ({ asignacionId: row.id_detalle, seccion: row.seccion, periodo: row.id_periodo,
            claseId: row.ccb?.clase?.id_clase || '', clase: row.ccb?.clase?.nombre_clase || '',
            inicio: row.hora_inicio.slice(0, 5), fin: row.hora_final.slice(0, 5) }));
    const defensas = scheduled.filter(row => row.defensa?.fecha === fecha &&
        Array.isArray(row.defensa.docentes) && row.defensa.docentes.map(String).includes(String(docenteId)))
        .map(row => ({ ternaId: row.ternaId, inicio: row.defensa.inicio, fin: row.defensa.fin }));
    const provisional = await db.defensaSolicitud.findAll({ where: { fecha, estado: 'SOLICITADA',
        venceEn: { [db.Sequelize.Op.gt]: new Date() } } });
    const reservas = provisional.filter(row => row.participantes.some(person => String(person.docenteId) === String(docenteId)))
        .map(row => ({ inicio: row.inicio.slice(0, 5), fin: row.fin.slice(0, 5) }));
    const conflictos = defensas.flatMap(defense => clases.filter(clase => overlap(defense, clase))
        .map(clase => ({ ternaId: defense.ternaId, asignacionId: clase.asignacionId,
            message: 'Clase y defensa coinciden. Se conservan ambas; requiere resolución administrativa.' })));
    return { docenteId: String(docenteId), fecha, declarada, clases, defensas, reservas, conflictos,
        efectiva: subtract(declared, [...clases, ...defensas, ...reservas]), zonaHoraria: 'America/Tegucigalpa' };
}

async function academicDefenseWarning(schedules, period, transaction) {
    const scheduled = await db.terna.findAll({ attributes: ['ternaId', 'defensa'], ...(transaction ? { transaction } : {}) });
    const conflicts = scheduled.filter(row => row.defensa && schedules.some(schedule =>
        Array.isArray(row.defensa.docentes) && row.defensa.docentes.map(String).includes(String(schedule.docenteId)) &&
        effectiveClass(schedule, period, row.defensa.fecha) && overlap({ inicio: schedule.hora_inicio, fin: schedule.hora_final }, row.defensa)));
    return conflicts.length ? `La carga coincide con defensas: ${conflicts.map(row => `terna ${row.ternaId}, ${row.defensa.fecha} ${row.defensa.inicio}–${row.defensa.fin}`).join('; ')}. Se conservan carga y reservas; requiere resolución administrativa.` : '';
}

module.exports = { get, classes, academicDefenseWarning };
