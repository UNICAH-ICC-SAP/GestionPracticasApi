'use strict';

const db = require('../config/db');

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

module.exports = { updateFechas };
