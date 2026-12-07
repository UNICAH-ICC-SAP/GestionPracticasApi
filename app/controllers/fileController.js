// app/controllers/file.controller.js
'use strict';

const db = require('../config/db');
const UploadedFile = db.file;

const { generateSignedUrlByUser, generateDownloadSignedUrl, generateTemplateDownloadUrl, verifyUploadedFile } = require('../services/gcpBucketService');
const { canAccessStudent } = require('../services/accessService');
const workflow = require('../services/documentWorkflowService');
const { ACADEMIC_DOCUMENT_TYPES, isRestrictedDocument, requireDocumentTypeAccess, validateTernaContext } = require('../services/ternaDocumentService');

async function requireFileAccess(req, userId) {
    if (!userId || !await canAccessStudent(req.user, userId)) {
        throw { status: 403, message: 'No tienes permiso para acceder a estos documentos.' };
    }
}

async function reserveUpload(req, updating) {
    return db.sequelizeInstance.transaction(async transaction => {
        const { userId, userName, file, customFileName } = req.body;
        const fileTypeId = Number(req.body.fileTypeId);
        let current;
        if (updating) {
            current = await UploadedFile.findOne({ where: { archivoId: req.body.archivoId, fileTypeId },
                transaction, lock: transaction.LOCK.UPDATE });
            if (!current) throw { status: 404, message: 'Archivo no encontrado.' };
            if (userId && String(userId) !== String(current.userId)) throw { status: 400, message: 'No puedes cambiar el propietario del archivo.' };
        }
        const owner = current ? current.userId : userId;
        await requireFileAccess(req, owner);
        await workflow.uploadAccess(req.user, owner, fileTypeId, current, transaction);
        const student = await db.alumno.findByPk(owner, { transaction, lock: transaction.LOCK.UPDATE });
        if (!student) throw { status: 404, message: 'Alumno no encontrado.' };
        if (!updating && await UploadedFile.findOne({ where: { userId: owner, fileTypeId }, transaction })) {
            throw { status: 409, message: 'El documento ya existe. Utiliza la actualización del archivo.' };
        }
        if (!file) throw { status: 400, message: 'El archivo es requerido.' };
        const previous = await UploadedFile.findOne({ where: { userId: owner }, attributes: ['userFolder'],
            order: [['archivoId', 'ASC']], transaction });
        const signed = await generateSignedUrlByUser({ userId: owner, userName: student.nombre || userName,
            userFolder: previous ? previous.userFolder : undefined,
            file: { ...file, fileName: customFileName || file.fileName } });
        const values = {
            userId: owner, userName: student.nombre || userName,
            userFolder: signed.userFolder, originalName: signed.originalName, storedName: signed.storedName,
            mimeType: signed.mimeType, sizeBytes: signed.sizeBytes, provider: 'GCP', bucketName: signed.bucketName,
            fileUrl: signed.fileUrl, status: 'PENDING', fileStatus: 'PENDING', fileTypeId
        };
        const record = current ? await current.update(values, { transaction }) : await UploadedFile.create(values, { transaction });
        return { message: 'URL firmada generada correctamente', file: {
            archivoId: record.archivoId, originalName: signed.originalName, storedName: signed.storedName,
            userFolder: signed.userFolder, uploadUrl: signed.uploadUrl, fileUrl: signed.fileUrl, fileTypeId
        } };
    });
}

async function signedUpload(req, res, updating) {
    try { return res.status(200).send(await reserveUpload(req, updating)); }
    catch (error) { return res.status(error.status || 400).send({ message: error.message || 'No se pudo preparar la carga.' }); }
}

function createSignedUrlUser(req, res) { return signedUpload(req, res, false); }
function updateCreateSignedUrlUser(req, res) { return signedUpload(req, res, true); }

async function getDownloadUrl(req, res) {
    try {
        const { archivoId } = req.body;

        if (!archivoId) {
            return res.status(400).send({
                message: 'archivoId es requerido'
            });
        }

        const archivo = await UploadedFile.findByPk(archivoId);

        if (!archivo) {
            return res.status(404).send({
                message: 'Archivo no encontrado'
            });
        }

        await requireFileAccess(req, archivo.userId);
        requireDocumentTypeAccess(req.user, archivo.fileTypeId);
        if (req.body.userId !== undefined && String(req.body.userId) !== String(archivo.userId)) {
            return res.status(403).send({ message: 'El archivo no corresponde al alumno solicitado.' });
        }
        await validateTernaContext(archivo.userId, req.body.ternaId);

        if (archivo.status !== 'UPLOADED') {
            return res.status(400).send({
                message: 'El archivo aún no ha sido subido'
            });
        }

        await verifyUploadedFile(archivo);
        const downloadUrl = await generateDownloadSignedUrl(archivo.storedName);

        return res.status(200).send({
            archivoId: archivo.archivoId,
            originalName: archivo.originalName,
            downloadUrl
        });

    } catch (error) {
        console.error(error);

        return res.status(error.status || 500).send({
            message: error.status ? error.message : 'Error generando URL de descarga'
        });
    }
}

async function updateFileStatus(req, res) {
    try {
        await db.sequelizeInstance.transaction(async transaction => {
            const file = await UploadedFile.findByPk(req.body.id, { transaction, lock: transaction.LOCK.UPDATE });
            if (!file) throw { status: 404, message: 'Archivo no encontrado.' };
            await requireFileAccess(req, file.userId);
            requireDocumentTypeAccess(req.user, file.fileTypeId);
            if (req.body.userId !== undefined && String(req.body.userId) !== String(file.userId)) {
                throw { status: 403, message: 'El archivo no corresponde al alumno solicitado.' };
            }
            await validateTernaContext(file.userId, req.body.ternaId);
            const changes = await workflow.transition(req.user, file, req.body, transaction);
            if (changes.status === 'UPLOADED') await verifyUploadedFile(file);
            await file.update(changes, { transaction });
        });
        return res.status(200).send({ message: 'Archivo actualizado.' });
    } catch (error) {
        return res.status(error.status || 500).send({ message: error.status ? error.message : 'Error actualizando archivo.' });
    }
}

async function findAllByUser(req, res) {
    try {
        const { userId, status } = req.body;
        await requireFileAccess(req, userId);
        await validateTernaContext(userId, req.body.ternaId);

        if (!userId) {
            return res.status(400).send({
                message: 'userId es requerido'
            });
        }

        const where = { userId };
        if (Number(req.user.roleId) === 2) {
            where.fileTypeId = { [db.Sequelize.Op.notIn]: ACADEMIC_DOCUMENT_TYPES };
        }

        if (status) {
            where.status = status;
        }

        const records = await UploadedFile.findAll({
            where,
            order: [['archivoId', 'ASC']],
            // order: [['archivoId', 'DESC']]
        });

        const archivos = records.filter(archivo => !isRestrictedDocument(req.user, archivo.fileTypeId));

        const groupedUsers = {};

        archivos.forEach((archivo) => {
            const item = archivo.toJSON();

            const key = item.userId;

            if (!groupedUsers[key]) {
                groupedUsers[key] = {
                    userId: item.userId,
                    userName: item.userName,
                    userFolder: item.userFolder,
                    files: []
                };
            }

            groupedUsers[key].files.push({
                archivoId: item.archivoId,
                originalName: item.originalName,
                storedName: item.storedName,
                mimeType: item.mimeType,
                sizeBytes: item.sizeBytes,
                provider: item.provider,
                bucketName: item.bucketName,
                fileUrl: item.fileUrl,
                status: item.status,
                fileStatus: workflow.reviewStatus(item),
                revision: item.revision,
                fileTypeId: item.fileTypeId
            });
        });

        const data = Object.values(groupedUsers);

        return res.status(200).send({
            totalFiles: archivos.length,
            data
        });

    } catch (error) {
        console.error(error);

        return res.status(error.status || 500).send({
            message: error.status ? error.message : 'Error obteniendo archivos'
        });
    }
}

module.exports = {
    getTemplateUrl: async (req, res) => {
        if (![1, 2].includes(Number(req.user.roleId))) return res.status(403).send({ message: 'Solo los docentes pueden descargar estas plantillas.' });
        try { return res.status(200).send(await generateTemplateDownloadUrl(Number(req.body.fileTypeId))); }
        catch (error) { return res.status(error.status || 500).send({ message: error.status ? error.message : 'No se pudo obtener la plantilla.' }); }
    },
    createSignedUrlUser,
    updateFileStatus,
    findAllByUser,
    getDownloadUrl,
    updateCreateSignedUrlUser
};
