'use strict';

const db = require('../config/db');
const { canAccessStudent } = require('./accessService');
const { requireDocumentTypeAccess } = require('./ternaDocumentService');
const STAGES = ['tecnico', 'estilo', 'coordina', 'defensa'];

async function studentTerna(userId, transaction) {
    const ternas = await db.terna.findAll({ where: { alumnoId: userId }, transaction,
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
        (Number(user.roleId) === 3 && String(user.userId) !== String(userId))) {
        throw { status: 403, message: 'Solo el alumno titular o el coordinador de terna para los documentos 7 y 8 pueden realizar esta entrega.' };
    }
    if (Number(user.roleId) === 2) {
        const terna = await studentTerna(userId, transaction);
        const coordinator = await db.detalleTerna.findOne({ where: {
            ternaId: terna.ternaId, docenteId: user.userId, rol: 'coordina'
        }, transaction });
        if (!coordinator) throw { status: 403, message: 'Solo el coordinador de esta terna puede entregar los documentos 7 y 8.' };
    }
    if (current && current.status === 'UPLOADED' && current.fileStatus !== 'CHANGE_REQUESTED') {
        throw { status: 409, message: 'El documento ya está en revisión o aprobado. Espera una solicitud de cambios.' };
    }
    if (type === 6) {
        const terna = await studentTerna(userId, transaction);
        const practice = await db.practica.findByPk(terna.ternaId, { transaction });
        if (!require('./practicaRules').practiceIndicators(practice).puedeEntregarMonografia) {
            throw { status: 409, message: practice ? 'La monografía se habilita 14 días naturales antes de finalizar la práctica.' : 'Coordinación debe configurar las fechas de práctica antes de entregar la monografía.' };
        }
        if (terna.idEstadoTerna === 4 || terna.defensa || current?.revision?.etapa === 'defensa') {
            throw { status: 409, message: 'La monografía ya está aprobada para defensa.' };
        }
    }
}

async function deliveryTypes(user, userId) {
    if (Number(user.roleId) === 3) {
        if (String(user.userId) !== String(userId)) return [];
        const ternas = await db.terna.findAll({ where: { alumnoId: userId } });
        const practice = ternas.length === 1 ? await db.practica.findByPk(ternas[0].ternaId) : null;
        return [1, 2, 3, 4, 5, 7, 8].concat(require('./practicaRules').practiceIndicators(practice).puedeEntregarMonografia ? [6] : []).sort((a, b) => a - b);
    }
    if (Number(user.roleId) !== 2) return [];
    const terna = await studentTerna(userId);
    const coordinator = await db.detalleTerna.findOne({ where: {
        ternaId: terna.ternaId, docenteId: user.userId, rol: 'coordina'
    } });
    return coordinator ? [7, 8] : [];
}

function revisionOf(file) {
    // Los archivos antiguos se revisan desde técnico: no se inventan aprobaciones previas.
    const revision = { etapa: 'tecnico', ...(file.revision || {}) };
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
        const changes = { status: 'UPLOADED', fileStatus: 'PENDING' };
        if (Number(file.fileTypeId) === 6) {
            const terna = await studentTerna(file.userId, transaction);
            const revision = revisionOf(file);
            const fecha = new Date().toISOString();
            changes.revision = { ...revision, esperandoCambios: false, version: file.storedName,
                fechaInicioRevision: fecha, fechaInicioAlumno: null,
                historial: [...revision.historial, { accion: 'entrega', etapa: revision.etapa, usuario: user.userId,
                    version: file.storedName, fechaInicio: revision.fechaInicioAlumno, fecha }] };
            await terna.update({ idEstadoTerna: 3 }, { transaction });
        } else {
            const revision = file.revision || {};
            changes.revision = { ...revision, historial: [...(revision.historial || []), {
                accion: 'entrega', usuario: user.userId, rol: Number(user.roleId),
                version: file.storedName, fecha: new Date().toISOString()
            }] };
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
    if (Number(file.fileTypeId) !== 6) {
        if (Number(user.roleId) !== 1) throw { status: 403, message: 'La revisión administrativa corresponde al coordinador académico.' };
        if (file.status !== 'UPLOADED' || (file.fileStatus !== 'PENDING' &&
            !(file.fileStatus === 'DELIVERED' && body.fileStatus === 'CHANGE_REQUESTED'))) {
            throw { status: 409, message: 'El documento no admite esta revisión.' };
        }
        if (body.version !== file.storedName) throw { status: 409, message: 'La versión cambió. Actualiza la pantalla antes de revisar.' };
        const comment = typeof body.comentario === 'string' ? body.comentario.trim() : '';
        if (comment.length > 2000 || (body.fileStatus === 'CHANGE_REQUESTED' && !comment)) {
            throw { status: 400, message: 'Indica los cambios solicitados (máximo 2000 caracteres).' };
        }
        const revision = file.revision || {};
        return { fileStatus: body.fileStatus, revision: { ...revision,
            historial: [...(revision.historial || []), {
                accion: body.fileStatus === 'DELIVERED' ? 'aprobacion' : 'cambios',
                usuario: user.userId, rol: Number(user.roleId), comentario: comment,
                version: file.storedName, fecha: new Date().toISOString()
            }] } };
    }
    if (![1, 2].includes(Number(user.roleId))) throw { status: 403, message: 'Solo los docentes asignados pueden revisar documentos.' };
    if (file.status !== 'UPLOADED' || reviewStatus(file) !== 'PENDING') {
        throw { status: 409, message: 'El documento no está pendiente de revisión.' };
    }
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

async function storedTransition(user, file, body, transaction) {
    const pending = file.revision?.cargaPendiente;
    let changes;
    if (body.status === 'UPLOADED' && pending) {
        if (body.cargaId !== pending.storedName || String(pending.usuario) !== String(user.userId)) {
            throw { status: 409, message: 'La reserva de carga cambió. Vuelve a entregar el documento.' };
        }
        await uploadAccess(user, file.userId, Number(file.fileTypeId), file, transaction);
        const { cargaPendiente, ...revision } = file.revision;
        const { usuario, rol, versionAnterior, ...metadata } = cargaPendiente;
        delete metadata.fecha;
        if (versionAnterior && versionAnterior !== file.storedName) {
            throw { status: 409, message: 'El documento vigente cambió durante la carga.' };
        }
        // Solo los metadatos autorizados de una reserva del servidor pueden activarse.
        await require('./gcpBucketService').verifyUploadedFile(metadata);
        const candidate = { ...metadata, revision };
        changes = { ...metadata, ...await transition(user, candidate, body, transaction) };
        if (file.status === 'UPLOADED') {
            const previous = {};
            for (const key of ['originalName', 'storedName', 'mimeType', 'sizeBytes', 'provider', 'bucketName', 'fileUrl']) {
                previous[key] = file[key];
            }
            changes.revision.versiones = [...(revision.versiones || []), previous];
        }
        changes.revision.entregaActual = { usuario, rol, fecha: new Date().toISOString(), version: metadata.storedName };
    } else if (body.status === 'FAILED' && pending) {
        if (body.cargaId !== pending.storedName || String(pending.usuario) !== String(user.userId)) {
            throw { status: 409, message: 'La reserva de carga cambió.' };
        }
        const revision = { ...file.revision };
        delete revision.cargaPendiente;
        changes = { revision, ...(file.status === 'UPLOADED' ? {} : { status: 'FAILED' }) };
    } else {
        if (body.status === 'UPLOADED') {
            throw { status: 409, message: 'Solicita una nueva URL antes de confirmar la entrega.' };
        }
        changes = await transition(user, file, body, transaction);
    }
    return changes;
}

async function notifyTransition(file, changes, transaction) {
    const ternas = await db.terna.findAll({ where: { alumnoId: file.userId }, transaction });
    if (ternas.length !== 1) return;
    const terna = ternas[0];
    const history = changes.revision?.historial;
    if (!history?.length) return;
    const last = history[history.length - 1];
    const identity = `${file.archivoId}:${history.length}`;
    let event, recipients;
    if (Number(file.fileTypeId) === 6) {
        if (last.accion === 'cambios') { event = 'CAMBIOS_MONOGRAFIA'; recipients = ['student']; }
        else if (changes.revision.etapa === 'defensa') { event = 'MONOGRAFIA_APROBADA'; recipients = ['student', 'admin']; }
        else { event = last.accion === 'entrega' && history.some(item => item.accion === 'cambios') ? 'CORRECCION' : 'REVISION'; recipients = [changes.revision.etapa]; }
    } else if (last.accion === 'entrega') { event = 'ENTREGA_ADMIN'; recipients = ['admin']; }
    else if (last.accion === 'cambios') { event = 'CAMBIOS_ADMIN'; recipients = ['student', ...([7, 8].includes(Number(file.fileTypeId)) ? ['coordina'] : [])]; }
    if (event) await require('./practicaMailService').queue(terna, event, identity, recipients, transaction);
}

module.exports = { storedTransition, uploadAccess, transition, revisionOf, reviewStatus, studentTerna, deliveryTypes, notifyTransition };
