'use strict';

const { DataTypes, Op } = require('sequelize');

module.exports = (sequelize) => {
    const attributes = {
        comentarioId: {
            type: DataTypes.INTEGER,
            primaryKey: true,
            autoIncrement: true
        },
        modulo: {
            type: DataTypes.ENUM('TERNA', 'CARGA_ASIGNADA', 'DOCUMENTO_TERNA'),
            allowNull: false
        },
        referenciaId: {
            type: DataTypes.INTEGER,
            allowNull: false
        },
        userId: {
            type: DataTypes.STRING(13),
            allowNull: false
        },
        mensaje: {
            type: DataTypes.TEXT,
            allowNull: false
        },
        fileTypeId: { type: DataTypes.INTEGER, allowNull: true },
        archivoId: { type: DataTypes.INTEGER, allowNull: true },
        version: { type: DataTypes.STRING(500), allowNull: true },
        autorRol: { type: DataTypes.INTEGER, allowNull: true },
        eliminado: {
            type: DataTypes.BOOLEAN,
            defaultValue: false
        }
    };
    const options = {
        tableName: 'comentario',
        // El lector genérico heredado no es una vía de acceso a conversaciones documentales.
        defaultScope: { where: { [Op.and]: [{ modulo: { [Op.ne]: 'DOCUMENTO_TERNA' } }] } },
        scopes: { documental: { where: { modulo: 'DOCUMENTO_TERNA' } } },
        timestamps: true,
        createdAt: 'createdAt',
        updatedAt: 'updatedAt',
        indexes: [{ name: 'comentario_documento_terna', fields: ['modulo', 'referenciaId', 'fileTypeId', 'createdAt', 'comentarioId'] }],
        validate: {
            documentContext() {
                if (!['TERNA', 'CARGA_ASIGNADA', 'DOCUMENTO_TERNA'].includes(this.modulo)) {
                    throw new Error('El módulo de la observación no es válido.');
                }
                if (this.modulo !== 'DOCUMENTO_TERNA') return;
                if (!Number.isInteger(this.fileTypeId) || this.fileTypeId < 1 || this.fileTypeId > 8 ||
                    ![1, 2, 3].includes(this.autorRol) || !Number.isSafeInteger(this.referenciaId) || this.referenciaId <= 0 ||
                    typeof this.mensaje !== 'string' || !this.mensaje.trim() || this.mensaje.trim().length > 2000 ||
                    (this.archivoId != null && (!Number.isSafeInteger(this.archivoId) || this.archivoId <= 0)) ||
                    (this.version != null && (!this.archivoId || typeof this.version !== 'string' || !this.version.trim() || this.version.length > 500))) {
                    throw new Error('El contexto de la observación documental no es válido.');
                }
            }
        }
    };

    return sequelize.define('comentario', attributes, options);
};
