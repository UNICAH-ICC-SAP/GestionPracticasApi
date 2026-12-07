'use strict';

const db = require('../config/db');

async function requireTerna(ternaId) {
    if (!/^[1-9]\d*$/.test(String(ternaId)) || !Number.isSafeInteger(Number(ternaId))) {
        throw Object.assign(new Error('La terna no es válida.'), { status: 400 });
    }
    if (!await db.terna.findByPk(ternaId)) {
        throw Object.assign(new Error('Terna no encontrada.'), { status: 404 });
    }
}

async function withAuthors(rows) {
    const ids = [...new Set(rows.map(row => row.userId))];
    const teachers = ids.length ? await db.docente.findAll({ where: { docenteId: ids } }) : [];
    const names = new Map(teachers.map(row => [String(row.docenteId), row.nombre]));
    return rows.map(row => ({ ...row.toJSON(), autor: names.get(String(row.userId)) || `Usuario (${row.userId})` }));
}

async function list(ternaId) {
    await requireTerna(ternaId);
    const rows = await db.comentario.findAll({
        where: { modulo: 'TERNA', referenciaId: Number(ternaId), eliminado: false },
        order: [['createdAt', 'ASC'], ['comentarioId', 'ASC']]
    });
    return withAuthors(rows);
}

async function create(ternaId, userId, mensaje) {
    if (typeof mensaje !== 'string' || !mensaje.trim() || mensaje.trim().length > 2000) {
        throw Object.assign(new Error('Escribe una observación de hasta 2000 caracteres.'), { status: 400 });
    }
    await requireTerna(ternaId);
    const row = await db.comentario.create({
        modulo: 'TERNA', referenciaId: Number(ternaId), userId, mensaje: mensaje.trim()
    });
    // El registro ya está confirmado: la respuesta no depende de otra consulta de autoría.
    return { ...row.toJSON(), autor: `Usuario (${userId})` };
}

module.exports = { list, create };
