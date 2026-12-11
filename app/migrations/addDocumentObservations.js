'use strict';

const { DataTypes } = require('sequelize');
const { documentIndex, enumValues, columnMatches, indexMatches } = require('./migrationSchema');

// Aplicar antes de desplegar el modelo/controladores nuevos. No ejecuta sync ni migra registros.
// No hay down automático: retirar el ENUM o columnas podría perder conversaciones existentes.
async function migrate(sequelize) {
    const query = sequelize.getQueryInterface();
    const columns = await query.describeTable('comentario');
    const modules = enumValues(columns.modulo?.type);
    if (!['TERNA', 'CARGA_ASIGNADA'].every(value => modules.includes(value)) || columns.modulo.allowNull !== false) {
        throw new Error('El ENUM de comentario no corresponde al contrato esperado.');
    }
    const additions = { fileTypeId: DataTypes.INTEGER, archivoId: DataTypes.INTEGER,
        version: DataTypes.STRING(500), autorRol: DataTypes.INTEGER };
    // Validar todos los elementos existentes antes de la primera modificación.
    for (const [name, type] of Object.entries(additions)) {
        if (columns[name] && !columnMatches(columns[name], { type, allowNull: true })) {
            throw new Error(`Columna incompatible: comentario.${name}.`);
        }
    }
    const indexes = await query.showIndex('comentario');
    const existing = indexes.find(index => index.name === documentIndex.name);
    if (existing && !indexMatches(existing, documentIndex)) throw new Error('Índice incompatible: comentario_documento_terna.');
    if (!modules.includes('DOCUMENTO_TERNA')) {
        await query.changeColumn('comentario', 'modulo', { type: DataTypes.ENUM(...modules, 'DOCUMENTO_TERNA'), allowNull: false });
    }
    for (const [name, type] of Object.entries(additions)) {
        if (!columns[name]) await query.addColumn('comentario', name, { type, allowNull: true });
    }
    if (!existing) {
        await query.addIndex('comentario', documentIndex.fields, { name: documentIndex.name });
    }
    // La obligatoriedad condicional y pertenencia se validan en modelo/servicio, sin suponer
    // soporte de CHECK en una versión MySQL institucional que no se ha inspeccionado.
}

module.exports = migrate;
if (require.main === module) {
    void require('./runMigrations').runCommand('migrate', { only: 'addDocumentObservations' })
        .then(code => { process.exitCode = code; });
}
