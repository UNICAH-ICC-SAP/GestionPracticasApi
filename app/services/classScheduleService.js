'use strict';

const { Op } = require('sequelize');

const DAYS = ['', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'];

function minutes(value) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value || '');
    return match ? Number(match[1]) * 60 + Number(match[2]) + Number(match[3] || 0) / 60 : NaN;
}

function overlaps(start, end, otherStart, otherEnd) {
    return minutes(start) < minutes(otherEnd) && minutes(end) > minutes(otherStart);
}

function validDays(start, end) {
    return Number.isInteger(Number(start)) && Number.isInteger(Number(end)) &&
        Number(start) >= 1 && Number(end) <= 6 && Number(start) <= Number(end);
}

function validSchedule(schedule) {
    return validDays(schedule.dia_inicio, schedule.dia_final) &&
        Number.isFinite(minutes(schedule.hora_inicio)) && Number.isFinite(minutes(schedule.hora_final)) &&
        minutes(schedule.hora_inicio) < minutes(schedule.hora_final);
}

function overlapWhere(id_periodo, schedule) {
    return {
        id_periodo,
        dia_inicio: { [Op.lte]: Number(schedule.dia_final) },
        dia_final: { [Op.gte]: Number(schedule.dia_inicio) },
        hora_inicio: { [Op.lt]: schedule.hora_final },
        hora_final: { [Op.gt]: schedule.hora_inicio }
    };
}

function availabilityWhere(docenteId, days) {
    return { docenteId, tipo: 'clase', disponible: 1, fecha: null, dia: { [Op.in]: days } };
}

function availabilityError(slots, docenteId, days, start, end) {
    const unavailable = days.filter(day => {
        const ranges = slots.filter(slot => String(slot.docenteId) === String(docenteId) &&
            Number(slot.dia) === Number(day) && slot.tipo === 'clase' && Number(slot.disponible) === 1 && !slot.fecha)
            .map(slot => [minutes(slot.franja_inicio), minutes(slot.franja_fin)])
            .filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to) && from < to)
            .sort(([a], [b]) => a - b);
        let cursor = minutes(start);
        const finish = minutes(end);
        if (!Number.isFinite(cursor) || !Number.isFinite(finish) || cursor >= finish) return true;
        for (const [from, to] of ranges) {
            if (from > cursor) break;
            cursor = Math.max(cursor, to);
            if (cursor >= finish) return false;
        }
        return true;
    });
    return unavailable.length
        ? `El docente ${docenteId} no tiene disponibilidad de clase que cubra ${unavailable.map(day => DAYS[day]).join(', ')} de ${start} a ${end}.`
        : null;
}

module.exports = { minutes, overlaps, validDays, validSchedule, overlapWhere, availabilityWhere, availabilityError };
