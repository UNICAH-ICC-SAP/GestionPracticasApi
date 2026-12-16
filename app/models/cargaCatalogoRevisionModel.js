'use strict';

const { DataTypes } = require('sequelize');

module.exports = sequelize => sequelize.define('carga_catalogo_revision', {
    revision: { type: DataTypes.SMALLINT.UNSIGNED, primaryKey: true, allowNull: false },
    incorporacionEn: { type: DataTypes.DATE, allowNull: true }
}, { tableName: 'carga_catalogo_revision', timestamps: false });
