'use strict';

const { DataTypes } = require('sequelize');

module.exports = sequelize => {
    const required = type => ({ type, allowNull: false });
    return sequelize.define('informe_gestion_docente', {
        informeId: { ...required(DataTypes.UUID), primaryKey: true },
        documentoId: required(DataTypes.UUID), cargaId: { type: DataTypes.UUID, allowNull: true },
        autorId: required(DataTypes.STRING(13)), versionBaseId: { type: DataTypes.UUID, allowNull: true },
        solicitudId: { type: DataTypes.UUID, allowNull: true }, creadaEn: required(DataTypes.DATE),
        revisionFormato: required(DataTypes.SMALLINT.UNSIGNED), fechaPdf: { type: DataTypes.DATEONLY, allowNull: true },
        pdfSha256: { type: DataTypes.CHAR(64), allowNull: true },
        docenteNombre: required(DataTypes.STRING(50)), claseCodigo: required(DataTypes.STRING(10)),
        claseNombre: required(DataTypes.STRING(100)), seccion: required(DataTypes.STRING(10)),
        facultadId: required(DataTypes.STRING(10)), facultadNombre: required(DataTypes.STRING(100)),
        periodoInicio: required(DataTypes.DATEONLY), periodoFin: required(DataTypes.DATEONLY),
        anio: required(DataTypes.SMALLINT.UNSIGNED),
        totalAlumnos: required(DataTypes.INTEGER.UNSIGNED), aprobados: required(DataTypes.INTEGER.UNSIGNED),
        reprobados: required(DataTypes.INTEGER.UNSIGNED), abandonos: required(DataTypes.INTEGER.UNSIGNED),
        indicePromedioAsistencia: required(DataTypes.DOUBLE), cumplimientoItinerarioPastoral: required(DataTypes.DOUBLE)
    }, { tableName: 'informe_gestion_docente', timestamps: false, indexes: [
        { unique: true, fields: ['cargaId'] }, { fields: ['documentoId', 'creadaEn', 'informeId'] },
        { fields: ['autorId'] }, { fields: ['versionBaseId'] }, { fields: ['solicitudId'] }
    ] });
};
