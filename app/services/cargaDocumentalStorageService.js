'use strict';

const path = require('path');
const crypto = require('crypto');
const { validateFile, fail } = require('./cargaDocumentalRules');
let storage;

function bucket() {
    if (!storage) {
        const { Storage } = require('@google-cloud/storage');
        storage = new Storage({ projectId: process.env.GCP_PROJECT_ID, credentials: {
            client_email: process.env.GCP_CLIENT_EMAIL,
            private_key: process.env.GCP_PRIVATE_KEY?.replace(/\\n/g, '\n')
        } });
    }
    return storage.bucket(process.env.GCP_BUCKET_NAME);
}

function objectName(asignacionId, tipo, cargaId, file) {
    validateFile(file);
    return `Gestion_Practicas/Carga_Docente/${asignacionId}/${tipo}/${cargaId}${path.extname(file.nombre).toLowerCase()}`;
}

async function signedUpload(reservation) {
    const headers = { 'Content-Type': reservation.mime, 'x-goog-if-generation-match': '0' };
    const [uploadUrl] = await bucket().file(reservation.objeto).getSignedUrl({
        version: 'v4', action: 'write', expires: new Date(reservation.expiraEn).getTime(),
        contentType: reservation.mime, extensionHeaders: { 'x-goog-if-generation-match': '0' }
    });
    return { uploadUrl, headers };
}

function validSignature(bytes, mime) {
    if (mime === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
    if (mime === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    return mime === 'image/webp' && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
}

async function verify(reservation) {
    try {
        const [metadata] = await bucket().file(reservation.objeto).getMetadata();
        if (Number(metadata.size) !== reservation.tamano || metadata.contentType !== reservation.mime ||
            !/^\d+$/.test(String(metadata.generation)) || !(metadata.md5Hash || metadata.crc32c)) {
            fail(400, 'El archivo almacenado no coincide con la carga autorizada.');
        }
        const [bytes] = await bucket().file(reservation.objeto, { generation: metadata.generation })
            .download({ start: 0, end: 15, validation: false });
        if (!validSignature(bytes, reservation.mime)) fail(400, 'El contenido no corresponde al formato declarado.');
        return { generacion: String(metadata.generation), checksum: metadata.md5Hash || metadata.crc32c };
    } catch (error) {
        if (error.code === 404) fail(400, 'El archivo todavía no está disponible en el almacenamiento.');
        throw error;
    }
}

async function signedDownload(version, descargar) {
    const [downloadUrl] = await bucket().file(version.objeto, { generation: version.generacion }).getSignedUrl({
        version: 'v4', action: 'read', expires: Date.now() + 15 * 60000,
        responseDisposition: `${descargar ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(version.nombre)}`
    });
    return downloadUrl;
}

async function verifyGenerated(reservation, expectedHash) {
    const metadata = await verify(reservation);
    const [bytes] = await bucket().file(reservation.objeto, { generation: metadata.generacion }).download();
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== expectedHash) {
        fail(409, 'El PDF almacenado no corresponde a la preparación registrada.');
    }
    return metadata;
}

async function storeGenerated(reservation, bytes, expectedHash) {
    if (!Buffer.isBuffer(bytes) || bytes.length !== reservation.tamano ||
        crypto.createHash('sha256').update(bytes).digest('hex') !== expectedHash || !validSignature(bytes, 'application/pdf')) {
        fail(409, 'No se pudo reproducir el PDF de la preparación registrada.');
    }
    try {
        await bucket().file(reservation.objeto).save(bytes, { resumable: false, validation: 'crc32c',
            contentType: 'application/pdf', preconditionOpts: { ifGenerationMatch: 0 } });
    } catch (error) {
        // Un PUT previo pudo completarse aunque se perdiera su respuesta. No sobrescribir.
        if (Number(error.code) !== 412) throw error;
    }
    return verifyGenerated(reservation, expectedHash);
}

function evidenceObject(asignacionId, informeId, evidenciaId, file) {
    validateFile(file);
    return `Gestion_Practicas/Carga_Docente/${asignacionId}/GESTION_CLASE/evidencias/${informeId}/${evidenciaId}${path.extname(file.nombre).toLowerCase()}`;
}

async function readEvidence(evidence) {
    const metadata = await verify(evidence);
    if (evidence.generacion && evidence.generacion !== metadata.generacion) fail(409, 'Cambió la generación de una evidencia verificada.');
    if (evidence.checksum && evidence.checksum !== metadata.checksum) fail(409, 'Cambió el checksum de la evidencia.');
    const [bytes] = await bucket().file(evidence.objeto, { generation: metadata.generacion }).download();
    if (bytes.length !== evidence.tamano || !validSignature(bytes, evidence.mime)) fail(400, 'La evidencia no corresponde al tamaño o formato autorizado.');
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (evidence.sha256 && evidence.sha256 !== sha256) fail(409, 'El hash de la evidencia no coincide.');
    return { ...metadata, sha256, bytes };
}

async function copyEvidence(source, target) {
    const content = await readEvidence(source);
    try {
        await bucket().file(target.objeto).save(content.bytes, { resumable: false, validation: 'crc32c',
            contentType: target.mime, preconditionOpts: { ifGenerationMatch: 0 } });
    } catch (error) { if (Number(error.code) !== 412) throw error; }
    const copied = await readEvidence({ ...target, sha256: content.sha256 });
    return copied;
}

module.exports = { objectName, signedUpload, verify, signedDownload, validSignature, storeGenerated, verifyGenerated, evidenceObject, readEvidence, copyEvidence };
