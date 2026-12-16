'use strict';

const { DataTypes } = require('sequelize');

module.exports = sequelize => sequelize.define('carga_catalogo_periodo', {
    id_periodo: { type: DataTypes.STRING(10), primaryKey: true, allowNull: false },
    revision: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
    establecidaEn: { type: DataTypes.DATE, allowNull: false }
}, { tableName: 'carga_catalogo_periodo', timestamps: false, indexes: [{ fields: ['revision'] }] });
