'use strict';

const service = require('../services/documentObservationService');

function operation(name) {
    return async (req, res) => {
        try { return res.status(200).send(await service[name](req.user, req.body)); }
        catch (error) { return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo procesar la conversación documental.' }); }
    };
}

module.exports = { list: operation('list'), create: operation('create') };
