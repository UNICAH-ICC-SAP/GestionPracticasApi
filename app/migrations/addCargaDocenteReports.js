'use strict';

const { cutoff, classify } = require('../services/cargaCatalogoRules');
const names = ['carga_catalogo_revision', 'carga_catalogo_periodo', 'informe_gestion_docente'];

async function inspectData(sequelize, tables, incorporacionEn) {
    const revisions = tables.has(names[0]) ? await sequelize.models[names[0]].findAll({ raw: true, logging: false }) : [];
    const decisions = tables.has(names[1]) ? await sequelize.models[names[1]].findAll({ raw: true, logging: false }) : [];
    const periods = await sequelize.models.periodos.findAll({ attributes: ['id_periodo', 'fecha_inicio', 'fecha_final'], raw: true, logging: false });
    const pending = [], issues = [];
    let incorporation;
    try {
        const stored = revisions.find(row => row.revision === 2)?.incorporacionEn;
        incorporation = cutoff(incorporacionEn === undefined ? stored : incorporacionEn);
        if (stored && cutoff(stored).getTime() !== incorporation.getTime()) issues.push('El instante T difiere del ya registrado; no se sobrescribirá.');
    } catch { issues.push('Se requiere un instante T explícito y válido para incorporar el catálogo.'); }
    for (const row of revisions) {
        if (![1, 2].includes(row.revision) || (row.revision === 1 && row.incorporacionEn !== null) ||
            (row.revision === 2 && !row.incorporacionEn)) issues.push('Revisión de catálogo incompatible.');
    }
    for (const revision of [1, 2]) if (!revisions.some(row => row.revision === revision)) pending.push(`Registrar revisión documental ${revision}.`);
    for (const decision of decisions) {
        if (![1, 2].includes(decision.revision) || !periods.some(period => period.id_periodo === decision.id_periodo)) issues.push('Decisión de catálogo incompatible o sin período.');
    }
    const missing = periods.filter(period => !decisions.some(row => row.id_periodo === period.id_periodo));
    for (const period of missing) {
        try { if (incorporation) classify(period, incorporation); }
        catch { issues.push('Hay un período sin fechas oficiales válidas; requiere revisión antes de establecer el catálogo.'); }
    }
    if (missing.length) pending.push(`Establecer catálogo para ${missing.length} períodos.`);
    return { pending, issues, incorporation, missing };
}

async function migrate(sequelize, { incorporacionEn } = {}) {
    const query = sequelize.getQueryInterface();
    const tables = new Set(await query.showAllTables());
    const before = await inspectData(sequelize, tables, incorporacionEn);
    if (before.issues.length) throw new Error(before.issues.join(' '));
    for (const name of names) {
        const model = sequelize.models[name];
        if (!model) throw new Error('Falta registrar un modelo del informe docente.');
        if (!tables.has(name)) await query.createTable(name, model.getAttributes());
        const existing = await query.showIndex(name);
        for (const index of model.options.indexes) {
            if (!existing.some(item => item.name === index.name)) await query.addIndex(name, index.fields, index);
        }
    }
    // El DDL anterior no participa del rollback de esta unidad DML.
    await sequelize.transaction(async transaction => {
        const revisions = sequelize.models[names[0]], decisions = sequelize.models[names[1]];
        for (const revision of [1, 2]) if (!await revisions.findByPk(revision, { transaction })) {
            await revisions.create({ revision, incorporacionEn: revision === 2 ? before.incorporation : null }, { transaction });
        }
        for (const period of before.missing) if (!await decisions.findByPk(period.id_periodo, { transaction })) {
            await decisions.create({ id_periodo: period.id_periodo, revision: classify(period, before.incorporation), establecidaEn: new Date() }, { transaction });
        }
    });
}

module.exports = migrate;
module.exports.inspectData = inspectData;
if (require.main === module) {
    void require('./runMigrations').runCommand('migrate', { only: 'addCargaDocenteReports', incorporacionEn: process.argv[2] })
        .then(code => { process.exitCode = code; });
}
