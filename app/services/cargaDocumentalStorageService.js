'use strict';

const path = require('path');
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

module.exports = { objectName, signedUpload, verify, signedDownload, validSignature };
