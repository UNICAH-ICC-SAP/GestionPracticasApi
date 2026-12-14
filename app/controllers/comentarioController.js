'use strict';

const observations = require('../services/academicObservationService');

async function create(req, res) {
    try { return res.status(200).send(await observations.create(req.user, req.body)); }
    catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo guardar el comentario.' });
    }
}

async function getByReferencia(req, res) {
    try { return res.status(200).send(await observations.list(req.user, req.query)); }
    catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudieron consultar los comentarios.' });
    }
}

module.exports = { create, getByReferencia };
