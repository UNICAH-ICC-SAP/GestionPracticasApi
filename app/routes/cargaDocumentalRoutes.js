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
router.post('/asignaciones/:asignacionId/GESTION_CLASE/formularios/:informeId/evidencias/:evidenciaId/carga', controller.uploadEvidence);
router.post('/asignaciones/:asignacionId/GESTION_CLASE/versiones/:versionId/evidencias/:evidenciaId/url', controller.downloadEvidence);
router.post('/asignaciones/:asignacionId/:tipo/formularios', controller.prepareForm);
router.get('/asignaciones/:asignacionId/:tipo/formularios', controller.listForms);
router.post('/asignaciones/:asignacionId/:tipo/formularios/:informeId/reserva', (req, res, next) => {
    if (req.body.informeId && req.body.informeId !== req.params.informeId) return res.status(400).send({ message: 'La preparación no coincide con la ruta.' });
    req.body = { ...req.body, informeId: req.params.informeId };
    return controller.deliverForm(req, res, next);
});
router.get('/asignaciones/:asignacionId/:tipo/versiones/:versionId/formulario', controller.readForm);
router.post('/asignaciones/:asignacionId/:tipo/cargas', controller.reserve);
router.post('/asignaciones/:asignacionId/:tipo/confirmaciones', controller.confirm);
router.post('/asignaciones/:asignacionId/:tipo/observaciones', controller.observe);
router.post('/asignaciones/:asignacionId/:tipo/revisiones', auth.requireAdmin, controller.review);
router.post('/asignaciones/:asignacionId/:tipo/versiones/:versionId/url', controller.download);

module.exports = router;
