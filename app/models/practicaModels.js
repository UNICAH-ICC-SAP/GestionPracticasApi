'use strict';

const { DataTypes } = require('sequelize');

module.exports = db => {
    const required = type => ({ type, allowNull: false });
    const uuid = () => ({ ...required(DataTypes.UUID), primaryKey: true });
    const define = (name, attributes, indexes = []) => db.sequelizeInstance.define(name, attributes, {
        tableName: name, timestamps: false, indexes
    });
    db.practica = define('practica', {
        ternaId: { ...required(DataTypes.INTEGER), primaryKey: true },
        fecha_inicio: required(DataTypes.DATEONLY), fecha_final: required(DataTypes.DATEONLY),
        estado: required(DataTypes.STRING(30)), supervisorDocenteId: DataTypes.STRING(13),
        supervisadaEn: DataTypes.DATE, observacion: DataTypes.TEXT,
        historial: required(DataTypes.JSON)
    });
    db.defensaSolicitud = define('defensa_solicitud', {
        solicitudId: uuid(), ternaId: required(DataTypes.INTEGER), alumnoId: required(DataTypes.STRING(13)),
        activaTernaId: { type: DataTypes.INTEGER, allowNull: true },
        fecha: required(DataTypes.DATEONLY), inicio: required(DataTypes.TIME), fin: required(DataTypes.TIME),
        duracion: required(DataTypes.INTEGER), modalidad: required(DataTypes.STRING(20)), estado: required(DataTypes.STRING(30)),
        creadaEn: required(DataTypes.DATE), venceEn: required(DataTypes.DATE),
        participantes: required(DataTypes.JSON), confirmaciones: required(DataTypes.JSON),
        alternativa: DataTypes.JSON, realizacion: DataTypes.JSON,
        evaluaciones: required(DataTypes.JSON), resultado: DataTypes.JSON,
        historial: required(DataTypes.JSON)
    }, [{ name: 'defensa_solicitud_activa_unica', unique: true, fields: ['activaTernaId'] },
        { name: 'defensa_solicitud_vencimiento', fields: ['estado', 'venceEn'] },
        { name: 'defensa_solicitud_terna_estado', fields: ['ternaId', 'estado'] }]);
    db.correoEvento = define('correo_evento', {
        eventoId: uuid(), clave: required(DataTypes.STRING(191)), destinatarioId: required(DataTypes.STRING(13)),
        correo: required(DataTypes.STRING(254)), accion: required(DataTypes.STRING(80)), contexto: required(DataTypes.JSON),
        estado: required(DataTypes.STRING(20)), intentos: { ...required(DataTypes.INTEGER), defaultValue: 0 },
        creadaEn: required(DataTypes.DATE), enviadaEn: DataTypes.DATE,
        proximoIntento: required(DataTypes.DATE), leaseHasta: DataTypes.DATE, leaseId: DataTypes.UUID,
        error: DataTypes.STRING(160)
    }, [{ name: 'correo_evento_clave_unica', unique: true, fields: ['clave'] },
        { name: 'correo_evento_pendientes', fields: ['estado', 'proximoIntento'] }]);
    const restrict = { onDelete: 'RESTRICT', onUpdate: 'RESTRICT' };
    db.practica.belongsTo(db.terna, { foreignKey: 'ternaId', ...restrict });
    db.terna.hasOne(db.practica, { as: 'practica', foreignKey: 'ternaId', ...restrict });
    db.practica.belongsTo(db.docente, { as: 'supervisor', foreignKey: 'supervisorDocenteId', ...restrict });
    db.defensaSolicitud.belongsTo(db.terna, { foreignKey: 'ternaId', ...restrict });
    db.defensaSolicitud.belongsTo(db.terna, { as: 'ternaActiva', foreignKey: 'activaTernaId', ...restrict });
    db.defensaSolicitud.belongsTo(db.alumno, { foreignKey: 'alumnoId', ...restrict });
    db.terna.hasMany(db.defensaSolicitud, { as: 'solicitudesDefensa', foreignKey: 'ternaId', ...restrict });
};
