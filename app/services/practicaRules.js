'use strict';

const { validDate, dateOnly } = require('./availabilityRules');
const { minutes } = require('./classScheduleService');

const ADMIN_DOCUMENTS = Object.freeze([1, 2, 3, 4, 5, 7, 8]);
const PRACTICE_STATES = Object.freeze(['PENDIENTE_DE_INICIO', 'INICIADA', 'SUPERVISADA', 'FINALIZADA']);

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

function localDate(now = new Date()) {
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) fail(400, 'La fecha de evaluación no es válida.');
    return new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'America/Tegucigalpa', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(now);
}

function daysBefore(date, days) {
    if (!validDate(date)) return null;
    return new Date(Date.parse(`${date}T12:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
}

function validateDates(body, now = new Date()) {
    if (!validDate(body.fecha_inicio) || !validDate(body.fecha_final) || body.fecha_final < body.fecha_inicio) {
        fail(400, 'Indica fechas válidas y una finalización igual o posterior al inicio.');
    }
    if (typeof body.iniciada !== 'boolean') fail(400, 'Indica si la práctica ha iniciado.');
    if (body.iniciada && body.fecha_inicio > localDate(now)) {
        fail(400, 'La práctica no puede marcarse iniciada con una fecha de inicio futura.');
    }
    return { fecha_inicio: body.fecha_inicio, fecha_final: body.fecha_final, iniciada: body.iniciada };
}

function practiceState(practice, now = new Date()) {
    const start = dateOnly(practice?.fecha_inicio), end = dateOnly(practice?.fecha_final);
    if (!validDate(start) || !validDate(end) || end < start) return null;
    const today = localDate(now);
    const supervised = Boolean(practice.supervisorDocenteId && practice.supervisadaEn);
    if (supervised) return end <= today ? 'FINALIZADA' : 'SUPERVISADA';
    return start <= today || PRACTICE_STATES.slice(1).includes(practice.estado)
        ? 'INICIADA' : 'PENDIENTE_DE_INICIO';
}

function practiceIndicators(practice, now = new Date()) {
    const estado = practiceState(practice, now), today = localDate(now);
    const fechaHabilitacionMonografia = daysBefore(dateOnly(practice?.fecha_final), 14);
    const supervisionPendiente = Boolean(estado && !practice.supervisadaEn &&
        today >= fechaHabilitacionMonografia);
    return {
        estado, requiereConfiguracion: estado === null,
        fecha_inicio: dateOnly(practice?.fecha_inicio) || null,
        fecha_final: dateOnly(practice?.fecha_final) || null,
        fechaHabilitacionMonografia,
        puedeEntregarMonografia: Boolean(estado && fechaHabilitacionMonografia && today >= fechaHabilitacionMonografia),
        supervisionPendiente,
        vencidaSinSupervision: Boolean(estado === 'INICIADA' && today >= dateOnly(practice.fecha_final) && !practice.supervisadaEn)
    };
}

function administrativeStatus(file) {
    if (!file || file.status !== 'UPLOADED') return 'PENDIENTE_DE_ENTREGA';
    if (file.fileStatus === 'CHANGE_REQUESTED') return 'CAMBIOS_SOLICITADOS';
    return file.fileStatus === 'DELIVERED' ? 'APROBADO' : 'EN_REVISION';
}

function monographState(file) {
    if (!file || file.status !== 'UPLOADED') return 'PENDIENTE_DE_ENTREGA';
    if (file.revision?.etapa === 'defensa') return file.fileStatus === 'DELIVERED' ? 'APROBADA' : null;
    const stage = { tecnico: 'TECNICA', estilo: 'DE_ESTILOS', coordina: 'DEL_COORDINADOR' }[file.revision?.etapa || 'tecnico'];
    if (!stage) return null;
    return `${file.fileStatus === 'CHANGE_REQUESTED' || file.revision?.esperandoCambios ? 'CORRECCION' : 'REVISION'}_${stage}`;
}

function defenseRequirements(practice, files, now = new Date()) {
    const latest = new Map();
    for (const file of [...files].sort((a, b) => Number(b.archivoId) - Number(a.archivoId))) {
        if (!latest.has(Number(file.fileTypeId))) latest.set(Number(file.fileTypeId), file);
    }
    const pendientes = [];
    if (practiceState(practice, now) !== 'FINALIZADA') pendientes.push('La práctica debe estar finalizada y supervisada.');
    for (const type of ADMIN_DOCUMENTS) {
        if (administrativeStatus(latest.get(type)) !== 'APROBADO') pendientes.push(`Documento administrativo ${type} pendiente de aprobación.`);
    }
    if (monographState(latest.get(6)) !== 'APROBADA') pendientes.push('La monografía debe completar las tres aprobaciones.');
    return { habilitada: pendientes.length === 0, pendientes };
}

function academicResult(evaluations, docentes) {
    if (!Array.isArray(docentes) || docentes.length !== 3 || new Set(docentes.map(String)).size !== 3) {
        fail(409, 'La defensa requiere tres integrantes distintos.');
    }
    if (!Array.isArray(evaluations) || evaluations.length > 3) fail(400, 'Evaluaciones no válidas.');
    const ids = new Set();
    for (const item of evaluations) {
        const id = String(item.docenteId);
        if (!docentes.map(String).includes(id) || ids.has(id) || typeof item.aprobado !== 'boolean' ||
            typeof item.distincion !== 'boolean' || (!item.aprobado && item.distincion)) {
            fail(400, 'Cada integrante evalúa una vez; la distinción exige aprobación.');
        }
        ids.add(id);
    }
    if (evaluations.length !== 3) return null;
    const approved = evaluations.filter(item => item.aprobado).length;
    if (approved < 2) return 'REPROBADO';
    if (approved === 2) return 'APROBADO';
    return evaluations.every(item => item.distincion) ? 'DISTINCION' : 'UNANIMIDAD';
}

function proposalTimes(body, now = new Date()) {
    const start = minutes(body.inicio), end = minutes(body.fin);
    if (!validDate(body.fecha) || !Number.isInteger(start) || !Number.isInteger(end) ||
        end - start < 15 || end - start > 240) fail(400, 'La defensa requiere una fecha válida y entre 15 y 240 minutos.');
    const begins = new Date(`${body.fecha}T${body.inicio.slice(0, 5)}:00-06:00`);
    if (Number.isNaN(begins.getTime()) || begins <= now) fail(400, 'La fecha y hora deben ser futuras.');
    return { inicio: body.inicio.slice(0, 5), fin: body.fin.slice(0, 5), duracion: end - start,
        venceEn: new Date(Math.min(now.getTime() + 48 * 3600000, begins.getTime())) };
}

module.exports = { ADMIN_DOCUMENTS, PRACTICE_STATES, localDate, daysBefore, validateDates,
    practiceState, practiceIndicators, administrativeStatus, monographState, defenseRequirements, academicResult, proposalTimes };
