'use strict';

const service = require('../services/cargaDocumentalService');
const forms = require('../services/cargaDocumentalFormsService');
const evidence = require('../services/informeGestionClaseEvidenceService');

function handle(operation) {
    return async (req, res) => {
        try {
            return res.status(200).send(await operation(req));
        } catch (error) {
            const status = [400, 403, 404, 409].includes(error.status) ? error.status : 500;
            return res.status(status).send({ message: status === 500 ? 'No se pudo procesar la documentación de la asignación.' : error.message });
        }
    };
}

module.exports = {
    uploadEvidence: handle(req => evidence.upload(req.user, req.params.asignacionId, req.params.informeId, req.params.evidenciaId)),
    downloadEvidence: handle(req => evidence.download(req.user, req.params.asignacionId, req.params.versionId, req.params.evidenciaId, req.body.descargar === true)),
    prepareForm: handle(req => forms.prepare(req.user, req.params.asignacionId, req.params.tipo, req.body)),
    listForms: handle(req => forms.list(req.user, req.params.asignacionId, req.params.tipo)),
    deliverForm: handle(req => forms.deliver(req.user, req.params.asignacionId, req.params.tipo, req.body)),
    readForm: handle(req => forms.read(req.user, req.params.asignacionId, req.params.tipo, req.params.versionId)),
    get: handle(req => service.get(req.user, req.params.asignacionId)),
    reserve: handle(req => service.reserve(req.user, req.params.asignacionId, req.params.tipo, req.body)),
    confirm: handle(req => service.confirm(req.user, req.params.asignacionId, req.params.tipo, req.body)),
    observe: handle(req => service.observe(req.user, req.params.asignacionId, req.params.tipo, req.body)),
    review: handle(req => service.review(req.user, req.params.asignacionId, req.params.tipo, req.body)),
    download: handle(req => service.download(req.user, req.params.asignacionId, req.params.tipo, req.params.versionId, req.body.descargar === true))
};
