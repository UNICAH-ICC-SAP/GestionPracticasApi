'use strict';

const { DataTypes } = require('sequelize');

// Preparación manual: importar este módulo no carga configuración ni conecta a la BD.
async function migrate(sequelize) {
    const query = sequelize.getQueryInterface();
    const db = { sequelizeInstance: sequelize };
    for (const [key, table] of [['terna', 'terna'], ['docente', 'docente'], ['alumno', 'alumno']]) {
        const columns = await query.describeTable(table);
        const primary = key === 'terna' ? 'ternaId' : `${key}Id`;
        if (!columns[primary]) throw new Error(`Falta la clave heredada ${table}.${primary}.`);
        const actual = String(columns[primary].type).toUpperCase();
        if (!columns[primary].primaryKey || (key === 'terna' ? !/^INT(?:EGER)?(?:\(\d+\))?$/.test(actual) : actual !== 'VARCHAR(13)')) {
            throw new Error(`Tipo o clave incompatible en ${table}.${primary}. Requiere revisión manual.`);
        }
        const type = key === 'terna' ? DataTypes.INTEGER : DataTypes.STRING(13);
        db[key] = sequelize.define(`migration_${table}`, { [primary]: { type, primaryKey: true } }, { tableName: table, timestamps: false });
    }
    require('../models/practicaModels')(db);
    for (const model of [db.practica, db.defensaSolicitud, db.correoEvento]) {
        const tables = (await query.showAllTables()).map(table => typeof table === 'string' ? table : table.tableName);
        if (!tables.includes(model.tableName)) await query.createTable(model.tableName, model.getAttributes());
        const columns = await query.describeTable(model.tableName);
        if (Object.keys(model.getAttributes()).some(column => !columns[column])) {
            throw new Error(`La tabla ${model.tableName} está incompleta. Requiere revisión manual, sin cambios destructivos.`);
        }
        for (const [name, attribute] of Object.entries(model.getAttributes())) {
            const actual = String(columns[name].type).toUpperCase();
            const key = attribute.type.key;
            const compatible = key === 'UUID' ? /^CHAR\(36\)/.test(actual)
                : key === 'INTEGER' ? /^INT(?:EGER)?(?:\(\d+\))?$/.test(actual)
                    : key === 'DATEONLY' ? actual === 'DATE' : key === 'DATE' ? /^DATETIME/.test(actual)
                        : key === 'STRING' ? actual === attribute.type.toSql().toUpperCase() : actual === key;
            if (!compatible || (attribute.primaryKey && !columns[name].primaryKey)) {
                throw new Error(`Columna incompatible en ${model.tableName}.${name}. No se modificará automáticamente.`);
            }
        }
        const foreignKeys = await query.getForeignKeyReferencesForTable(model.tableName);
        for (const [name, attribute] of Object.entries(model.getAttributes())) {
            if (attribute.references && !foreignKeys.some(reference => reference.columnName === name &&
                reference.referencedTableName === attribute.references.model && reference.referencedColumnName === attribute.references.key)) {
                throw new Error(`Falta la relación ${model.tableName}.${name}. Requiere revisión manual.`);
            }
        }
        const indexes = await query.showIndex(model.tableName);
        for (const index of model.options.indexes) {
            const existing = indexes.find(item => item.name === index.name);
            if (!existing) await query.addIndex(model.tableName, index.fields, index);
            else if (Boolean(existing.unique) !== Boolean(index.unique) || existing.fields.map(field => field.attribute).join(',') !== index.fields.join(',')) {
                throw new Error(`Índice incompatible: ${index.name}. Requiere revisión manual.`);
            }
        }
    }
}

module.exports = migrate;
if (require.main === module) {
    void require('./runMigrations').runCommand('migrate', { only: 'addPracticaLifecycle' })
        .then(code => { process.exitCode = code; });
}
