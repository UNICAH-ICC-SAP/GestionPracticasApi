'use strict';

const { minutes, validSchedule, scheduleMetadata, effectiveSchedule } = require('./classScheduleService');

function validDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function dateOnly(value) {
    return value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
}

function assignmentRange(row, period) {
    const metadata = scheduleMetadata(row.observacion);
    if (metadata.fecha_inicio !== undefined || metadata.fecha_final !== undefined) {
        const range = [metadata.fecha_inicio, metadata.fecha_final];
        return range.every(validDate) && range[0] <= range[1] ? range : null;
    }
    const sap = /\[SAP (\d{4}-\d{2}-\d{2}) (\d{4}-\d{2}-\d{2})\]/.exec(row.observacion || '');
    const range = sap ? sap.slice(1) : [dateOnly(period?.fecha_inicio), dateOnly(period?.fecha_final)];
    return range.every(validDate) && range[0] <= range[1] ? range : null;
}

function effectiveClass(row, period, fecha) {
    const range = assignmentRange(row, period);
    const day = new Date(`${fecha}T12:00:00Z`).getUTCDay() || 7;
    return Boolean(row.docenteId && validDate(fecha) && validSchedule(row) && range &&
        range[0] <= fecha && fecha <= range[1] && effectiveSchedule(row, period).dias_semana.includes(day));
}

function overlap(a, b) {
    return minutes(a.inicio) < minutes(b.fin) && minutes(a.fin) > minutes(b.inicio);
}

function subtract(declared, blocks) {
    let intervals = declared.map(row => [minutes(row.franja_inicio), minutes(row.franja_fin)])
        .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && a < b).sort(([a], [b]) => a - b);
    const merged = [];
    for (const current of intervals) {
        const last = merged[merged.length - 1];
        if (last && current[0] <= last[1]) last[1] = Math.max(last[1], current[1]);
        else merged.push(current.slice());
    }
    intervals = merged;
    for (const block of blocks) {
        const a = minutes(block.inicio);
        const b = minutes(block.fin);
        if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) continue;
        intervals = intervals.flatMap(([start, end]) => a >= end || b <= start ? [[start, end]] :
            [[start, Math.min(a, end)], [Math.max(b, start), end]].filter(([x, y]) => x < y));
    }
    const time = value => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
    return intervals.map(([a, b]) => ({ inicio: time(a), fin: time(b) }));
}

module.exports = { validDate, dateOnly, assignmentRange, effectiveClass, overlap, subtract };
