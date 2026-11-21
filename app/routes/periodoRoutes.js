'use strict'

const express = require('express');
const periodoController = require('../controllers/periodoController');
const auth = require('../middlewares/auth')
const apiRoutes = express.Router();

apiRoutes.post('/insert', auth.isAuth, auth.requireAdmin, async (req, res) => await periodoController.insert(req, res))
        .get('/get', auth.isAuth, async (req, res) => await periodoController.get(req, res))
        .patch('/:id_periodo/fechas', auth.isAuth, auth.requireAdmin, periodoController.updateFechas);

module.exports = apiRoutes;
