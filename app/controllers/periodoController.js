'use strict'

const db = require('../config/db');
const Periodo = db.periodos;
const periodoService = require('../services/periodoService');

module.exports = {
    insert,
    get,
    updateFechas
};

async function insert(req, res) {
    const periodo = req.body;

    const fechaInicio = new Date(periodo.fecha_inicio); 

    const anioInicio = fechaInicio.getUTCFullYear();

    const id_periodo = `${periodo.id_periodo}-${anioInicio}`;

    try {
        const existingPeriodo = await Periodo.findOne({
            where: { id_periodo: id_periodo }
        });

        if (existingPeriodo) {
            return res.status(400).send({
                message: `El período con ID '${id_periodo}' ya existe y no puede ser guardado.`
            });
        }

        const data = await Periodo.create({
            id_periodo: id_periodo,
            fecha_inicio: periodo.fecha_inicio,
            fecha_final: periodo.fecha_final
        });

        res.status(200).send(data);
    } catch (error) {
        console.error(error);
        res.status(500).send({
            message: error.message || "Sucedió un error al insertar el registro de Periodo"
        });
    }
}

async function get(req, res) {
    try {
        const data = await Periodo.findAll();
        res.status(200).send(data);
    } catch (err) {
        console.error(err);
        res.status(500).send({
            message: err.message || "Sucedió un error al obtener los registros de Periodo"
        });
    }
}

async function updateFechas(req, res) {
    try {
        const data = await periodoService.updateFechas(req.params.id_periodo, req.body);
        return res.status(200).send(data);
    } catch (error) {
        const status = error.status === 400 || error.status === 404 ? error.status : 500;
        return res.status(status).send({
            message: status === 500 ? 'No se pudieron actualizar las fechas del período.' : error.message
        });
    }
}
