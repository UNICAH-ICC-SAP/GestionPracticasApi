'use strict';

const crypto = require('crypto');
const db = require('../config/db');
const documents = require('./cargaDocumentalService');
const storage = require('./cargaDocumentalStorageService');
const rules = require('./cargaDocumentalRules');
const report = require('./informeGestionClaseRules');
const plain = row => row?.get ? row.get({ plain: true }) : row;
const rows = (form, ctx) => db.informeGestionClaseEvidencia.findAll({ where: { informeId: form.informeId }, order: [['orden', 'ASC']], transaction: ctx.transaction });
const dto = row => ({ evidenciaId: row.evidenciaId, orden: row.orden, nombre: row.nombre, mime: row.mime, tamano: row.tamano,
    verificada: Boolean(row.generacion && row.checksum && row.sha256), sha256: row.sha256 || null });

async function create(ctx, form, input) {
    const manifest = report.manifest(input);
    for (const item of manifest) {
        if (await db.informeGestionClaseEvidencia.findByPk(item.evidenciaId, { transaction: ctx.transaction })) rules.fail(409, 'El identificador de evidencia ya pertenece a otra preparación.');
        await db.informeGestionClaseEvidencia.create({ ...item, informeId: form.informeId,
            objeto: storage.evidenceObject(ctx.assignment.id_detalle, form.informeId, item.evidenciaId, item),
            generacion: null, checksum: null, sha256: null, creadaEn: form.creadaEn }, { transaction: ctx.transaction });
    }
}

async function matches(ctx, form, input) {
    const manifest = report.manifest(input), stored = await rows(form, ctx);
    if (stored.length !== manifest.length || stored.some((item, index) => ['evidenciaId', 'orden', 'nombre', 'mime', 'tamano'].some(field => item[field] !== manifest[index][field]))) {
        rules.fail(409, 'La preparación ya corresponde a otro conjunto de evidencias.');
    }
}

async function clone(ctx, previous, next) {
    const current = await rows(previous, ctx);
    await create(ctx, next, current.map(item => ({ ...plain(item), evidenciaId: crypto.randomUUID() })));
}

async function owner(ctx, informeId) {
    if (ctx.actorRole !== 'DOCENTE') rules.fail(403, 'Las preparaciones privadas corresponden al docente titular.');
    const doc = await documents.document(ctx, report.TYPE);
    const form = doc && await db.informeGestionClase.findOne({ where: { informeId, documentoId: doc.documentoId, autorId: String(ctx.user.userId) }, transaction: ctx.transaction });
    if (!form) rules.fail(404, 'La preparación no pertenece a la asignación autorizada.');
    return { doc, form };
}

async function complete(user, id, informeId, parentId) {
    const prepared = await documents.inAssignment(user, id, async ctx => {
        const { form } = await owner(ctx, informeId);
        const items = await rows(form, ctx);
        report.manifest(items.map(plain));
        let originals = [];
        if (parentId) { const parent = await owner(ctx, parentId); originals = await rows(parent.form, ctx); }
        return { items: items.map(plain), originals: originals.map(plain) };
    });
    const assets = [];
    for (const item of prepared.items) {
        const original = prepared.originals.find(row => row.orden === item.orden);
        // Renovación técnica: se conservan los originales y se crea una copia exclusiva verificada.
        const metadata = !item.generacion && original ? await storage.copyEvidence(original, item) : await storage.readEvidence(item);
        await documents.inAssignment(user, id, async ctx => {
            const { form } = await owner(ctx, informeId);
            const row = (await rows(form, ctx)).find(row => row.evidenciaId === item.evidenciaId);
            if (!row || row.objeto !== item.objeto) rules.fail(409, 'El manifiesto cambió durante la verificación.');
            if (row.generacion) {
                if (row.generacion !== metadata.generacion || row.checksum !== metadata.checksum || row.sha256 !== metadata.sha256) rules.fail(409, 'La evidencia ya tiene otra referencia verificada.');
            } else {
                if (form.cargaId) rules.fail(409, 'No se modifican evidencias después de reservar el PDF.');
                await row.update({ generacion: metadata.generacion, checksum: metadata.checksum, sha256: metadata.sha256 }, { transaction: ctx.transaction });
            }
        });
        assets.push({ ...item, ...metadata });
    }
    return assets;
}

async function upload(user, id, informeId, evidenciaId, now = new Date()) {
    rules.validId(informeId); rules.validId(evidenciaId);
    const item = await documents.inAssignment(user, id, async ctx => {
        const { doc, form } = await owner(ctx, informeId);
        const restriction = rules.uploadRestriction(report.TYPE, doc, ctx.teacher, ctx.period, now);
        if (restriction) rules.fail(409, restriction);
        if ((form.versionBaseId || null) !== (doc.versionActualId || null) || (form.solicitudId || null) !== (doc.solicitudActivaId || null)) rules.fail(409, 'La versión base cambió.');
        const evidence = (await rows(form, ctx)).find(row => row.evidenciaId === evidenciaId);
        if (!evidence) rules.fail(404, 'La evidencia no pertenece a esta preparación.');
        if (evidence.generacion || form.cargaId) rules.fail(409, 'La evidencia ya está fijada; reanuda la confirmación.');
        return { ...plain(evidence), expiraEn: new Date(now.getTime() + 15 * 60000) };
    });
    return { cargaId: evidenciaId, expiraEn: item.expiraEn, ...await storage.signedUpload(item) };
}

async function verifyConfirmed(ctx, form) {
    const items = await rows(form, ctx); report.manifest(items.map(plain));
    for (const item of items) {
        if (!item.generacion || !item.checksum || !item.sha256) rules.fail(409, 'Completa la verificación de todas las evidencias.');
        await storage.readEvidence(plain(item));
    }
}

async function download(user, id, versionId, evidenciaId, descargar) {
    rules.validId(versionId); rules.validId(evidenciaId);
    const evidence = await documents.inAssignment(user, id, async ctx => {
        const doc = await documents.document(ctx, report.TYPE);
        const version = doc && await db.cargaVersion.findOne({ where: { versionId, documentoId: doc.documentoId }, transaction: ctx.transaction });
        const form = version && await db.informeGestionClase.findOne({ where: { cargaId: version.cargaId, documentoId: doc.documentoId }, transaction: ctx.transaction });
        const item = form && (await rows(form, ctx)).find(row => row.evidenciaId === evidenciaId);
        if (!item?.generacion || !item.sha256) rules.fail(404, 'La evidencia confirmada no pertenece a esta versión.');
        return plain(item);
    });
    return { versionId: evidenciaId, nombre: evidence.nombre, downloadUrl: await storage.signedDownload(evidence, descargar) };
}

module.exports = { rows, dto, create, matches, clone, complete, upload, verifyConfirmed, download };
