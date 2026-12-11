'use strict';

const practice = require('../services/practicaService');
const defense = require('../services/defensaService');

function handler(operation) {
    return async (req, res) => {
        try { return res.status(200).send(await operation(req)); }
        catch (error) { return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo procesar el ciclo de práctica.' }); }
    };
}
module.exports = {
    read: handler(async req => ({ ...await practice.read(req.user, req.params.ternaId), ...await defense.read(req.user, req.params.ternaId) })),
    configure: handler(req => practice.configure(req.user, req.params.ternaId, req.body)),
    supervise: handler(req => practice.supervise(req.user, req.params.ternaId, req.body)),
    request: handler(req => defense.request(req.user, req.body)), respond: handler(req => defense.respond(req.user, req.body)),
    realize: handler(req => defense.realize(req.user, req.body)), evaluate: handler(req => defense.evaluate(req.user, req.body)),
    result: handler(req => defense.recordResult(req.user, req.body))
};
