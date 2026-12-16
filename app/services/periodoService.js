'use strict';

const db = require('../config/db');
const catalog = require('./cargaCatalogoService');

async function insert(body) {
    if (!body || !isValidDate(body.fecha_inicio) || !isValidDate(body.fecha_final) || body.fecha_inicio > body.fecha_final ||
        typeof body.id_periodo !== 'string' || !body.id_periodo.trim()) {
        throw Object.assign(new Error('Indica un período y fechas oficiales válidas.'), { status: 400 });
    }
    const id_periodo = `${body.id_periodo}-${body.fecha_inicio.slice(0, 4)}`;
    if (id_periodo.length > 10) throw Object.assign(new Error('Identificador de período no válido.'), { status: 400 });
    return db.sequelize.transaction(async transaction => {
        if (await db.periodos.findByPk(id_periodo, { transaction })) {
            throw Object.assign(new Error(`El período con ID '${id_periodo}' ya existe y no puede ser guardado.`), { status: 400 });
        }
        const period = await db.periodos.create({ id_periodo, fecha_inicio: body.fecha_inicio, fecha_final: body.fecha_final }, { transaction });
        await catalog.establish(period, transaction);
        return period;
    });
}

function isValidDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function updateFechas(idPeriodo, fechas) {
    if (!fechas || !isValidDate(fechas.fecha_inicio) || !isValidDate(fechas.fecha_final)) {
        throw Object.assign(new Error('Las fechas de inicio y fin son obligatorias y deben ser fechas válidas.'), { status: 400 });
    }
    if (fechas.fecha_inicio > fechas.fecha_final) {
        throw Object.assign(new Error('La fecha de fin no puede ser anterior a la fecha de inicio.'), { status: 400 });
    }

    const periodo = await db.periodos.findByPk(idPeriodo);
    if (!periodo) throw Object.assign(new Error('El período seleccionado no existe.'), { status: 404 });

    await periodo.update({
        fecha_inicio: fechas.fecha_inicio,
        fecha_final: fechas.fecha_final
    }, { fields: ['fecha_inicio', 'fecha_final'] });

    return {
        id_periodo: periodo.id_periodo,
        fecha_inicio: periodo.fecha_inicio,
        fecha_final: periodo.fecha_final
    };
}

module.exports = { updateFechas, insert };
