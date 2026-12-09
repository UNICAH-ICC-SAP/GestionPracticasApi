'use strict';

const service = require('../services/ternaPaymentService');

async function respond(req, res, exportExcel) {
    try {
        const { filtros, tarifas } = req.body || {};
        const result = exportExcel ? await service.excel(req.user, filtros, tarifas) : await service.report(req.user, filtros, tarifas);
        return res.status(200).send(result);
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo preparar el cuadro de ternas.' });
    }
}

module.exports = { calculate: (req, res) => respond(req, res, false), excel: (req, res) => respond(req, res, true) };
