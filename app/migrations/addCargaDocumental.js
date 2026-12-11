'use strict';

const { cargaLinks } = require('./migrationSchema');

// Script manual, sin ejecución al importar. No sincroniza ni altera tablas heredadas.
async function migrate(sequelize) {
    const query = sequelize.getQueryInterface();
    const names = ['carga_documento', 'carga_evento', 'carga_reserva', 'carga_version'];
    const tables = await query.showAllTables();
    for (const name of names) {
        const model = sequelize.models[name];
        if (!model) throw new Error('Registra los modelos de carga documental antes de preparar el esquema.');
        if (!tables.includes(name)) await query.createTable(name, model.getAttributes());
        else {
            const columns = await query.describeTable(name);
            if (Object.keys(model.getAttributes()).some(column => !columns[column])) {
                throw new Error(`La tabla ${name} tiene un esquema parcial. Revisa la migración antes de continuar.`);
            }
        }
        const indexes = await query.showIndex(name);
        for (const index of model.options.indexes) {
            if (!indexes.some(existing => existing.name === index.name)) await query.addIndex(name, index.fields, index);
        }
    }
    for (const [table, field, target, key] of cargaLinks) {
        const name = `fk_${table}_${field}`;
        const references = await query.getForeignKeyReferencesForTable(table);
        if (!references.some(reference => reference.constraintName === name)) await query.addConstraint(table, {
            name, type: 'foreign key', fields: [field], references: { table: target, field: key },
            onDelete: 'RESTRICT', onUpdate: 'RESTRICT'
        });
    }
}

module.exports = migrate;

if (require.main === module) {
    void require('./runMigrations').runCommand('migrate', { only: 'addCargaDocumental' })
        .then(code => { process.exitCode = code; });
}
