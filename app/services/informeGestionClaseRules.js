'use strict';

const { fail, validateFile, validId } = require('./cargaDocumentalRules');
const TYPE = 'GESTION_CLASE';
const TEXT_FIELDS = ['nombreActividad', 'objetivoGeneral', 'presupuesto', 'descripcionActividad', 'resultadosObtenidos', 'observacionesInforme'];
const CATEGORIES = ['investigacion', 'vinculacion', 'extension'];
const FIELDS = Object.freeze([...TEXT_FIELDS, ...CATEGORIES, 'puntaje']);
const MAX_FILE = 10 * 1024 * 1024, MAX_TOTAL = 50 * 1024 * 1024;

function validate(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) fail(400, 'Completa los datos del informe por clase.');
    const result = {};
    for (const field of TEXT_FIELDS) {
        const value = field === 'observacionesInforme' && (values[field] === undefined || values[field] === null) ? null : values[field];
        if (value !== null && (typeof value !== 'string' || (field !== 'observacionesInforme' && !value.trim()) || Buffer.byteLength(value, 'utf8') > 65535)) {
            fail(400, 'Completa los textos obligatorios sin superar la capacidad técnica TEXT (65.535 bytes UTF-8 por campo).');
        }
        if (value === null && field !== 'observacionesInforme') fail(400, 'Completa los textos obligatorios.');
        result[field] = value;
    }
    if (!CATEGORIES.every(field => typeof values[field] === 'boolean') || !CATEGORIES.some(field => values[field])) fail(400, 'Selecciona al menos una de las tres categorías académicas.');
    if (typeof values.puntaje !== 'number' || !Number.isFinite(values.puntaje) || values.puntaje < 0) fail(400, 'El puntaje debe ser un número finito no negativo.');
    return { ...result, ...Object.fromEntries(CATEGORIES.map(field => [field, values[field]])), puntaje: values.puntaje };
}

function manifest(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 5) fail(400, 'Adjunta entre una y cinco evidencias.');
    let total = 0;
    const ids = new Set();
    return value.map((item, index) => {
        if (!item || typeof item.evidenciaId !== 'string') fail(400, 'Identificador de evidencia no válido.');
        validId(item.evidenciaId);
        if (ids.has(item.evidenciaId)) fail(400, 'No repitas identificadores de evidencias.');
        ids.add(item.evidenciaId);
        const file = validateFile(item); total += file.tamano;
        if (file.tamano > MAX_FILE || total > MAX_TOTAL) fail(400, 'Cada evidencia admite hasta 10 MiB y el conjunto hasta 50 MiB.');
        return { evidenciaId: item.evidenciaId, orden: index + 1, ...file };
    });
}

module.exports = { TYPE, FIELDS, TEXT_FIELDS, CATEGORIES, MAX_FILE, MAX_TOTAL, validate, manifest };
