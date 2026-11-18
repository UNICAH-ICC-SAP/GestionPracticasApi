'use strict';

const dashboard = require('../services/dashboardService');

async function sendResumen(req, res, load) {
    try {
        return res.status(200).send(await load(req.user));
    } catch (error) {
        return res.status(error.status || 500).send({
            message: error.status ? error.message : 'No se pudo obtener el informe estadístico.'
        });
    }
}

function getResumen(req, res) {
    return sendResumen(req, res, dashboard.getResumen);
}

function getResumenDocente(req, res) {
    return sendResumen(req, res, dashboard.getResumenDocente);
}

function getResumenAlumno(req, res) {
    return sendResumen(req, res, dashboard.getResumenAlumno);
}

module.exports = { getResumen, getResumenDocente, getResumenAlumno };
