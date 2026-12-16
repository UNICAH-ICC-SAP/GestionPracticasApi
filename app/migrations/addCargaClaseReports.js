'use strict';

async function migrate(sequelize) {
    const query = sequelize.getQueryInterface(), tables = new Set(await query.showAllTables());
    for (const name of ['informe_gestion_clase', 'informe_gestion_clase_evidencia']) {
        const model = sequelize.models[name];
        if (!model) throw new Error('Falta registrar un modelo del informe por clase.');
        if (!tables.has(name)) await query.createTable(name, model.getAttributes());
        const indexes = await query.showIndex(name);
        for (const index of model.options.indexes) if (!indexes.some(item => item.name === index.name)) await query.addIndex(name, index.fields, index);
    }
}

module.exports = migrate;
if (require.main === module) void require('./runMigrations').runCommand('migrate', { only: 'addCargaClaseReports' }).then(code => { process.exitCode = code; });
