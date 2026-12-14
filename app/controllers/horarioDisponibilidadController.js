'use strict';

const db = require('../config/db');
const { minutes, available } = require('../services/defensaService');
const HorarioDisponibilidad = db.horario_disponibilidad;
const availabilityService = require('../services/availabilityService');

async function effective(req, res) {
    try {
        return res.status(200).send(await availabilityService.get(req.user, req.query.docenteId, req.query.fecha));
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo calcular la disponibilidad.' });
    }
}

async function classes(req, res) {
    try {
        return res.status(200).send(await availabilityService.classes(req.user, req.query.docenteId, req.query.fecha));
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo consultar la ocupación académica.' });
    }
}

function identity(req, source) {
    const docenteId = source.docenteId;
    if (!docenteId || ![1, 2].includes(Number(req.user.roleId)) ||
        (Number(req.user.roleId) !== 1 && String(docenteId) !== String(req.user.userId))) {
        throw { status: 403, message: 'Solo puedes gestionar tu propia disponibilidad.' };
    }
    const tipo = source.tipo || 'clase';
    if (!['clase', 'defensa'].includes(tipo)) throw { status: 400, message: 'Tipo de disponibilidad no válido.' };
    return { docenteId, tipo };
}

async function get(req, res) {
    try {
        return res.status(200).send(await HorarioDisponibilidad.findAll({ where: identity(req, req.query) }));
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.message || 'No se pudo leer la disponibilidad.' });
    }
}

async function replace(req, res, deleting) {
    try {
        const where = identity(req, deleting ? req.query : req.body);
        const items = deleting ? [] : req.body.disponibilidades;
        if (!Array.isArray(items) || items.length > 3000 || items.some(item => !item || typeof item !== 'object' ||
            Array.isArray(item) || ![true, false, 0, 1].includes(item.disponible))) {
            throw { status: 400, message: 'La disponibilidad no es válida.' };
        }
        const registros = items.filter(item => item && item.disponible).map(item => {
            const day = Number(item.dia);
            const date = item.fecha || null;
            if (!Number.isInteger(day) || day < 0 || day > 6 ||
                !Number.isFinite(minutes(item.franja_inicio)) || !Number.isFinite(minutes(item.franja_fin)) ||
                minutes(item.franja_inicio) >= minutes(item.franja_fin) ||
                (where.tipo === 'defensa' && (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || Number.isNaN(Date.parse(date)) ||
                    new Date(date).toISOString().slice(0, 10) !== date))) {
                throw { status: 400, message: 'Las fechas, días o franjas de disponibilidad no son válidos.' };
            }
            return { ...where, dia: date ? new Date(`${date}T12:00:00Z`).getUTCDay() : day,
                fecha: date, franja_inicio: item.franja_inicio, franja_fin: item.franja_fin, disponible: 1 };
        });
        await db.sequelizeInstance.transaction(async transaction => {
            const teacher = await db.docente.findByPk(where.docenteId, { transaction, lock: transaction.LOCK.UPDATE });
            if (!teacher) throw { status: 404, message: 'Docente no encontrado.' };
            if (where.tipo === 'defensa') {
                const scheduled = await db.terna.findAll({ transaction });
                for (const item of scheduled) {
                    const defense = item.defensa;
                    if (defense && defense.docentes.map(String).includes(String(where.docenteId)) &&
                        Date.parse(`${defense.fecha}T${defense.fin}:00-06:00`) > Date.now() &&
                        !available({ docentes: [String(where.docenteId)], disponibilidad: registros.filter(row => row.fecha === defense.fecha), clases: [], reservas: [] },
                            minutes(defense.inicio), minutes(defense.fin))) {
                        throw { status: 409, message: 'La disponibilidad debe conservar las defensas ya agendadas.' };
                    }
                }
            }
            await HorarioDisponibilidad.destroy({ where, transaction });
            if (registros.length) await HorarioDisponibilidad.bulkCreate(registros, { transaction, validate: true });
        });
        return res.status(200).send({ message: 'Disponibilidad actualizada.', registros });
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo actualizar la disponibilidad.' });
    }
}

module.exports = { get, effective, classes, upsert: (req, res) => replace(req, res, false), deleteAll: (req, res) => replace(req, res, true) };
