'use strict';

const observations = require('../services/ternaObservationService');

async function list(req, res) {
    try { return res.status(200).send(await observations.list(req.params.ternaId)); }
    catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudieron consultar las observaciones.' });
    }
}

async function create(req, res) {
    try {
        return res.status(200).send(await observations.create(req.params.ternaId, req.user.userId, req.body.mensaje));
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo guardar la observación.' });
    }
}

module.exports = { list, create };
