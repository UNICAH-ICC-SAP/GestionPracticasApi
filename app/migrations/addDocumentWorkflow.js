'use strict';

const { DataTypes } = require('sequelize');

async function migrate(sequelize) {
    const query = sequelize.getQueryInterface();
    for (const [table, column] of [['archivo', 'revision'], ['terna', 'defensa']]) {
        const columns = await query.describeTable(table);
        if (!columns[column]) await query.addColumn(table, column, { type: DataTypes.JSON, allowNull: true });
    }
}

module.exports = migrate;
if (require.main === module) {
    const db = require('../config/db');
    migrate(db.sequelize).then(() => console.info('Flujo de documentos y defensa actualizado.'))
        .catch(error => { console.error(error.message); process.exitCode = 1; })
        .finally(() => db.sequelize.close());
}
