'use strict';

const db = require('../config/db');

const ACADEMIC_DOCUMENT_TYPES = [1, 2, 3, 4, 5];

function isRestrictedDocument(user, fileTypeId) {
    return Number(user.roleId) === 2 && ACADEMIC_DOCUMENT_TYPES.includes(Number(fileTypeId));
}

function requireDocumentTypeAccess(user, fileTypeId) {
    if (isRestrictedDocument(user, fileTypeId)) {
        throw Object.assign(new Error('Este documento es responsabilidad de Coordinación Académica.'), { status: 403 });
    }
}

async function validateTernaContext(userId, ternaId) {
    // El contexto es opcional para conservar los consumidores anteriores de archivos.
    if (ternaId === undefined) return;
    if (!['string', 'number'].includes(typeof ternaId) || !/^[1-9]\d*$/.test(String(ternaId)) || !Number.isSafeInteger(Number(ternaId))) {
        throw Object.assign(new Error('La terna no es válida.'), { status: 400 });
    }
    const terna = await db.terna.findByPk(ternaId);
    if (!terna) throw Object.assign(new Error('Terna no encontrada.'), { status: 404 });
    if (String(terna.alumnoId) !== String(userId)) {
        throw Object.assign(new Error('El documento y el alumno no corresponden a esta terna.'), { status: 403 });
    }
    // Archivo solo registra userId: varias ternas del mismo alumno no permiten atribuir el archivo a un proceso.
    const processes = await db.terna.findAll({ where: { alumnoId: userId }, attributes: ['ternaId'] });
    if (processes.length !== 1 || Number(processes[0].ternaId) !== Number(ternaId)) {
        throw Object.assign(new Error('El alumno tiene varios procesos o una asociación ambigua. No se puede atribuir su documentación a esta terna.'), { status: 409 });
    }
}

module.exports = { ACADEMIC_DOCUMENT_TYPES, isRestrictedDocument, requireDocumentTypeAccess, validateTernaContext };
