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

// Versioned assignment attributes use the existing TEXT column, like the SAP date
// prefix. They are not class/catalog attributes and never replace user notes.
const META_PREFIX = '[ACADEMICA:v1:';

function scheduleMetadata(observacion) {
    const match = /^\[ACADEMICA:v1:([A-Za-z0-9_-]+)\]\n/.exec(observacion || '');
    if (!match) return {};
    try {
        const value = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
        return value && !Array.isArray(value) && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
}

function observationText(value) {
    return String(value || '').replace(/^\[ACADEMICA:v1:[A-Za-z0-9_-]+\]\n/, '');
}

function encodeObservation(metadata, text) {
    return `${META_PREFIX}${Buffer.from(JSON.stringify(metadata)).toString('base64url')}]\n${observationText(text)}`;
}

function dateOnly(value) {
    return value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
}

function validDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function effectiveSchedule(row, period = {}) {
    const meta = scheduleMetadata(row.observacion);
    const sap = /\[SAP (\d{4}-\d{2}-\d{2}) (\d{4}-\d{2}-\d{2})\]/.exec(row.observacion || '');
    const from = meta.fecha_inicio ?? row.fecha_inicio ?? sap?.[1] ?? dateOnly(period?.fecha_inicio);
    const to = meta.fecha_final ?? row.fecha_final ?? sap?.[2] ?? dateOnly(period?.fecha_final);
    const suppliedDays = meta.dias_semana ?? row.dias_semana;
    const days = Array.isArray(suppliedDays) ? suppliedDays :
        Array.from({ length: Math.max(0, Math.min(6, Number(row.dia_final)) - Number(row.dia_inicio) + 1) },
            (_, index) => Number(row.dia_inicio) + index);
    const campus = meta.campus ?? row.campus ?? /Campus: ([^.]+)\./.exec(row.observacion || '')?.[1] ?? '';
    return { ...row, fecha_inicio: from, fecha_final: to,
        dias_semana: [...new Set(days)].filter(day => day >= Number(row.dia_inicio) && day <= Number(row.dia_final)).sort((a, b) => a - b),
        dias_imparticion: [...new Set(days)].sort((a, b) => a - b),
        horario_especial: meta.horario_especial === true || row.horario_especial === true || row.horario_especial === 1,
        tipo_asignacion: String(meta.tipo_asignacion ?? row.tipo_asignacion ?? '').trim().toUpperCase(),
        creditos: meta.creditos ?? row.creditos, campus: campus === 'Sin indicar' ? '' : String(campus).trim().toUpperCase() };
}

function scheduleError(row) {
    if (!validSchedule(row) || !row.dias_semana.length ||
        row.dias_semana.some(day => !Number.isInteger(day) || day < 1 || day > 6)) {
        return 'Selecciona días de lunes a sábado y una hora final posterior a la inicial dentro del mismo día.';
    }
    if (!validDate(row.fecha_inicio) || !validDate(row.fecha_final) || row.fecha_inicio > row.fecha_final) {
        return 'La vigencia debe contener fechas válidas y una fecha final igual o posterior a la inicial.';
    }
    return null;
}

function commonClassDate(a, b) {
    const start = a.fecha_inicio > b.fecha_inicio ? a.fecha_inicio : b.fecha_inicio;
    const end = a.fecha_final < b.fecha_final ? a.fecha_final : b.fecha_final;
    if (!validDate(start) || !validDate(end) || start > end) return false;
    const weekday = new Date(`${start}T12:00:00Z`).getUTCDay() || 7;
    const duration = (Date.parse(end) - Date.parse(start)) / 86400000;
    return a.dias_semana.some(day => b.dias_semana.includes(day) && (day - weekday + 7) % 7 <= duration);
}

function sameOffering(a, b) {
    return ['id_clase', 'docenteId', 'seccion', 'id_periodo', 'fecha_inicio', 'fecha_final', 'campus'].every(key => String(a[key]) === String(b[key])) &&
        minutes(a.hora_inicio) === minutes(b.hora_inicio) && minutes(a.hora_final) === minutes(b.hora_final) &&
        (a.dias_imparticion || a.dias_semana).join(',') === (b.dias_imparticion || b.dias_semana).join(',');
}

function exceptionalOverlap(a, b) {
    return [a, b].every(row => row.horario_especial === true && row.creditos === 0 && row.tipo_asignacion === 'NO APLICA');
}

function assignmentConflict(record, assignments) {
    for (const other of assignments) {
        if (!commonClassDate(record, other) || !overlaps(record.hora_inicio, record.hora_final, other.hora_inicio, other.hora_final)) continue;
        const sameBlock = String(record.facultadId) === String(other.facultadId) && String(record.id_bloque) === String(other.id_bloque);
        const sameClass = String(record.id_clase) === String(other.id_clase);
        const sameTeacher = String(record.docenteId) === String(other.docenteId);
        let kind;
        if (sameBlock && sameClass && sameTeacher) kind = 'DUPLICIDAD';
        else if (sameTeacher && !(String(record.facultadId) !== String(other.facultadId) && sameOffering(record, other)) &&
            !exceptionalOverlap(record, other)) kind = 'CONFLICTO_DOCENTE';
        if (kind) {
            const reason = kind === 'DUPLICIDAD' ? 'Duplicidad académica' : 'El docente se superpone con otra asignación';
            return { kind, message: `${reason}: ${other.id_clase}, sección ${other.seccion}, ${other.hora_inicio}–${other.hora_final}.`,
                conflict: { id_detalle: other.id_detalle, id_ccb: other.id_ccb, id_clase: other.id_clase,
                    facultadId: other.facultadId, id_bloque: other.id_bloque, seccion: other.seccion } };
        }
    }
    return null;
}

// RA-05/27: an academic coincidence is informational, independently of the
// blocking teacher/duplicate validation. Retain each actual assignment identity.
function academicCoincidences(record, assignments) {
    return assignments.filter(other => String(record.facultadId) === String(other.facultadId) &&
        String(record.id_bloque) === String(other.id_bloque) && String(record.id_clase) !== String(other.id_clase) &&
        commonClassDate(record, other) && overlaps(record.hora_inicio, record.hora_final, other.hora_inicio, other.hora_final))
        .map(other => ({ id_detalle: other.id_detalle, id_ccb: other.id_ccb, origen_fila: other.origen_fila,
            id_periodo: other.id_periodo, facultadId: other.facultadId, id_bloque: other.id_bloque,
            id_clase: other.id_clase, docenteId: other.docenteId, seccion: other.seccion, campus: other.campus,
            hora_inicio: other.hora_inicio, hora_final: other.hora_final,
            fecha_inicio: other.fecha_inicio, fecha_final: other.fecha_final,
            dias: record.dias_semana.filter(day => other.dias_semana.includes(day) &&
                commonClassDate({ ...record, dias_semana: [day] }, other)) }));
}

function academicWarnings(coincidences) {
    const grouped = new Map();
    coincidences.forEach(({ dias, ...identity }) => {
        const key = JSON.stringify(identity);
        const previous = grouped.get(key);
        grouped.set(key, { ...identity, dias: [...new Set([...(previous?.dias || []), ...dias])].sort((a, b) => a - b) });
    });
    return [...grouped.values()].map(row => {
        const identity = row.id_detalle != null ? `, asignación ${row.id_detalle}` :
            row.origen_fila != null ? `, fila ${row.origen_fila}` : '';
        return `Coincidencia académica en el bloque ${row.id_bloque} de ${row.facultadId} con ${row.id_clase}, sección ${row.seccion}` +
            `, docente ${row.docenteId}${identity}, de ${row.hora_inicio.slice(0, 5)} a ${row.hora_final.slice(0, 5)}` +
            ` (${row.dias.map(day => DAYS[day]).join(', ')}; ${row.fecha_inicio}–${row.fecha_final}). Esta coincidencia no impide la asignación.`;
    });
}

function publicAssignment(instance, period) {
    const row = instance.get ? instance.get({ plain: true }) : instance;
    return { ...row, ...scheduleMetadata(row.observacion),
        // Legacy rows retain their date/day derivation without pretending to be special.
        ...effectiveSchedule(row, period), observacion: observationText(row.observacion) || null };
}

module.exports = { minutes, overlaps, validDays, validSchedule, overlapWhere, availabilityWhere, availabilityError,
    scheduleMetadata, observationText, encodeObservation, effectiveSchedule, scheduleError, commonClassDate,
    sameOffering, exceptionalOverlap, assignmentConflict, academicCoincidences, academicWarnings, publicAssignment, dateOnly, validDate };
