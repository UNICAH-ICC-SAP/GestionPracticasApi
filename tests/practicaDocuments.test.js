'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'), alumno: { findByPk: jest.fn() },
    practica: { findByPk: jest.fn() },
    terna: { findAll: jest.fn(), findByPk: jest.fn() }, detalleTerna: { findOne: jest.fn() },
    file: { findOne: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));
jest.mock('../app/services/accessService', () => ({ canAccessStudent: jest.fn().mockResolvedValue(true) }));
jest.mock('../app/services/practicaMailService', () => ({ queue: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../app/services/gcpBucketService', () => ({
    generateSignedUrlByUser: jest.fn(), verifyUploadedFile: jest.fn(), generateDownloadSignedUrl: jest.fn()
}));

const db = require('../app/config/db');
const storage = require('../app/services/gcpBucketService');
const controller = require('../app/controllers/fileController');
const workflow = require('../app/services/documentWorkflowService');
const student = { userId: 'SYNTH-STUDENT', roleId: 3 };
const admin = { userId: 'SYNTH-ADMIN', roleId: 1 };
const coordinator = { userId: 'SYNTH-COORD', roleId: 2 };
const teacher = { userId: 'SYNTH-TECH', roleId: 2 };
const transaction = { LOCK: { UPDATE: 'UPDATE' } };
let file;

function record(values) {
    const row = { ...values };
    row.update = jest.fn(async changes => { Object.assign(row, changes); return row; });
    return row;
}

async function invoke(name, body, user = student) {
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
    await controller[name]({ user, body }, res);
    return { status: res.status.mock.calls.at(-1)[0], body: res.send.mock.calls.at(-1)[0] };
}

function signed(version = 'new.pdf') {
    return { storedName: `synthetic/${version}`, originalName: version, userFolder: 'synthetic', mimeType: 'application/pdf',
        sizeBytes: 20, bucketName: 'synthetic-bucket', fileUrl: `https://storage.invalid/${version}`, uploadUrl: 'https://storage.invalid/put' };
}

beforeEach(() => {
    jest.clearAllMocks();
    db.practica.findByPk.mockResolvedValue({ fecha_inicio: '2000-01-01', fecha_final: '2000-03-01', estado: 'INICIADA' });
    file = record({ archivoId: 101, userId: student.userId, fileTypeId: 7, storedName: 'synthetic/old.pdf',
        originalName: 'old.pdf', status: 'UPLOADED', fileStatus: 'CHANGE_REQUESTED',
        revision: { historial: [{ accion: 'aprobacion', usuario: admin.userId, version: 'synthetic/old.pdf' },
            { accion: 'cambios', usuario: admin.userId, version: 'synthetic/old.pdf', comentario: 'Corregir firma.' }] } });
    db.file.findOne.mockImplementation(async ({ where }) => where.archivoId ? file : { userFolder: 'synthetic' });
    db.file.findByPk.mockImplementation(async () => file);
    db.file.create.mockImplementation(async values => { file = record({ ...values, archivoId: 101 }); return file; });
    db.alumno.findByPk.mockResolvedValue({ alumnoId: student.userId, nombre: 'Alumno sintético' });
    db.terna.findAll.mockResolvedValue([{ ternaId: 10, alumnoId: student.userId, idEstadoTerna: 1 }]);
    db.terna.findByPk.mockResolvedValue({ ternaId: 10, alumnoId: student.userId });
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => where.docenteId === coordinator.userId ? where : null);
    db.sequelizeInstance.transaction.mockImplementation(callback => callback(transaction));
    storage.generateSignedUrlByUser.mockResolvedValue(signed());
    storage.verifyUploadedFile.mockResolvedValue(true);
    storage.generateDownloadSignedUrl.mockResolvedValue('https://storage.invalid/get');
});

async function reserve(user = student) {
    return invoke('updateCreateSignedUrlUser', { archivoId: 101, fileTypeId: 7, userId: student.userId,
        file: { fileName: 'new.pdf', mimeType: 'application/pdf', sizeBytes: 20 } }, user);
}

test('reserving a correction preserves the current GCP object, review status and history', async () => {
    const history = file.revision.historial;
    const result = await reserve();
    expect(result.status).toBe(200);
    expect(result.body.file.cargaId).toBe('synthetic/new.pdf');
    expect(file).toMatchObject({ storedName: 'synthetic/old.pdf', status: 'UPLOADED', fileStatus: 'CHANGE_REQUESTED' });
    expect(file.revision.historial).toEqual(history);
    expect(file.revision.cargaPendiente).toMatchObject({ storedName: 'synthetic/new.pdf', usuario: student.userId });
    expect(storage.verifyUploadedFile).not.toHaveBeenCalled();
});

test('a signing failure leaves every persisted field untouched', async () => {
    storage.generateSignedUrlByUser.mockRejectedValueOnce(new Error('synthetic failure'));
    expect((await reserve()).status).toBe(400);
    expect(file.update).not.toHaveBeenCalled();
    expect(file.storedName).toBe('synthetic/old.pdf');
});

test('failed GCP verification never activates or overwrites the current version', async () => {
    await reserve(); file.update.mockClear();
    storage.verifyUploadedFile.mockRejectedValueOnce({ status: 409, message: 'Transferencia incompleta.' });
    const result = await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf' });
    expect(result.status).toBe(409);
    expect(file.update).not.toHaveBeenCalled();
    expect(file.storedName).toBe('synthetic/old.pdf');
});

test('verified transfer activates exactly the reserved version and retains historical approval', async () => {
    await reserve(); file.update.mockClear();
    const result = await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf', fileStatus: 'DELIVERED' });
    expect(result.status).toBe(200);
    expect(storage.verifyUploadedFile).toHaveBeenCalledWith(expect.objectContaining({ storedName: 'synthetic/new.pdf' }));
    expect(file).toMatchObject({ status: 'UPLOADED', fileStatus: 'PENDING', storedName: 'synthetic/new.pdf' });
    expect(file.revision.cargaPendiente).toBeUndefined();
    expect(file.revision.versiones).toEqual([expect.objectContaining({ storedName: 'synthetic/old.pdf', originalName: 'old.pdf' })]);
    expect(file.revision.historial[0]).toMatchObject({ accion: 'aprobacion', version: 'synthetic/old.pdf' });
    expect(file.revision.entregaActual).toMatchObject({ usuario: student.userId, rol: 3, version: 'synthetic/new.pdf' });
    expect(file.update).toHaveBeenCalledTimes(1);
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf' })).status).toBe(409);
});

test('a later reservation makes an earlier transfer confirmation obsolete', async () => {
    await reserve();
    storage.generateSignedUrlByUser.mockResolvedValueOnce(signed('latest.pdf'));
    await reserve(); file.update.mockClear();
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf' })).status).toBe(409);
    expect(storage.verifyUploadedFile).not.toHaveBeenCalled();
    expect(file.update).not.toHaveBeenCalled();
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/latest.pdf' })).status).toBe(200);
    expect(file.storedName).toBe('synthetic/latest.pdf');
});

test.each([undefined, '', 'foreign-object'])('confirmation with unknown reservation %s performs no storage verification', async cargaId => {
    await reserve(); file.update.mockClear();
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId })).status).toBe(409);
    expect(file.update).not.toHaveBeenCalled();
    expect(storage.verifyUploadedFile).not.toHaveBeenCalled();
});

test('a different participant cannot confirm another author reservation', async () => {
    await reserve();
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf' }, coordinator)).status).toBe(409);
    expect(file.storedName).toBe('synthetic/old.pdf');
});

test('explicit upload failure releases only the pending candidate, preserving the live file', async () => {
    await reserve();
    expect((await invoke('updateFileStatus', { id: 101, status: 'FAILED', cargaId: 'synthetic/new.pdf' })).status).toBe(200);
    expect(file).toMatchObject({ status: 'UPLOADED', storedName: 'synthetic/old.pdf', fileStatus: 'CHANGE_REQUESTED' });
    expect(file.revision.cargaPendiente).toBeUndefined();
});

test.each([student, coordinator, admin])('approved administrative files cannot be replaced freely by $userId', async user => {
    file.fileStatus = 'DELIVERED';
    expect((await reserve(user)).status).toBe(409);
    expect(storage.generateSignedUrlByUser).not.toHaveBeenCalled();
});

test('administrative changes require a nonempty observation and the exact reviewed version', async () => {
    file.fileStatus = 'DELIVERED'; file.update.mockClear();
    expect((await invoke('updateFileStatus', { id: 101, fileStatus: 'CHANGE_REQUESTED', version: file.storedName }, admin)).status).toBe(400);
    expect((await invoke('updateFileStatus', { id: 101, fileStatus: 'CHANGE_REQUESTED', version: 'obsolete', comentario: 'Corregir firma.' }, admin)).status).toBe(409);
    expect(file.update).not.toHaveBeenCalled();
    expect((await invoke('updateFileStatus', { id: 101, fileStatus: 'CHANGE_REQUESTED', version: file.storedName, comentario: 'Corregir firma.' }, admin)).status).toBe(200);
    expect(file.revision.historial.at(-1)).toMatchObject({ accion: 'cambios', usuario: admin.userId, version: file.storedName });
    expect((await reserve(coordinator)).status).toBe(200);
});

test.each([student, coordinator])('administrative correction by $userId preserves its actual author', async user => {
    expect((await reserve(user)).status).toBe(200);
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf' }, user)).status).toBe(200);
    expect(file.revision.historial.at(-1)).toMatchObject({ accion: 'entrega', usuario: user.userId, rol: user.roleId });
});

test('delivery capabilities use actual roles and do not broaden teacher responsibilities', async () => {
    expect(await workflow.deliveryTypes(student, student.userId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(await workflow.deliveryTypes(coordinator, student.userId)).toEqual([7, 8]);
    expect(await workflow.deliveryTypes(teacher, student.userId)).toEqual([]);
    expect((await reserve(teacher)).status).toBe(403);
});

test('first monograph reservation starts technical review without creating approvals', async () => {
    file.fileTypeId = 6; file.status = 'PENDING'; file.fileStatus = 'PENDING'; file.revision = null;
    const terna = { ternaId: 10, alumnoId: student.userId, idEstadoTerna: 2, update: jest.fn() };
    db.terna.findAll.mockResolvedValue([terna]);
    const reserved = await invoke('updateCreateSignedUrlUser', { archivoId: 101, fileTypeId: 6,
        userId: student.userId, file: { fileName: 'monograph.pdf' } });
    expect(reserved.status).toBe(200);
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/new.pdf' })).status).toBe(200);
    expect(file.revision).toMatchObject({ etapa: 'tecnico', esperandoCambios: false,
        historial: [expect.objectContaining({ accion: 'entrega', etapa: 'tecnico', version: 'synthetic/new.pdf' })] });
    expect(file.revision.historial.some(row => row.accion === 'aprobacion')).toBe(false);
});

test('retrying the first failed transfer reuses its document ID rather than blocking or duplicating it', async () => {
    file.status = 'PENDING'; file.fileStatus = 'PENDING'; file.revision = {};
    db.file.findOne.mockImplementation(async ({ where }) => where.fileTypeId ? file : { userFolder: 'synthetic' });
    const body = { userId: student.userId, fileTypeId: 7, file: { fileName: 'retry.pdf' } };
    expect((await invoke('createSignedUrlUser', body)).status).toBe(200);
    storage.generateSignedUrlByUser.mockResolvedValueOnce(signed('retry.pdf'));
    const next = await invoke('createSignedUrlUser', body);
    expect(next.status).toBe(200); expect(next.body.file.archivoId).toBe(101);
    expect(db.file.create).not.toHaveBeenCalled();
    expect((await invoke('updateFileStatus', { id: 101, status: 'UPLOADED', cargaId: 'synthetic/retry.pdf' })).status).toBe(200);
    expect(file.storedName).toBe('synthetic/retry.pdf');
});

test('historical download resolves a stored version rather than trusting a supplied object path', async () => {
    file.revision.versiones = [{ ...signed('historical.pdf') }];
    expect((await invoke('getDownloadUrl', { archivoId: 101, version: 'synthetic/historical.pdf' })).status).toBe(200);
    expect(storage.generateDownloadSignedUrl).toHaveBeenCalledWith('synthetic/historical.pdf');
    storage.generateDownloadSignedUrl.mockClear();
    expect((await invoke('getDownloadUrl', { archivoId: 101, version: 'some-other-student/object.pdf' })).status).toBe(404);
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
});
