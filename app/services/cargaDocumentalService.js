'use strict';

const crypto = require('crypto');
const db = require('../config/db');
const { isAdmin } = require('./accessService');
const storage = require('./cargaDocumentalStorageService');
const rules = require('./cargaDocumentalRules');
const catalog = require('./cargaCatalogoService');
const reportRules = require('./informeGestionDocenteRules');

const plain = row => row?.get ? row.get({ plain: true }) : row;
const same = (a, b) => (a || null) === (b || null);

function role(user) {
    if (!user || (!isAdmin(user) && Number(user.roleId) !== 2)) rules.fail(403, 'No tienes acceso a la documentación docente.');
    return isAdmin(user) ? 'ADMINISTRADOR' : 'DOCENTE';
}

async function context(user, asignacionId, transaction) {
    const actorRole = role(user);
    if (!/^[1-9]\d*$/.test(String(asignacionId)) || !Number.isSafeInteger(Number(asignacionId))) rules.fail(400, 'Asignación no válida.');
    const assignment = await db.secciones.findByPk(Number(asignacionId), {
        attributes: ['id_detalle', 'docenteId', 'id_periodo', 'id_ccb', 'seccion'], transaction, lock: transaction.LOCK.UPDATE
    });
    if (!assignment) rules.fail(404, 'La asignación docente no existe.');
    if (actorRole === 'DOCENTE' && String(assignment.docenteId) !== String(user.userId)) {
        rules.fail(403, 'Solo puedes acceder a documentación de tus propias asignaciones.');
    }
    const period = await db.periodos.findByPk(assignment.id_periodo, { attributes: ['id_periodo', 'fecha_inicio', 'fecha_final'], transaction });
    const teacher = await db.docente.findByPk(assignment.docenteId, { attributes: ['docenteId', 'nombre', 'estadoDocente'], transaction });
    if (!period || !teacher) rules.fail(409, 'La asignación no tiene docente o período válidos.');
    const catalogo = await catalog.get(period, transaction);
    return { assignment, period, teacher, user, actorRole, transaction, catalogo };
}

function assertDocument(doc, ctx) {
    if (doc && (String(doc.docenteId) !== String(ctx.assignment.docenteId) || doc.id_periodo !== ctx.assignment.id_periodo)) {
        rules.fail(409, 'La asignación cambió de docente o período. Su documentación histórica requiere revisión administrativa; no se mezclará con otra asignación.');
    }
}

async function document(ctx, tipo, create = false) {
    rules.documentType(tipo, ctx.catalogo.tipos);
    let doc = await db.cargaDocumento.findOne({ where: { asignacionId: ctx.assignment.id_detalle, tipo }, transaction: ctx.transaction });
    assertDocument(doc, ctx);
    if (!doc && create) doc = await db.cargaDocumento.create({ documentoId: crypto.randomUUID(),
        asignacionId: ctx.assignment.id_detalle, tipo, docenteId: ctx.assignment.docenteId,
        id_periodo: ctx.assignment.id_periodo, estado: 'PENDIENTE', versionActualId: null, solicitudActivaId: null
    }, { transaction: ctx.transaction });
    return doc;
}

async function event(ctx, doc, tipo, mensaje, versionId = null, solicitudId = null) {
    return db.cargaEvento.create({ eventoId: crypto.randomUUID(), documentoId: doc.documentoId, versionId,
        solicitudId, tipo, mensaje, autorId: String(ctx.user.userId),
        autorNombre: ctx.actorRole === 'DOCENTE' ? ctx.teacher.nombre : String(ctx.user.userId),
        autorRol: ctx.actorRole, fecha: new Date()
    }, { transaction: ctx.transaction });
}

function versionDto(row, events) {
    const version = plain(row);
    return { versionId: version.versionId, cargaId: version.cargaId, numero: version.numero, nombre: version.nombre, mime: version.mime,
        tamano: version.tamano, confirmadaEn: version.confirmadaEn, autorId: version.autorId,
        motivo: version.motivo || null, solicitudId: version.solicitudId || null,
        aprobaciones: events.filter(e => e.tipo === 'APROBACION' && e.versionId === version.versionId) };
}

async function snapshot(ctx, now = new Date()) {
    const documents = [];
    for (const type of ctx.catalogo.tipos) {
        const doc = await document(ctx, type.tipo);
        const events = doc ? (await db.cargaEvento.findAll({ where: { documentoId: doc.documentoId },
            order: [['fecha', 'ASC'], ['eventoId', 'ASC']], transaction: ctx.transaction })).map(plain) : [];
        const versions = doc ? await db.cargaVersion.findAll({ where: { documentoId: doc.documentoId },
            order: [['numero', 'DESC']], transaction: ctx.transaction }) : [];
        const forms = doc && type.tipo === 'GESTION_CLASE' && db.informeGestionClase ? await db.informeGestionClase.findAll({
            where: { documentoId: doc.documentoId }, transaction: ctx.transaction
        }) : [];
        const history = versions.map(v => ({ ...versionDto(v, events), ...(type.tipo === 'GESTION_CLASE' ? { formulario: forms.some(form => form.cargaId === v.cargaId) } : {}) }));
        const current = history.find(v => v.versionId === doc?.versionActualId) || null;
        const deadline = doc?.limitePuntualidad || (type.tipo === 'JORNALIZACIONES' ? rules.periodWindow(ctx.period, now).deadline : null);
        const restriction = rules.uploadRestriction(type.tipo, doc, ctx.teacher, ctx.period, now);
        documents.push({ ...type, modalidad: type.tipo === reportRules.TYPE || (type.tipo === 'GESTION_CLASE' && ctx.catalogo.revision === 2) ? 'FORMULARIO' : 'ARCHIVO',
            documentoId: doc?.documentoId || null, estado: doc?.estado || 'PENDIENTE',
            primeraEntrega: doc?.primeraEntrega || null, ultimaSustitucion: doc?.ultimaSustitucion || null,
            puntualidad: doc?.puntualidad || (type.tipo === 'JORNALIZACIONES' ? 'SIN_ENTREGA' : 'NO_APLICA'),
            limitePuntualidad: deadline, actualizadoFueraPlazo: Boolean(deadline && doc?.ultimaSustitucion &&
                new Date(doc.ultimaSustitucion) >= new Date(deadline)),
            proximaEntregaFueraPlazo: Boolean(deadline && now >= new Date(deadline)),
            versionActual: current, versiones: history, observaciones: events,
            solicitudActiva: events.find(e => e.eventoId === doc?.solicitudActivaId) || null,
            puedeEntregar: ctx.actorRole === 'DOCENTE' && !restriction, impedimento: restriction,
            puedeRevisar: ctx.actorRole === 'ADMINISTRADOR' && Boolean(current),
            aprobadaEn: doc?.estado === 'APROBADO' ? current?.aprobaciones[current.aprobaciones.length - 1]?.fecha || null : null
        });
    }
    const block = await db.carrera_clase_bloque.findByPk(ctx.assignment.id_ccb, { transaction: ctx.transaction });
    const clase = block ? await db.clases.findByPk(block.id_clase, { transaction: ctx.transaction }) : null;
    return { asignacion: { asignacionId: ctx.assignment.id_detalle, docenteId: ctx.assignment.docenteId,
        docenteNombre: ctx.teacher.nombre, periodo: ctx.assignment.id_periodo, seccion: ctx.assignment.seccion,
        facultadId: block?.facultadId || null, clase: clase?.nombre_clase || null },
        catalogo: { revision: ctx.catalogo.revision, tipos: ctx.catalogo.tipos.map(type => type.tipo) },
        documentos: documents, indicadores: {
            entregados: documents.filter(d => d.versionActual).length,
            aprobados: documents.filter(d => d.estado === 'APROBADO').length,
            correcciones: documents.filter(d => d.estado === 'CORRECCION_SOLICITADA').length,
            tardios: documents.filter(d => d.puntualidad === 'TARDIA').length, total: documents.length
        } };
}

async function inAssignment(user, id, callback) {
    role(user);
    return db.sequelize.transaction(async transaction => callback(await context(user, id, transaction)));
}

async function get(user, id) {
    return inAssignment(user, id, ctx => snapshot(ctx));
}

async function reserve(user, id, tipo, body, now = new Date()) {
    return inAssignment(user, id, async ctx => {
        if (ctx.actorRole !== 'DOCENTE') rules.fail(403, 'Solo el docente responsable puede entregar documentos.');
        if (tipo === reportRules.TYPE || (tipo === 'GESTION_CLASE' && ctx.catalogo.revision === 2)) rules.fail(400, 'Este documento se prepara mediante su formulario digital.');
        const file = rules.validateFile(body.archivo);
        const doc = await document(ctx, tipo, true);
        const restriction = rules.uploadRestriction(tipo, doc, ctx.teacher, ctx.period, now);
        if (restriction) rules.fail(409, restriction);
        if (!same(body.versionBaseId, doc.versionActualId)) rules.fail(409, 'Existe una versión diferente; actualiza la documentación.');
        if (!same(body.solicitudId, doc.solicitudActivaId)) rules.fail(409, 'La solicitud de corrección cambió; actualiza la documentación.');
        const cargaId = crypto.randomUUID(), expiraEn = new Date(now.getTime() + 15 * 60000);
        const reservation = await db.cargaReserva.create({ cargaId, documentoId: doc.documentoId,
            autorId: String(user.userId), versionBaseId: doc.versionActualId || null,
            solicitudId: doc.solicitudActivaId || null, objeto: storage.objectName(ctx.assignment.id_detalle, tipo, cargaId, file),
            ...file, motivo: body.motivo ? rules.message(body.motivo) : null, creadaEn: now, expiraEn, versionConfirmadaId: null
        }, { transaction: ctx.transaction });
        return { cargaId, expiraEn, ...await storage.signedUpload(reservation) };
    });
}

async function confirm(user, id, tipo, body, now) {
    rules.validId(body.cargaId);
    const time = () => typeof now === 'function' ? now() : now || new Date();
    return inAssignment(user, id, async ctx => {
        if (ctx.actorRole !== 'DOCENTE') rules.fail(403, 'Solo el docente responsable puede confirmar una entrega.');
        const doc = await document(ctx, tipo);
        const reservation = doc && await db.cargaReserva.findOne({ where: {
            cargaId: body.cargaId, documentoId: doc.documentoId, autorId: String(user.userId)
        }, transaction: ctx.transaction });
        if (!reservation) rules.fail(404, 'La carga autorizada no existe para este documento.');
        // Reintentar una confirmación ya aplicada no crea otra versión ni otro evento.
        if (reservation.versionConfirmadaId) return snapshot(ctx, time());
        const restriction = rules.uploadRestriction(tipo, doc, ctx.teacher, ctx.period, time());
        if (restriction) rules.fail(409, restriction);
        if (!same(reservation.versionBaseId, doc.versionActualId) || !same(reservation.solicitudId, doc.solicitudActivaId)) {
            rules.fail(409, 'El documento o la solicitud cambió durante la carga. Consulta la versión vigente antes de reintentar.');
        }
        const formModel = tipo === reportRules.TYPE ? db.informeGestionDocente : tipo === 'GESTION_CLASE' ? db.informeGestionClase : null;
        const form = formModel ? await formModel.findOne({
            where: { cargaId: reservation.cargaId, documentoId: doc.documentoId, autorId: String(user.userId) }, transaction: ctx.transaction
        }) : null;
        if (tipo === reportRules.TYPE && !form) rules.fail(409, 'La carga no tiene un informe académico asociado.');
        if (form && tipo === 'GESTION_CLASE') await require('./informeGestionClaseEvidenceService').verifyConfirmed(ctx, form);
        const metadata = form ? await storage.verifyGenerated(reservation, form.pdfSha256) : await storage.verify(reservation);
        // La entrega se fecha después de verificar GCS, no al recibir la petición.
        const confirmedAt = time();
        const confirmedRestriction = rules.uploadRestriction(tipo, doc, ctx.teacher, ctx.period, confirmedAt);
        if (confirmedRestriction) rules.fail(409, confirmedRestriction);
        if (form && reportRules.institutionalDay(confirmedAt) !== form.fechaPdf) {
            rules.fail(409, 'La fecha cambió. Reanuda la entrega del formulario para conservar los datos y renovar su PDF.');
        }
        if (form && confirmedAt >= new Date(reservation.expiraEn)) rules.fail(409, 'Reanuda el formulario para renovar su reserva vencida.');
        const current = doc.versionActualId ? await db.cargaVersion.findByPk(doc.versionActualId, { transaction: ctx.transaction }) : null;
        const version = await db.cargaVersion.create({ versionId: crypto.randomUUID(), documentoId: doc.documentoId,
            numero: current ? current.numero + 1 : 1, objeto: reservation.objeto, nombre: reservation.nombre,
            mime: reservation.mime, tamano: reservation.tamano, ...metadata, confirmadaEn: confirmedAt,
            autorId: String(user.userId), motivo: reservation.motivo,
            solicitudId: reservation.solicitudId || (doc.estado === 'CORREGIDO' ? current?.solicitudId : null),
            cargaId: reservation.cargaId
        }, { transaction: ctx.transaction });
        const first = !doc.primeraEntrega;
        const deadline = tipo === 'JORNALIZACIONES' ? rules.periodWindow(ctx.period, confirmedAt).deadline : null;
        await doc.update({ versionActualId: version.versionId, estado: rules.nextDeliveryState(doc), solicitudActivaId: null,
            ...(first ? { primeraEntrega: confirmedAt, limitePuntualidad: deadline,
                puntualidad: tipo !== 'JORNALIZACIONES' ? 'NO_APLICA' : deadline ? (confirmedAt < deadline ? 'PUNTUAL' : 'TARDIA') : 'SIN_CONFIGURACION' }
                : { ultimaSustitucion: confirmedAt })
        }, { transaction: ctx.transaction });
        await reservation.update({ versionConfirmadaId: version.versionId }, { transaction: ctx.transaction });
        await event(ctx, doc, 'ENTREGA', first ? 'Primera entrega confirmada.' : 'Nueva versión confirmada.', version.versionId, version.solicitudId);
        return snapshot(ctx, confirmedAt);
    });
}

async function observe(user, id, tipo, body) {
    const text = rules.message(body.mensaje);
    return inAssignment(user, id, async ctx => {
        const doc = await document(ctx, tipo, true);
        if (!same(body.versionId, doc.versionActualId)) rules.fail(409, 'La versión cambió; revisa el contexto antes de enviar la observación.');
        if (body.solicitudId) {
            rules.validId(body.solicitudId);
            const request = await db.cargaEvento.findOne({ where: { eventoId: body.solicitudId,
                documentoId: doc.documentoId, tipo: 'SOLICITUD_CORRECCION' }, transaction: ctx.transaction });
            if (!request) rules.fail(400, 'La solicitud no pertenece al documento.');
        }
        await event(ctx, doc, body.solicitudId && ctx.actorRole === 'DOCENTE' ? 'RESPUESTA' : 'OBSERVACION',
            text, doc.versionActualId, body.solicitudId || null);
        return snapshot(ctx);
    });
}

async function review(user, id, tipo, body) {
    rules.validId(body.versionId);
    if (!['APROBAR', 'SOLICITAR_CORRECCION'].includes(body.accion)) rules.fail(400, 'Acción de revisión no válida.');
    const text = body.accion === 'SOLICITAR_CORRECCION' ? rules.message(body.mensaje) : 'Versión aprobada.';
    return inAssignment(user, id, async ctx => {
        if (ctx.actorRole !== 'ADMINISTRADOR') rules.fail(403, 'Solo el coordinador académico puede revisar documentos.');
        const doc = await document(ctx, tipo);
        if (!doc?.versionActualId) rules.fail(409, 'Debes esperar una primera entrega confirmada.');
        if (doc.versionActualId !== body.versionId) rules.fail(409, 'Existe una nueva versión. Debes revisarla antes de aprobar o solicitar correcciones.');
        if (body.accion === 'SOLICITAR_CORRECCION') {
            if (doc.solicitudActivaId || !['ENTREGADO', 'CORREGIDO', 'APROBADO'].includes(doc.estado)) {
                rules.fail(409, 'Ya existe una solicitud de corrección activa. Puedes complementarla mediante observaciones.');
            }
            const request = await event(ctx, doc, 'SOLICITUD_CORRECCION', text, body.versionId);
            await doc.update({ estado: 'CORRECCION_SOLICITADA', solicitudActivaId: request.eventoId }, { transaction: ctx.transaction });
        } else if (doc.estado !== 'APROBADO') {
            if (!['ENTREGADO', 'CORREGIDO'].includes(doc.estado)) rules.fail(409, 'La corrección solicitada requiere una nueva versión antes de aprobar.');
            await event(ctx, doc, 'APROBACION', text, body.versionId);
            await doc.update({ estado: 'APROBADO' }, { transaction: ctx.transaction });
        }
        return snapshot(ctx);
    });
}

async function download(user, id, tipo, versionId, descargar) {
    rules.validId(versionId);
    return inAssignment(user, id, async ctx => {
        const doc = await document(ctx, tipo);
        const version = doc && await db.cargaVersion.findOne({ where: { versionId, documentoId: doc.documentoId }, transaction: ctx.transaction });
        if (!version) rules.fail(404, 'La versión documental no existe para esta asignación.');
        return { versionId, nombre: version.nombre, downloadUrl: await storage.signedDownload(version, descargar) };
    });
}

// Coordinación interna de formularios: reutiliza la misma autorización y transacción documental.
module.exports = { get, reserve, confirm, observe, review, download, inAssignment, document };
