'use strict';

const db = require('../config/db');
const { canAccessStudent } = require('./accessService');
const { requireDocumentTypeAccess } = require('./ternaDocumentService');
const STAGES = ['tecnico', 'estilo', 'coordina', 'defensa'];

async function studentTerna(userId, transaction) {
    const ternas = await db.terna.findAll({ where: { alumnoId: userId, idEstadoTerna: { [db.Sequelize.Op.in]: [2, 3, 4] } }, transaction,
        ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
    if (ternas.length !== 1) throw { status: 409, message: 'El alumno necesita una única terna activa.' };
    return ternas[0];
}

async function uploadAccess(user, userId, type, current, transaction) {
    if (!await canAccessStudent(user, userId)) throw { status: 403, message: 'No tienes acceso al alumno.' };
    if (![1, 2, 3].includes(Number(user.roleId))) throw { status: 403, message: 'Tu rol no puede entregar documentos.' };
    if (!Number.isInteger(type) || type < 1 || type > 8) throw { status: 400, message: 'Tipo de documento no válido.' };
    const teacherDocument = [7, 8].includes(type);
    if ((Number(user.roleId) === 2 && !teacherDocument) ||
        (Number(user.roleId) === 3 && (teacherDocument || String(user.userId) !== String(userId)))) {
        throw { status: 403, message: 'El docente solo entrega Solicitud de Práctica y Constancia de Finalización; los demás documentos los entrega el alumno.' };
    }
    if (Number(user.roleId) === 3 && current && current.status === 'UPLOADED' && current.fileStatus !== 'CHANGE_REQUESTED') {
        throw { status: 409, message: 'El documento ya está en revisión o aprobado. Espera una solicitud de cambios.' };
    }
    if (type === 6) {
        const terna = await studentTerna(userId, transaction);
        if (terna.idEstadoTerna === 4 || terna.defensa || current?.revision?.etapa === 'defensa') {
            throw { status: 409, message: 'La monografía ya está aprobada para defensa.' };
        }
    }
}

function revisionOf(file) {
    // Los archivos antiguos se revisan desde técnico: no se inventan aprobaciones previas.
    const revision = file.revision || { etapa: 'tecnico' };
    let fechaInicioRevision = null;
    let fechaInicioAlumno = null;
    const historial = (Array.isArray(revision.historial) ? revision.historial : []).map(item => {
        const fechaInicio = item.fechaInicio ?? (item.accion === 'entrega' ? fechaInicioAlumno : fechaInicioRevision);
        if (item.accion === 'entrega') {
            fechaInicioRevision = item.fecha;
            fechaInicioAlumno = null;
        } else if (item.accion === 'cambios') {
            fechaInicioRevision = null;
            fechaInicioAlumno = item.fecha;
        } else if (item.accion === 'aprobacion') {
            fechaInicioRevision = item.etapa === 'coordina' ? null : item.fecha;
            fechaInicioAlumno = null;
        }
        return { ...item, fechaInicio };
    });
    return { ...revision, historial, fechaInicioRevision, fechaInicioAlumno };
}

function reviewStatus(file) {
    return Number(file.fileTypeId) === 6 && !file.revision && file.status === 'UPLOADED' && file.fileStatus === 'DELIVERED'
        ? 'PENDING' : file.fileStatus;
}

async function transition(user, file, body, transaction) {
    if (!await canAccessStudent(user, file.userId)) throw { status: 403, message: 'No tienes acceso al documento.' };
    requireDocumentTypeAccess(user, file.fileTypeId);
    if (body.status === 'UPLOADED') {
        await uploadAccess(user, file.userId, Number(file.fileTypeId), file, transaction);
        if (file.status !== 'PENDING') throw { status: 409, message: 'La carga ya fue confirmada.' };
        const changes = { status: 'UPLOADED', fileStatus: [7, 8].includes(Number(file.fileTypeId)) ? 'DELIVERED' : 'PENDING' };
        if (Number(file.fileTypeId) === 6) {
            const terna = await studentTerna(file.userId, transaction);
            const revision = revisionOf(file);
            const fecha = new Date().toISOString();
            changes.revision = { ...revision, esperandoCambios: false, version: file.storedName,
                fechaInicioRevision: fecha, fechaInicioAlumno: null,
                historial: [...revision.historial, { accion: 'entrega', etapa: revision.etapa, usuario: user.userId,
                    version: file.storedName, fechaInicio: revision.fechaInicioAlumno, fecha }] };
            await terna.update({ idEstadoTerna: 3 }, { transaction });
        }
        return changes;
    }
    if (body.status === 'FAILED' && file.status === 'PENDING') {
        await uploadAccess(user, file.userId, Number(file.fileTypeId), file, transaction);
        return { status: 'FAILED' };
    }
    if (body.status !== undefined || !['DELIVERED', 'CHANGE_REQUESTED'].includes(body.fileStatus)) {
        throw { status: 400, message: 'Operación de revisión no válida.' };
    }
    if (![1, 2].includes(Number(user.roleId))) throw { status: 403, message: 'Solo los docentes asignados pueden revisar documentos.' };
    if (file.status !== 'UPLOADED' || reviewStatus(file) !== 'PENDING' || [7, 8].includes(Number(file.fileTypeId))) {
        throw { status: 409, message: 'El documento no está pendiente de revisión.' };
    }
    if (Number(file.fileTypeId) !== 6) return { fileStatus: body.fileStatus };
    const terna = await studentTerna(file.userId, transaction);
    const revision = revisionOf(file);
    if (terna.defensa || Number(terna.idEstadoTerna) === 4 || revision.esperandoCambios) {
        throw { status: 409, message: 'La monografía no está pendiente de revisión.' };
    }
    const reviewer = await db.detalleTerna.findOne({ where: { ternaId: terna.ternaId, docenteId: user.userId, rol: revision.etapa }, transaction });
    if (!reviewer || !STAGES.slice(0, 3).includes(revision.etapa)) {
        throw { status: 403, message: 'Solo el revisor de la etapa actual puede aprobar o solicitar cambios.' };
    }
    if (body.version !== file.storedName || body.etapa !== revision.etapa) {
        throw { status: 409, message: 'El archivo o la etapa cambió. Actualiza la pantalla antes de revisar.' };
    }
    if (revision.historial.some(item => item.etapa === revision.etapa && item.accion === 'aprobacion')) {
        throw { status: 409, message: 'Esta etapa ya fue aprobada.' };
    }
    const comment = String(body.comentario || '').trim();
    if (comment.length > 2000 || (body.fileStatus === 'CHANGE_REQUESTED' && !comment)) {
        throw { status: 400, message: 'Indica los cambios solicitados (máximo 2000 caracteres).' };
    }
    const approved = body.fileStatus === 'DELIVERED';
    const next = approved ? STAGES[STAGES.indexOf(revision.etapa) + 1] : revision.etapa;
    const fecha = new Date().toISOString();
    return {
        fileStatus: approved ? (next === 'defensa' ? 'DELIVERED' : 'PENDING') : 'CHANGE_REQUESTED',
        revision: { ...revision, etapa: next, esperandoCambios: !approved,
            fechaInicioRevision: approved && next !== 'defensa' ? fecha : null,
            fechaInicioAlumno: approved ? null : fecha,
            historial: [...revision.historial, { etapa: revision.etapa, accion: approved ? 'aprobacion' : 'cambios',
                usuario: user.userId, comentario: comment, version: file.storedName, fechaInicio: revision.fechaInicioRevision, fecha }] }
    };
}

module.exports = { uploadAccess, transition, revisionOf, reviewStatus, studentTerna };
