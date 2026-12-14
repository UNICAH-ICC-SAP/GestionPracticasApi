'use strict';

const db = require('../config/db');
const { isAdmin } = require('./accessService');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function requireAssignment(user, modulo, referenciaId) {
    if (modulo !== 'CARGA_ASIGNADA' || !['number', 'string'].includes(typeof referenciaId) ||
        !/^[1-9]\d*$/.test(String(referenciaId)) || !Number.isSafeInteger(Number(referenciaId))) {
        fail(400, 'Selecciona un contexto de carga académica válido.');
    }
    if (!user || (!isAdmin(user) && Number(user.roleId) !== 2)) fail(403, 'No tienes acceso a estas observaciones.');
    const assignment = await db.secciones.findByPk(Number(referenciaId), { attributes: ['id_detalle', 'docenteId'] });
    if (!assignment) fail(404, 'La asignación docente no existe.');
    if (!isAdmin(user) && String(assignment.docenteId) !== String(user.userId)) fail(403, 'Solo puedes consultar tus propias asignaciones.');
    return Number(referenciaId);
}

async function list(user, { modulo, referenciaId }) {
    const id = await requireAssignment(user, modulo, referenciaId);
    const rows = await db.comentario.findAll({ where: { modulo: 'CARGA_ASIGNADA', referenciaId: id, eliminado: false },
        order: [['createdAt', 'ASC'], ['comentarioId', 'ASC']] });
    const ids = [...new Set(rows.map(row => row.userId))];
    const teachers = ids.length ? await db.docente.findAll({ where: { docenteId: ids }, attributes: ['docenteId', 'nombre'] }) : [];
    const names = new Map(teachers.map(row => [String(row.docenteId), row.nombre]));
    return rows.map(row => ({ ...row.toJSON(), autor: names.get(String(row.userId)) || `Usuario (${row.userId})` }));
}

async function create(user, { modulo, referenciaId, mensaje }) {
    const id = await requireAssignment(user, modulo, referenciaId);
    if (typeof mensaje !== 'string' || !mensaje.trim() || mensaje.trim().length > 2000) fail(400, 'Escribe una observación de hasta 2000 caracteres.');
    const row = await db.comentario.create({ modulo: 'CARGA_ASIGNADA', referenciaId: id,
        userId: String(user.userId), mensaje: mensaje.trim() });
    return { ...row.toJSON(), autor: `Usuario (${user.userId})` };
}

module.exports = { list, create };
