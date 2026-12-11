'use strict';

const { DataTypes } = require('sequelize');

async function addSeccionesObservacion(sequelize) {
    const queryInterface = sequelize.getQueryInterface();
    const columns = await queryInterface.describeTable('detalle_periodo');

    if (!columns.observacion) {
        await queryInterface.addColumn('detalle_periodo', 'observacion', {
            type: DataTypes.TEXT,
            allowNull: true
        });
    }
}

module.exports = addSeccionesObservacion;

if (require.main === module) {
    void require('./runMigrations').runCommand('migrate', { only: 'addSeccionesObservacion' })
        .then(code => { process.exitCode = code; });
}
