'use strict';

const db = require('../config/db');
const rules = require('./cargaDocumentalRules');
const { TYPE } = require('./informeGestionDocenteRules');
const { cutoff, classify } = require('./cargaCatalogoRules');
const EXTENDED = Object.freeze([...rules.DOCUMENT_TYPES, { tipo: TYPE, nombre: 'Informe de Gestión Docente' }]);

async function establish(period, transaction) {
    const incorporation = await db.cargaCatalogoRevision.findByPk(2, { transaction });
    if (!incorporation?.incorporacionEn) rules.fail(409, 'La incorporación del catálogo documental no está configurada.');
    const existing = await db.cargaCatalogoPeriodo.findByPk(period.id_periodo, { transaction });
    if (existing) return existing;
    return db.cargaCatalogoPeriodo.create({ id_periodo: period.id_periodo,
        revision: classify(period, incorporation.incorporacionEn), establecidaEn: new Date() }, { transaction });
}

async function get(period, transaction) {
    const configured = await db.cargaCatalogoPeriodo.findByPk(period.id_periodo, { transaction });
    if (!configured || ![1, 2].includes(configured.revision)) rules.fail(409, 'El catálogo documental del período no está configurado.');
    const revision = await db.cargaCatalogoRevision.findByPk(configured.revision, { transaction });
    if (!revision || (configured.revision === 2 && !revision.incorporacionEn)) rules.fail(409, 'La revisión documental del período no es compatible.');
    return { revision: configured.revision, tipos: configured.revision === 2 ? EXTENDED : rules.DOCUMENT_TYPES };
}

module.exports = { cutoff, classify, establish, get, EXTENDED };
