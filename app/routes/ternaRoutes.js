'use strict'

const express = require('express');
const ternaController = require('../controllers/ternaController');
const auth = require('../middlewares/auth')
const { ternaScope } = require('../services/accessService');
const apiRoutes = express.Router();
const monografia = require('../controllers/monografiaController');
const observations = require('../controllers/ternaObservationController');
const payments = require('../controllers/ternaPaymentController');
const practice = require('../controllers/practicaController');

apiRoutes.get('/:ternaId/ciclo', auth.isAuth, practice.read)
    .put('/:ternaId/practica', auth.isAuth, auth.requireAdmin, practice.configure)
    .post('/:ternaId/supervision', auth.isAuth, practice.supervise)
    .post('/defensa/solicitar', auth.isAuth, practice.request)
    .post('/defensa/responder', auth.isAuth, practice.respond)
    .post('/defensa/realizada', auth.isAuth, practice.realize)
    .post('/defensa/evaluar', auth.isAuth, practice.evaluate)
    .post('/defensa/resultado', auth.isAuth, practice.result);

apiRoutes.post('/pago/consultar', auth.isAuth, auth.requireAdmin, payments.calculate)
    .post('/pago/excel', auth.isAuth, auth.requireAdmin, payments.excel);

apiRoutes.get('/:ternaId/observaciones', auth.isAuth, auth.requireAdmin, observations.list)
    .post('/:ternaId/observaciones', auth.isAuth, auth.requireAdmin, observations.create);

apiRoutes.get('/getMonografiaCompleta', auth.isAuth, monografia.get)
    .get('/defensa/disponibles', auth.isAuth, monografia.slots)
    .post('/defensa/agendar', auth.isAuth, monografia.schedule)
    .patch('/cancelarTerna', auth.isAuth, monografia.cancel);

apiRoutes.get('/getTernas', auth.isAuth, auth.scopeQuery(ternaScope), async (req, res) => await ternaController.findAll(req, res))
    .get('/getTernaBy', auth.isAuth, auth.scopeQuery(ternaScope), async (req, res) => await ternaController.findBy(req, res))
    .patch('/updateTerna', auth.isAuth, async (req, res) => await ternaController.updateTerna(req, res))
    .post('/insert', auth.isAuth, auth.requireAdmin, async (req, res) => await ternaController.insert(req, res));

module.exports = apiRoutes;
