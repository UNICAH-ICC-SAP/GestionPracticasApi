'use strict';

const rules = require('./cargaDocumentalRules');

function cutoff(value) {
    if (value instanceof Date && !Number.isNaN(value.getTime()) && value.getUTCMilliseconds() === 0) return value;
    if (typeof value !== 'string' || !rules.dateOnly(value) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.0{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
        rules.fail(409, 'Proporciona el instante explícito de incorporación con zona horaria.');
    }
    return new Date(value);
}

function classify(period, incorporation) {
    const start = rules.dateOnly(period.fecha_inicio), end = rules.dateOnly(period.fecha_final);
    if (!start || !end || start > end) rules.fail(409, 'El período necesita fechas oficiales válidas antes de establecer su catálogo.');
    const closesAt = new Date(new Date(end + 'T00:00:00-06:00').getTime() + 86400000);
    return closesAt <= cutoff(incorporation) ? 1 : 2;
}

module.exports = { cutoff, classify };
