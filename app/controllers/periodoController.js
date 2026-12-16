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
    try {
        return res.status(200).send(await periodoService.insert(req.body));
    } catch (error) {
        const status = [400, 409].includes(error.status) ? error.status : 500;
        return res.status(status).send({ message: status === 500 ? 'No se pudo crear el período.' : error.message });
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
