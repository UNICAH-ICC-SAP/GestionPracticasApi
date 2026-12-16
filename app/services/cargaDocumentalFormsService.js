'use strict';

const crypto = require('crypto');
const db = require('../config/db');
const documents = require('./cargaDocumentalService');
const rules = require('./cargaDocumentalRules');
const teacherRules = require('./informeGestionDocenteRules');
const classRules = require('./informeGestionClaseRules');
const evidence = require('./informeGestionClaseEvidenceService');
const definition = tipo => {
    if (tipo === teacherRules.TYPE) return { report: teacherRules, model: db.informeGestionDocente, pdf: require('./informeGestionDocentePdfService'), revision: 2 };
    if (tipo === classRules.TYPE) return { report: classRules, model: db.informeGestionClase, pdf: require('./informeGestionClasePdfService'), revision: 1 };
    rules.fail(400, 'Este tipo documental no tiene formulario digital.');
};
const storage = require('./cargaDocumentalStorageService');
const same = (a, b) => (a || null) === (b || null);
const plain = row => row?.get ? row.get({ plain: true }) : row;
const persistedInstant = value => new Date(Math.floor(value.getTime() / 1000) * 1000);

async function dto(row, ctx, tipo) {
    const { report } = definition(tipo);
    const data = plain(row);
    return { asignacionId: ctx.assignment.id_detalle, tipo: report.TYPE, docenteId: data.autorId,
        informeId: data.informeId, cargaId: data.cargaId, creadaEn: data.creadaEn,
        versionBaseId: data.versionBaseId, solicitudId: data.solicitudId, fechaPdf: data.fechaPdf,
        valores: Object.fromEntries(report.FIELDS.map(field => [field, data[field]])),
        ...(tipo === classRules.TYPE ? { evidencias: (await evidence.rows(row, ctx)).map(evidence.dto) } : {}),
        contexto: { docenteNombre: data.docenteNombre, claseCodigo: data.claseCodigo, claseNombre: data.claseNombre,
            seccion: data.seccion, facultadNombre: data.facultadNombre, anio: data.anio } };
}

async function writable(ctx, tipo, now, checkPeriod = true) {
    definition(tipo);
    if (tipo === classRules.TYPE && ctx.catalogo.revision !== 2) rules.fail(409, 'Este período conserva su modalidad documental histórica.');
    if (ctx.actorRole !== 'DOCENTE') rules.fail(403, 'Solo el docente titular puede preparar un informe.');
    const doc = await documents.document(ctx, tipo, true);
    const restriction = rules.uploadRestriction(tipo, doc, ctx.teacher, ctx.period, now);
    if (checkPeriod && restriction) rules.fail(409, restriction);
    return doc;
}

function assertBase(form, doc) {
    if (!same(form.versionBaseId, doc.versionActualId) || !same(form.solicitudId, doc.solicitudActivaId)) {
        rules.fail(409, 'La versión base o la solicitud de corrección cambió. Consulta el documento vigente.');
    }
}

async function academicContext(ctx) {
    const options = { transaction: ctx.transaction };
    const block = await db.carrera_clase_bloque.findByPk(ctx.assignment.id_ccb, options);
    const clase = block && await db.clases.findByPk(block.id_clase, options);
    const faculty = block && await db.facultad.findByPk(block.facultadId, options);
    const data = { docenteNombre: ctx.teacher.nombre, claseCodigo: clase?.id_clase, claseNombre: clase?.nombre_clase,
        seccion: ctx.assignment.seccion, facultadId: faculty?.facultadId, facultadNombre: faculty?.nombreFacultad,
        periodoInicio: rules.dateOnly(ctx.period.fecha_inicio), periodoFin: rules.dateOnly(ctx.period.fecha_final) };
    if (Object.values(data).some(value => typeof value !== 'string' || !value.trim()) || data.periodoInicio > data.periodoFin) {
        rules.fail(409, 'Completa el contexto académico oficial antes de preparar el informe.');
    }
    return { ...data, anio: Number(data.periodoInicio.slice(0, 4)) };
}

async function prepare(user, id, tipo, body, now = new Date()) {
    const { report, model, revision } = definition(tipo);
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.informeId !== 'string') rules.fail(400, 'Preparación no válida.');
    rules.validId(body.informeId);
    for (const key of ['versionBaseId', 'solicitudId']) {
        if (body[key] !== null) {
            if (typeof body[key] !== 'string') rules.fail(400, 'La base y la solicitud deben ser identificadores o null.');
            rules.validId(body[key]);
        }
    }
    const values = report.validate(body.valores);
    if (tipo === classRules.TYPE) classRules.manifest(body.evidencias);
    return documents.inAssignment(user, id, async ctx => {
        const doc = await writable(ctx, tipo, now, false);
        const existing = await model.findByPk(body.informeId, { transaction: ctx.transaction });
        if (existing) {
            if (existing.documentoId !== doc.documentoId || existing.autorId !== String(user.userId) ||
                report.FIELDS.some(field => existing[field] !== values[field]) ||
                !same(existing.versionBaseId, body.versionBaseId) || !same(existing.solicitudId, body.solicitudId)) {
                rules.fail(409, 'El identificador de preparación ya corresponde a otro contenido o contexto.');
            }
            if (tipo === classRules.TYPE) await evidence.matches(ctx, existing, body.evidencias);
            return dto(existing, ctx, tipo);
        }
        const restriction = rules.uploadRestriction(tipo, doc, ctx.teacher, ctx.period, now);
        if (restriction) rules.fail(409, restriction);
        assertBase(body, doc);
        if (body.versionBaseId) rules.validId(body.versionBaseId);
        if (body.solicitudId) rules.validId(body.solicitudId);
        const row = await model.create({ informeId: body.informeId, documentoId: doc.documentoId,
            autorId: String(user.userId), versionBaseId: doc.versionActualId || null, solicitudId: doc.solicitudActivaId || null,
            creadaEn: persistedInstant(now), revisionFormato: revision, cargaId: null, fechaPdf: null, pdfSha256: null,
            ...await academicContext(ctx), ...values }, { transaction: ctx.transaction });
        if (tipo === classRules.TYPE) await evidence.create(ctx, row, body.evidencias);
        return dto(row, ctx, tipo);
    });
}

async function list(user, id, tipo) {
    const { report, model } = definition(tipo);
    return documents.inAssignment(user, id, async ctx => {
        if (ctx.actorRole !== 'DOCENTE') rules.fail(403, 'Las preparaciones pendientes corresponden al docente titular.');
        const doc = await documents.document(ctx, tipo);
        if (!doc) return [];
        const rows = await model.findAll({ where: { documentoId: doc.documentoId, autorId: String(user.userId) },
            order: [['creadaEn', 'DESC'], ['informeId', 'DESC']], transaction: ctx.transaction });
        const versions = await db.cargaVersion.findAll({ where: { documentoId: doc.documentoId }, transaction: ctx.transaction });
        const confirmed = new Set(versions.map(version => version.cargaId));
        const completed = new Set(rows.filter(row => confirmed.has(row.cargaId)).map(row => row.informeId));
        // Se conserva el intento anterior, pero una renovación confirmada ya no es un borrador pendiente.
        for (let step = 0; step < rows.length; step++) {
            let advanced = false;
            for (const row of rows) {
                if (!completed.has(row.informeId) && rows.some(next => completed.has(next.informeId) && renewedFrom(row, next, report))) {
                    completed.add(row.informeId); advanced = true;
                }
            }
            if (!advanced) break;
        }
        return Promise.all(rows.filter(row => !completed.has(row.informeId)).map(row => dto(row, ctx, tipo)));
    });
}

async function read(user, id, tipo, versionId) {
    const { report, model } = definition(tipo);
    rules.validId(versionId);
    return documents.inAssignment(user, id, async ctx => {
        const doc = await documents.document(ctx, tipo);
        const version = doc && await db.cargaVersion.findOne({ where: { documentoId: doc.documentoId, versionId }, transaction: ctx.transaction });
        if (!version || tipo !== report.TYPE) rules.fail(404, 'El informe confirmado no existe en este contexto.');
        const form = await model.findOne({ where: { documentoId: doc.documentoId, cargaId: version.cargaId }, transaction: ctx.transaction });
        if (!form) rules.fail(404, 'Esta versión histórica no tiene datos de formulario.');
        return dto(form, ctx, tipo);
    });
}

function renewalId(previous, day) {
    const hex = crypto.createHash('sha256').update(`renovacion:${previous}:${day}`).digest('hex').slice(0, 32);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function renewedFrom(previous, next, report) {
    return same(previous.versionBaseId, next.versionBaseId) && same(previous.solicitudId, next.solicitudId) &&
        report.FIELDS.every(field => previous[field] === next[field]) &&
        renewalId(previous.informeId, teacherRules.institutionalDay(next.creadaEn)) === next.informeId;
}

async function confirmedRenewal(form, ctx, tipo) {
    const { report, model } = definition(tipo);
    const rows = await model.findAll({ where: { documentoId: form.documentoId, autorId: form.autorId }, transaction: ctx.transaction });
    const reached = new Set([form.informeId]);
    // El vínculo técnico es reproducible desde los IDs y fechas persistidos, sin otro estado de negocio.
    for (let step = 0; step < rows.length; step++) {
        let advanced = false;
        for (const row of rows) {
            if (reached.has(row.informeId) || !same(row.versionBaseId, form.versionBaseId) || !same(row.solicitudId, form.solicitudId) ||
                report.FIELDS.some(field => row[field] !== form[field])) continue;
            if (!rows.some(parent => reached.has(parent.informeId) && renewedFrom(parent, row, report))) continue;
            reached.add(row.informeId); advanced = true;
            const reservation = row.cargaId && await db.cargaReserva.findByPk(row.cargaId, { transaction: ctx.transaction });
            if (reservation?.versionConfirmadaId) return reservation;
        }
        if (!advanced) break;
    }
    return null;
}

async function reservePdf(user, id, tipo, body, now, materials) {
    const { report, model, pdf } = definition(tipo);
    if (!body || typeof body.informeId !== 'string') rules.fail(400, 'Preparación no válida.');
    rules.validId(body.informeId);
    return documents.inAssignment(user, id, async ctx => {
        // El reintento confirmado se resuelve antes de caducidad/cambio de día; nunca entrega dos veces.
        if (ctx.actorRole !== 'DOCENTE' || tipo !== report.TYPE) rules.fail(403, 'No puedes entregar este informe.');
        const doc = await documents.document(ctx, tipo);
        let form = doc && await model.findOne({ where: { informeId: body.informeId,
            documentoId: doc.documentoId, autorId: String(user.userId) }, transaction: ctx.transaction });
        if (!form) rules.fail(404, 'La preparación no pertenece al documento autorizado.');
        let reservation = form.cargaId && await db.cargaReserva.findByPk(form.cargaId, { transaction: ctx.transaction });
        if (reservation?.versionConfirmadaId) return { completed: reservation };
        if (!same(form.versionBaseId, doc.versionActualId) || !same(form.solicitudId, doc.solicitudActivaId)) {
            const completed = await confirmedRenewal(form, ctx, tipo);
            if (completed) return { completed };
        }
        await writable(ctx, tipo, now);
        assertBase(form, doc);
        const day = teacherRules.institutionalDay(now);
        while (reservation && (form.fechaPdf !== day || new Date(reservation.expiraEn) <= now)) {
            // El UUID derivado identifica solo el reintento técnico, nunca el recurso ni una URL.
            const nextId = renewalId(form.informeId, day);
            let next = await model.findByPk(nextId, { transaction: ctx.transaction });
            if (next && (next.documentoId !== form.documentoId || next.autorId !== form.autorId ||
                !same(next.versionBaseId, form.versionBaseId) || !same(next.solicitudId, form.solicitudId) ||
                report.FIELDS.some(field => next[field] !== form[field]))) rules.fail(409, 'El reintento pertenece a otra preparación.');
            if (!next) {
                next = await model.create({ ...plain(form), informeId: nextId, creadaEn: persistedInstant(now), cargaId: null, fechaPdf: null, pdfSha256: null }, { transaction: ctx.transaction });
                if (tipo === classRules.TYPE) await evidence.clone(ctx, form, next);
            }
            form = next;
            reservation = form.cargaId && await db.cargaReserva.findByPk(form.cargaId, { transaction: ctx.transaction });
            if (reservation?.versionConfirmadaId) return { completed: reservation };
        }
        if (!(tipo === classRules.TYPE ? [1] : [1, 2]).includes(form.revisionFormato)) rules.fail(409, 'La revisión del formato no es compatible.');
        if (tipo === classRules.TYPE && !materials.has(form.informeId)) {
            const family = await model.findAll({ where: { documentoId: form.documentoId, autorId: form.autorId }, transaction: ctx.transaction });
            let root = form;
            for (let step = 0; step < family.length; step++) {
                const parent = family.find(item => item.informeId !== root.informeId && renewedFrom(item, root, report));
                if (!parent) break;
                root = parent;
            }
            return { needsEvidence: form.informeId, parentId: root.informeId === form.informeId ? null : root.informeId };
        }
        const assets = materials.get(form.informeId) || [];
        if (tipo === classRules.TYPE) {
            const fixed = await evidence.rows(form, ctx);
            if (fixed.length !== assets.length || fixed.some((row, index) => ['evidenciaId', 'generacion', 'sha256', 'checksum'].some(field => row[field] !== assets[index][field]))) rules.fail(409, 'Las evidencias cambiaron durante la preparación del PDF.');
        }
        const current = doc.versionActualId && await db.cargaVersion.findByPk(doc.versionActualId, { transaction: ctx.transaction });
        const bytes = await pdf.render({ ...plain(form), fechaPdf: form.fechaPdf || day }, { periodo: doc.id_periodo, numero: current ? current.numero + 1 : 1, evidencias: assets });
        const hash = crypto.createHash('sha256').update(bytes).digest('hex');
        if (reservation) {
            if (form.pdfSha256 !== hash || reservation.documentoId !== doc.documentoId ||
                reservation.autorId !== String(user.userId)) rules.fail(409, 'El PDF no coincide con la reserva registrada.');
            return { reservation, bytes, hash };
        }
        const file = rules.validateFile({ nombre: tipo === classRules.TYPE ? 'informe-gestion-clase.pdf' : 'informe-gestion-docente.pdf', mime: 'application/pdf', tamano: bytes.length });
        const cargaId = crypto.randomUUID();
        reservation = await db.cargaReserva.create({ cargaId, documentoId: doc.documentoId, autorId: String(user.userId),
            versionBaseId: form.versionBaseId, solicitudId: form.solicitudId, objeto: storage.objectName(id, tipo, cargaId, file),
            ...file, motivo: body.motivo ? rules.message(body.motivo) : null,
            creadaEn: now, expiraEn: new Date(now.getTime() + 15 * 60000), versionConfirmadaId: null }, { transaction: ctx.transaction });
        await form.update({ cargaId, fechaPdf: day, pdfSha256: hash }, { transaction: ctx.transaction });
        return { reservation, bytes, hash };
    });
}

async function deliver(user, id, tipo, body, clock = () => new Date()) {
    const { report } = definition(tipo);
    const materials = new Map();
    const receipt = (snapshot, reservation) => {
        const version = snapshot.documentos.find(doc => doc.tipo === report.TYPE)?.versiones.find(version => version.cargaId === reservation.cargaId);
        if (!version) rules.fail(409, 'No se pudo acreditar la versión confirmada del informe.');
        return { ...snapshot, entregaFormulario: { informeSolicitadoId: body.informeId, cargaId: reservation.cargaId, versionId: version.versionId } };
    };
    for (let attempt = 0; attempt < 6; attempt++) {
        const prepared = await reservePdf(user, id, tipo, body, clock(), materials);
        if (prepared.needsEvidence) {
            materials.set(prepared.needsEvidence, await evidence.complete(user, id, prepared.needsEvidence, prepared.parentId));
            continue;
        }
        if (prepared.completed) return receipt(await documents.get(user, id), prepared.completed);
        await storage.storeGenerated(prepared.reservation, prepared.bytes, prepared.hash);
        try {
            return receipt(await documents.confirm(user, id, tipo, { cargaId: prepared.reservation.cargaId }, clock), prepared.reservation);
        } catch (error) {
            if (error.status !== 409 || (teacherRules.institutionalDay(clock()) === teacherRules.institutionalDay(prepared.reservation.creadaEn) &&
                clock() < new Date(prepared.reservation.expiraEn))) throw error;
        }
    }
    rules.fail(409, 'Los datos se conservaron. Reanuda la entrega para completar la confirmación.');
}

module.exports = { prepare, list, read, deliver };
