'use strict';

const express = require('express');
const dashboard = require('../controllers/dashboardController');
const auth = require('../middlewares/auth');
const apiRoutes = express.Router();

apiRoutes.get('/resumen', auth.isAuth, auth.requireAdmin, auth.requirePermission('VIEW_HOME'), dashboard.getResumen);
apiRoutes.get('/docente', auth.isAuth, auth.requirePermission('VIEW_HOME'), dashboard.getResumenDocente);
apiRoutes.get('/alumno', auth.isAuth, auth.requirePermission('VIEW_HOME'), dashboard.getResumenAlumno);

module.exports = apiRoutes;
