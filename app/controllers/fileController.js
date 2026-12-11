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
                transaction });
            if (!current) throw { status: 404, message: 'Archivo no encontrado.' };
            if (userId && String(userId) !== String(current.userId)) throw { status: 400, message: 'No puedes cambiar el propietario del archivo.' };
        }
        const owner = current ? current.userId : userId;
        await requireFileAccess(req, owner);
        await db.terna.findAll({ where: { alumnoId: owner }, transaction, lock: transaction.LOCK.UPDATE });
        if (current) current = await UploadedFile.findOne({ where: { archivoId: req.body.archivoId, fileTypeId },
            transaction, lock: transaction.LOCK.UPDATE });
        if (updating && !current) throw { status: 409, message: 'El documento cambió durante la reserva.' };
        await validateTernaContext(owner, req.body.ternaId);
        await workflow.uploadAccess(req.user, owner, fileTypeId, current, transaction);
        const student = await db.alumno.findByPk(owner, { transaction, lock: transaction.LOCK.UPDATE });
        if (!student) throw { status: 404, message: 'Alumno no encontrado.' };
        if (!updating) {
            const existing = await UploadedFile.findOne({ where: { userId: owner, fileTypeId },
                transaction, lock: transaction.LOCK.UPDATE });
            if (existing?.status === 'UPLOADED') {
                throw { status: 409, message: 'El documento ya existe. Utiliza la actualización del archivo.' };
            }
            if (existing) {
                current = existing;
                await workflow.uploadAccess(req.user, owner, fileTypeId, current, transaction);
            }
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
        const revision = current?.revision || {};
        const cargaPendiente = { ...values, usuario: req.user.userId, rol: Number(req.user.roleId),
            fecha: new Date().toISOString(), versionAnterior: current?.storedName || null };
        // La reserva no sustituye el archivo vigente: el cambio se confirma tras verificar GCP.
        const record = current
            ? await current.update({ revision: { ...revision, cargaPendiente } }, { transaction })
            : await UploadedFile.create({ ...values, revision: { cargaPendiente } }, { transaction });
        return { message: 'URL firmada generada correctamente', file: {
            archivoId: record.archivoId, originalName: signed.originalName, storedName: signed.storedName,
            userFolder: signed.userFolder, uploadUrl: signed.uploadUrl, fileUrl: signed.fileUrl, fileTypeId,
            cargaId: signed.storedName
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

        const version = req.body.version;
        const historical = version !== undefined && version !== archivo.storedName
            ? (archivo.revision?.versiones || []).find(item => item.storedName === version) : null;
        if (version !== undefined && version !== archivo.storedName && !historical) {
            return res.status(404).send({ message: 'Versión documental no encontrada.' });
        }
        const selected = historical || archivo;
        await verifyUploadedFile(selected);
        const downloadUrl = await generateDownloadSignedUrl(selected.storedName);

        return res.status(200).send({
            archivoId: archivo.archivoId,
            originalName: selected.originalName,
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
            const candidate = await UploadedFile.findByPk(req.body.id, { transaction });
            if (!candidate) throw { status: 404, message: 'Archivo no encontrado.' };
            await requireFileAccess(req, candidate.userId);
            await db.terna.findAll({ where: { alumnoId: candidate.userId }, transaction, lock: transaction.LOCK.UPDATE });
            const file = await UploadedFile.findByPk(req.body.id, { transaction, lock: transaction.LOCK.UPDATE });
            if (!file) throw { status: 404, message: 'Archivo no encontrado.' };
            await requireFileAccess(req, file.userId);
            requireDocumentTypeAccess(req.user, file.fileTypeId);
            if (req.body.userId !== undefined && String(req.body.userId) !== String(file.userId)) {
                throw { status: 403, message: 'El archivo no corresponde al alumno solicitado.' };
            }
            await validateTernaContext(file.userId, req.body.ternaId);
            const historyLength = file.revision?.historial?.length || 0;
            const changes = await workflow.storedTransition(req.user, file, req.body, transaction);
            await file.update(changes, { transaction });
            if (changes.revision?.historial?.length > historyLength) await workflow.notifyTransition(file, changes, transaction);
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
        const authors = [...new Set(archivos.flatMap(archivo => (archivo.revision?.historial || [])
            .map(item => String(item.usuario || '')).filter(id => id && id !== String(userId))))];
        const teachers = authors.length ? await db.docente.findAll({ where: { docenteId: authors },
            attributes: ['docenteId', 'nombre'], raw: true }) : [];
        const names = new Map(teachers.map(teacher => [String(teacher.docenteId), teacher.nombre]));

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
                revision: item.revision ? { ...item.revision, historial: (item.revision.historial || []).map(entry => ({ ...entry,
                    autorNombre: String(entry.usuario) === String(item.userId) ? item.userName || null : names.get(String(entry.usuario)) || null
                })) } : null,
                fileTypeId: item.fileTypeId
            });
        });

        const data = Object.values(groupedUsers);
        const contexts = await db.terna.findAll({ where: { alumnoId: userId }, attributes: ['ternaId'] });

        return res.status(200).send({
            totalFiles: archivos.length,
            data,
            ...(contexts.length === 1 ? { ternaId: Number(contexts[0].ternaId) } : {}),
            entregasPermitidas: await workflow.deliveryTypes(req.user, userId)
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
