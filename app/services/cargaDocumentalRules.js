'use strict';

const DOCUMENT_TYPES = Object.freeze([
    { tipo: 'GESTION_CLASE', nombre: 'Gestión por clase' },
    { tipo: 'GESTION_FACULTAD', nombre: 'Gestión por facultad' },
    { tipo: 'INFORME_PASTORAL', nombre: 'Informe Pastoral' },
    { tipo: 'JORNALIZACIONES', nombre: 'Jornalizaciones' },
    { tipo: 'ITINERARIO_PASTORAL', nombre: 'Itinerario pastoral' }
]);
const FILE_TYPES = Object.freeze({
    'application/pdf': ['.pdf'], 'image/jpeg': ['.jpg', '.jpeg'],
    'image/png': ['.png'], 'image/webp': ['.webp']
});
const MAX_FILE_SIZE = 50 * 1024 * 1024;

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

function documentType(tipo, types = DOCUMENT_TYPES) {
    const result = types.find(item => item.tipo === tipo);
    if (!result) fail(400, 'Tipo documental no válido.');
    return result;
}

function validId(value) {
    if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value) ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) fail(400, 'Identificador de operación o versión no válido.');
    return value;
}

function message(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 65535) {
        fail(400, 'La descripción es obligatoria y debe caber en un campo TEXT (máximo 65535 bytes).');
    }
    if (Buffer.byteLength(value.trim(), 'utf8') > 65535) fail(400, 'La descripción supera el tamaño permitido.');
    return value.trim();
}

function validateFile(file) {
    const path = require('path');
    if (!file || typeof file.nombre !== 'string' || !file.nombre.trim() || file.nombre.length > 255 ||
        Array.from(file.nombre).some(character => character.charCodeAt(0) < 32 || character === '/' || character === '\\') ||
        !Number.isSafeInteger(file.tamano) || file.tamano < 1 ||
        file.tamano > MAX_FILE_SIZE || !FILE_TYPES[file.mime]?.includes(path.extname(file.nombre).toLowerCase())) {
        fail(400, 'Selecciona un PDF, JPEG, PNG o WebP válido de hasta 50 MB.');
    }
    return { nombre: file.nombre, mime: file.mime, tamano: file.tamano };
}

function dateOnly(value) {
    if (value instanceof Date) value = Number.isNaN(value.getTime()) ? '' : value.toISOString();
    if (typeof value !== 'string') return null;
    const day = value.slice(0, 10);
    const parsed = new Date(day + 'T00:00:00.000Z');
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === day ? day : null;
}

function periodWindow(period, now) {
    const start = dateOnly(period.fecha_inicio), end = dateOnly(period.fecha_final);
    // Las fechas oficiales son días calendario. Tegucigalpa utiliza UTC-06:00.
    const startsAt = start ? new Date(start + 'T00:00:00-06:00') : null;
    const deadline = startsAt ? new Date(startsAt.getTime() + 14 * 86400000) : null;
    const closesAt = end ? new Date(new Date(end + 'T00:00:00-06:00').getTime() + 86400000) : null;
    return { startsAt, deadline, closed: Boolean(closesAt && now >= closesAt) };
}

function uploadRestriction(tipo, doc, teacher, period, now) {
    const window = periodWindow(period, now);
    if (!teacher || Number(teacher.estadoDocente) !== 1) return 'El docente no está activo.';
    if (window.closed) return 'El período académico está finalizado; no se reabre mediante esta entrega.';
    if (tipo === 'JORNALIZACIONES' && !doc?.primeraEntrega) {
        if (!window.startsAt) return 'Configura una fecha oficial de inicio válida para entregar Jornalizaciones.';
        if (now < window.startsAt) return 'La primera entrega de Jornalizaciones estará disponible al iniciar el período.';
    }
    return null;
}

function nextDeliveryState(doc) {
    if (doc.solicitudActivaId) return 'CORREGIDO';
    return doc.estado === 'CORREGIDO' ? 'CORREGIDO' : 'ENTREGADO';
}

module.exports = { DOCUMENT_TYPES, FILE_TYPES, MAX_FILE_SIZE, fail, documentType, validId, message,
    validateFile, dateOnly, periodWindow, uploadRestriction, nextDeliveryState };
