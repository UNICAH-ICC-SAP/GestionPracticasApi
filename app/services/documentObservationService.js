'use strict';

const db = require('../config/db');
const { canAccessStudent } = require('./accessService');
const { requireDocumentTypeAccess, validateTernaContext } = require('./ternaDocumentService');
const MODULE = 'DOCUMENTO_TERNA';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const positive = value => ['number', 'string'].includes(typeof value) && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));

async function context(user, body, transaction) {
    if (!user || typeof user.userId !== 'string' || !user.userId.trim() || ![1, 2, 3].includes(Number(user.roleId))) fail(403, 'No tienes acceso a esta conversación.');
    if (['userId', 'roleId', 'autorRol', 'autor', 'usuario'].some(field => Object.hasOwn(body, field))) {
        fail(400, 'La identidad del autor se obtiene de la sesión autenticada.');
    }
    if (typeof body.alumnoId !== 'string' || !body.alumnoId.trim() || !positive(body.ternaId) || !positive(body.fileTypeId) || Number(body.fileTypeId) > 8) {
        fail(400, 'El alumno, la terna y el tipo documental son obligatorios.');
    }
    requireDocumentTypeAccess(user, Number(body.fileTypeId));
    const terna = await db.terna.findByPk(Number(body.ternaId), { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
    if (!terna) fail(404, 'Terna no encontrada.');
    if (String(terna.alumnoId) !== body.alumnoId || !await canAccessStudent(user, terna.alumnoId)) fail(403, 'No tienes acceso al documento de esta terna.');
    if (Number(user.roleId) === 3 && String(user.userId) !== String(terna.alumnoId)) fail(403, 'El alumno no corresponde a esta terna.');
    if (Number(user.roleId) === 2 && !await db.detalleTerna.findOne({ where: { ternaId: terna.ternaId, docenteId: user.userId }, transaction })) {
        fail(403, 'El docente no pertenece a esta terna.');
    }
    await validateTernaContext(terna.alumnoId, terna.ternaId);
    if (body.archivoId != null || body.version != null) {
        if (!positive(body.archivoId)) fail(400, 'La versión necesita una referencia de archivo válida.');
        const file = await db.file.findByPk(Number(body.archivoId), { transaction });
        if (!file || String(file.userId) !== body.alumnoId || Number(file.fileTypeId) !== Number(body.fileTypeId)) fail(403, 'El archivo no corresponde a este documento.');
        if (body.version != null && (typeof body.version !== 'string' || !body.version.trim() || body.version.length > 500 ||
            (body.version !== file.storedName && !(file.revision?.versiones || []).some(version => version.storedName === body.version)))) {
            fail(409, 'La versión no pertenece al archivo de este documento.');
        }
    }
    return { ternaId: Number(terna.ternaId), alumnoId: String(terna.alumnoId), fileTypeId: Number(body.fileTypeId) };
}

async function snapshot(reference, transaction) {
    const rows = await db.comentario.scope('documental').findAll({ where: { modulo: MODULE, referenciaId: reference.ternaId,
        fileTypeId: reference.fileTypeId, eliminado: false }, order: [['createdAt', 'ASC'], ['comentarioId', 'ASC']], transaction });
    const ids = [...new Set(rows.map(row => String(row.userId)))];
    const [student, teachers] = await Promise.all([
        db.alumno.findByPk(reference.alumnoId, { attributes: ['alumnoId', 'nombre'], transaction }),
        ids.length ? db.docente.findAll({ where: { docenteId: ids }, attributes: ['docenteId', 'nombre'], transaction }) : []
    ]);
    const names = new Map(teachers.map(row => [String(row.docenteId), row.nombre]));
    return { context: reference, canObserve: true, observations: rows.map(row => ({
        comentarioId: row.comentarioId, userId: String(row.userId), autorRol: row.autorRol,
        autorNombre: String(row.userId) === reference.alumnoId ? student?.nombre || 'Autor no registrado' : names.get(String(row.userId)) || 'Autor no registrado',
        mensaje: row.mensaje, fecha: new Date(row.createdAt).toISOString(), archivoId: row.archivoId ?? null, version: row.version ?? null
    })) };
}

async function list(user, body) { return snapshot(await context(user, body)); }

async function create(user, body) {
    if (typeof body.mensaje !== 'string' || !body.mensaje.trim() || body.mensaje.trim().length > 2000) fail(400, 'Escribe una observación de hasta 2000 caracteres.');
    return db.sequelizeInstance.transaction(async transaction => {
        const reference = await context(user, body, transaction);
        await db.comentario.scope('documental').create({ modulo: MODULE, referenciaId: reference.ternaId, fileTypeId: reference.fileTypeId,
            archivoId: body.archivoId == null ? null : Number(body.archivoId), version: body.version ?? null,
            userId: String(user.userId), autorRol: Number(user.roleId), mensaje: body.mensaje.trim() }, { transaction });
        return snapshot(reference, transaction);
    });
}

module.exports = { list, create };
