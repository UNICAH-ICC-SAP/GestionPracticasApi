'use strict';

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
    const links = [
        ['carga_documento', 'versionActualId', 'carga_version', 'versionId'],
        ['carga_documento', 'solicitudActivaId', 'carga_evento', 'eventoId'],
        ['carga_version', 'solicitudId', 'carga_evento', 'eventoId'],
        ['carga_version', 'cargaId', 'carga_reserva', 'cargaId'],
        ['carga_evento', 'versionId', 'carga_version', 'versionId'],
        ['carga_evento', 'solicitudId', 'carga_evento', 'eventoId'],
        ['carga_reserva', 'versionBaseId', 'carga_version', 'versionId'],
        ['carga_reserva', 'solicitudId', 'carga_evento', 'eventoId'],
        ['carga_reserva', 'versionConfirmadaId', 'carga_version', 'versionId']
    ];
    for (const [table, field, target, key] of links) {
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
    const db = require('../config/db');
    migrate(db.sequelize).then(() => console.info('Esquema de carga documental preparado.'))
        .catch(error => { console.error(error.message); process.exitCode = 1; })
        .finally(() => db.sequelize.close());
}
