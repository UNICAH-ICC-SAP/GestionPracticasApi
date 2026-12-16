'use strict';

const legacy = require('./informeGestionDocentePdfV1');
const current = require('./informeGestionDocentePdfV2');

function render(report, context) {
    if (report.revisionFormato === 1) return legacy.render(report, context);
    if (report.revisionFormato === 2) return current.render(report, context);
    throw new Error('La revisión del formato PDF no es compatible.');
}

module.exports = { render };
