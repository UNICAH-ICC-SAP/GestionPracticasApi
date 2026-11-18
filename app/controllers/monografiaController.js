'use strict';

const db = require('../config/db');
const { canAccessStudent } = require('../services/accessService');
const { revisionOf, reviewStatus } = require('../services/documentWorkflowService');
const defensa = require('../services/defensaService');

function handler(fn) {
    return async (req, res) => {
        try { return res.status(200).send(await fn(req)); }
        catch (error) { return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo procesar la monografía o defensa.' }); }
    };
}

module.exports = {
    get: handler(async req => {
        const terna = await db.terna.findByPk(req.query.ternaId);
        if (!terna || !await canAccessStudent(req.user, terna.alumnoId)) throw { status: 403, message: 'No tienes acceso a esta terna.' };
        const details = await db.detalleTerna.findAll({ where: { ternaId: terna.ternaId } });
        const teachers = await db.docente.findAll({ where: { docenteId: details.map(row => row.docenteId) } });
        const mono = await db.file.findOne({ where: { userId: terna.alumnoId, fileTypeId: 6 }, order: [['archivoId', 'DESC']] });
        const roles = { tecnico: 'Revisor Técnico', estilo: 'Revisor de Estilos', coordina: 'Coordinador' };
        const revision = mono ? revisionOf(mono) : null;
        const current = details.find(row => row.rol === revision?.etapa);
        const alumno = await db.alumno.findByPk(terna.alumnoId);
        if (!alumno) throw { status: 404, message: 'El alumno de esta terna no existe.' };
        return {
            ternaId: terna.ternaId, idEstadoTerna: terna.idEstadoTerna,
            estado: { 1: 'Inactiva', 2: 'En Curso', 3: 'Revision Monografia', 4: 'Agendada', 5: 'Finalizada' }[terna.idEstadoTerna],
            alumno,
            docentes: details.map(row => ({ ...teachers.find(teacher => String(teacher.docenteId) === String(row.docenteId))?.get({ plain: true }), rol: roles[row.rol], rolId: row.rol })),
            monografia: mono ? { ...mono.get({ plain: true }), revision, fileStatus: reviewStatus(mono),
                fileUrl: '' } : null,
            puedeRevisar: Boolean([1, 2].includes(Number(req.user.roleId)) && [2, 3].includes(Number(terna.idEstadoTerna)) &&
                !terna.defensa && mono && mono.status === 'UPLOADED' && reviewStatus(mono) === 'PENDING' &&
                !revision.esperandoCambios && String(current?.docenteId) === String(req.user.userId)),
            puedeEntregarMonografia: Boolean(Number(req.user.roleId) === 3 && String(terna.alumnoId) === String(req.user.userId) &&
                [2, 3].includes(Number(terna.idEstadoTerna)) && !terna.defensa && revision?.etapa !== 'defensa' &&
                (!mono || mono.status !== 'UPLOADED' || reviewStatus(mono) === 'CHANGE_REQUESTED')),
            puedeAgendar: revision?.etapa === 'defensa' && Number(terna.idEstadoTerna) === 3 &&
                details.some(row => row.rol === 'coordina' && String(row.docenteId) === String(req.user.userId)),
            defensa: terna.defensa || null,
            puedeCancelar: Number(terna.idEstadoTerna) === 4 && details.some(row => row.rol === 'coordina' && String(row.docenteId) === String(req.user.userId))
        };
    }),
    slots: handler(req => defensa.slots(req.user, req.query.ternaId, req.query.fecha, req.query.duracion)),
    schedule: handler(req => defensa.schedule(req.user, req.body)),
    cancel: handler(req => defensa.cancel(req.user, req.body.idTerna))
};
