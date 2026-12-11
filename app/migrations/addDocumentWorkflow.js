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
    void require('./runMigrations').runCommand('migrate', { only: 'addDocumentWorkflow' })
        .then(code => { process.exitCode = code; });
}
