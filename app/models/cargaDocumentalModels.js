'use strict';

const { DataTypes } = require('sequelize');

module.exports = db => {
    const sequelize = db.sequelize;
    const id = () => ({ type: DataTypes.UUID, primaryKey: true, allowNull: false });
    const reference = () => ({ type: DataTypes.UUID, allowNull: true });
    const required = type => ({ type, allowNull: false });
    const define = (name, attributes, indexes = []) => sequelize.define(name, attributes, {
        tableName: name, timestamps: false, indexes
    });
    db.cargaDocumento = define('carga_documento', {
        documentoId: id(), asignacionId: required(DataTypes.INTEGER), tipo: required(DataTypes.STRING(30)),
        docenteId: required(DataTypes.STRING(13)), id_periodo: required(DataTypes.STRING(10)),
        estado: { ...required(DataTypes.STRING(30)), defaultValue: 'PENDIENTE' },
        versionActualId: reference(), solicitudActivaId: reference(), primeraEntrega: DataTypes.DATE,
        ultimaSustitucion: DataTypes.DATE, puntualidad: DataTypes.STRING(20), limitePuntualidad: DataTypes.DATE
    }, [{ unique: true, fields: ['asignacionId', 'tipo'] }]);
    db.cargaVersion = define('carga_version', {
        versionId: id(), documentoId: required(DataTypes.UUID), numero: required(DataTypes.INTEGER),
        objeto: required(DataTypes.STRING(512)), generacion: required(DataTypes.STRING(30)),
        nombre: required(DataTypes.STRING(255)), mime: required(DataTypes.STRING(100)),
        tamano: required(DataTypes.INTEGER), checksum: required(DataTypes.STRING(100)),
        confirmadaEn: required(DataTypes.DATE), autorId: required(DataTypes.STRING(13)),
        motivo: DataTypes.TEXT, solicitudId: reference(), cargaId: required(DataTypes.UUID)
    }, [{ unique: true, fields: ['documentoId', 'numero'] }, { unique: true, fields: ['cargaId'] },
        { unique: true, fields: ['objeto', 'generacion'] }]);
    db.cargaEvento = define('carga_evento', {
        eventoId: id(), documentoId: required(DataTypes.UUID), versionId: reference(), solicitudId: reference(),
        tipo: required(DataTypes.STRING(30)), mensaje: required(DataTypes.TEXT),
        autorId: required(DataTypes.STRING(13)), autorNombre: required(DataTypes.STRING(100)),
        autorRol: required(DataTypes.STRING(30)), fecha: required(DataTypes.DATE)
    });
    db.cargaReserva = define('carga_reserva', {
        cargaId: id(), documentoId: required(DataTypes.UUID), autorId: required(DataTypes.STRING(13)),
        versionBaseId: reference(), solicitudId: reference(), objeto: required(DataTypes.STRING(512)),
        nombre: required(DataTypes.STRING(255)), mime: required(DataTypes.STRING(100)),
        tamano: required(DataTypes.INTEGER), motivo: DataTypes.TEXT, creadaEn: required(DataTypes.DATE),
        expiraEn: required(DataTypes.DATE), versionConfirmadaId: reference()
    }, [{ unique: true, fields: ['objeto'] }]);

    const restrict = { onDelete: 'RESTRICT', onUpdate: 'RESTRICT' };
    db.cargaDocumento.belongsTo(db.secciones, { foreignKey: 'asignacionId', targetKey: 'id_detalle', ...restrict });
    db.cargaDocumento.belongsTo(db.docente, { foreignKey: 'docenteId', ...restrict });
    db.cargaDocumento.belongsTo(db.periodos, { foreignKey: 'id_periodo', ...restrict });
    for (const model of [db.cargaVersion, db.cargaEvento, db.cargaReserva]) {
        model.belongsTo(db.cargaDocumento, { foreignKey: 'documentoId', ...restrict });
    }
    // Las referencias circulares se añaden explícitamente al final de la migración.
    for (const [model, field, target] of [
        [db.cargaDocumento, 'versionActualId', db.cargaVersion], [db.cargaDocumento, 'solicitudActivaId', db.cargaEvento],
        [db.cargaVersion, 'solicitudId', db.cargaEvento], [db.cargaVersion, 'cargaId', db.cargaReserva],
        [db.cargaEvento, 'versionId', db.cargaVersion], [db.cargaEvento, 'solicitudId', db.cargaEvento],
        [db.cargaReserva, 'versionBaseId', db.cargaVersion], [db.cargaReserva, 'solicitudId', db.cargaEvento],
        [db.cargaReserva, 'versionConfirmadaId', db.cargaVersion]
    ]) model.belongsTo(target, { as: `${field}Relacion`, foreignKey: field, constraints: false });
};
