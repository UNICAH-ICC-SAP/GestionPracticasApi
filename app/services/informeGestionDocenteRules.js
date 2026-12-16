'use strict';

const { fail } = require('./cargaDocumentalRules');
const TYPE = 'INFORME_GESTION_DOCENTE';
const FIELDS = Object.freeze(['totalAlumnos', 'aprobados', 'reprobados', 'abandonos',
    'indicePromedioAsistencia', 'cumplimientoItinerarioPastoral']);

function validate(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) fail(400, 'Completa los seis indicadores del informe.');
    const data = {};
    for (const field of FIELDS) {
        const value = values[field];
        if (typeof value !== 'number' || !Number.isFinite(value)) fail(400, 'Todos los indicadores son obligatorios; cero es un valor válido.');
        const count = FIELDS.indexOf(field) < 4;
        if (value < 0 || (count ? !Number.isInteger(value) || value > 4294967295 : value > 100)) {
            fail(400, count ? 'Las cantidades deben ser enteros no negativos.' : 'Los porcentajes deben estar entre 0 y 100.');
        }
        data[field] = value;
    }
    if (data.totalAlumnos !== data.aprobados + data.reprobados + data.abandonos) {
        fail(400, 'El total debe ser igual a aprobados más reprobados más abandonos.');
    }
    return data;
}

function institutionalDay(date) {
    return new Date(new Date(date).getTime() - 6 * 3600000).toISOString().slice(0, 10);
}

module.exports = { TYPE, FIELDS, validate, institutionalDay };
