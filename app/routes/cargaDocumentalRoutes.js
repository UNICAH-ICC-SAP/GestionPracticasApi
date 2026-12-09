'use strict';

const router = require('express').Router();
const auth = require('../middlewares/auth');
const controller = require('../controllers/cargaDocumentalController');

router.use(auth.isAuth);
router.use((req, res, next) => {
    if (req.method === 'POST' && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) {
        return res.status(400).send({ message: 'Se requiere un objeto JSON válido.' });
    }
    return next();
});
router.get('/asignaciones/:asignacionId', controller.get);
router.post('/asignaciones/:asignacionId/:tipo/cargas', controller.reserve);
router.post('/asignaciones/:asignacionId/:tipo/confirmaciones', controller.confirm);
router.post('/asignaciones/:asignacionId/:tipo/observaciones', controller.observe);
router.post('/asignaciones/:asignacionId/:tipo/revisiones', auth.requireAdmin, controller.review);
router.post('/asignaciones/:asignacionId/:tipo/versiones/:versionId/url', controller.download);

module.exports = router;
