'use strict';

const { DataTypes } = require('sequelize');

module.exports = sequelize => {
    const required = type => ({ type, allowNull: false });
    return sequelize.define('informe_gestion_clase_evidencia', {
        evidenciaId: { ...required(DataTypes.UUID), primaryKey: true }, informeId: required(DataTypes.UUID),
        orden: required(DataTypes.INTEGER.UNSIGNED), objeto: required(DataTypes.STRING(512)),
        generacion: { type: DataTypes.STRING(30), allowNull: true }, checksum: { type: DataTypes.STRING(100), allowNull: true },
        sha256: { type: DataTypes.CHAR(64), allowNull: true }, nombre: required(DataTypes.STRING(255)),
        mime: required(DataTypes.STRING(100)), tamano: required(DataTypes.INTEGER.UNSIGNED), creadaEn: required(DataTypes.DATE)
    }, { tableName: 'informe_gestion_clase_evidencia', timestamps: false, indexes: [
        { unique: true, fields: ['objeto'] }, { unique: true, fields: ['informeId', 'orden'] }
    ] });
};
