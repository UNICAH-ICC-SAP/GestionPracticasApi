'use strict';
jest.mock('../app/services/practicaMailService', () => ({ queue: jest.fn() }));

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    users: { findByPk: jest.fn() }, docente: { findAll: jest.fn() },
    terna: { findByPk: jest.fn(), findAll: jest.fn() },
    detalleTerna: { findOne: jest.fn() },
    comentario: { findAll: jest.fn(), create: jest.fn() },
    file: { findAll: jest.fn(), findByPk: jest.fn(), findOne: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() },
}));
jest.mock('../app/services/tokenService', () => ({
    decodeToken: async token => ({ sub: token, version: 'synthetic' }),
    passwordVersion: () => 'synthetic',
}));
jest.mock('../app/services/gcpBucketService', () => ({
    generateDownloadSignedUrl: jest.fn(), verifyUploadedFile: jest.fn(), generateSignedUrlByUser: jest.fn(),
}));

const express = require('express');
const db = require('../app/config/db');
const storage = require('../app/services/gcpBucketService');
let server;
let baseUrl;
let files;
const users = { A1: { userId: 'A1', roleId: 1 }, T1: { userId: 'T1', roleId: 2 },
    S1: { userId: 'S1', roleId: 3 }, R4: { userId: 'R4', roleId: 4 } };
const record = values => ({ ...values, toJSON: () => ({ ...values }) });

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/ternas', require('../app/routes/ternaRoutes'));
    app.use('/api/files', require('../app/routes/fileRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => new Promise(resolve => server.close(resolve)));
beforeEach(() => {
    jest.resetAllMocks();
    db.users.findByPk.mockImplementation(async id => users[id]);
    db.terna.findByPk.mockImplementation(async id => Number(id) === 10 ? { ternaId: 10, alumnoId: 'S1' } : null);
    db.terna.findAll.mockResolvedValue([{ ternaId: 10 }]);
    db.detalleTerna.findOne.mockResolvedValue({ docenteId: 'T1', rol: 'coordina' });
    db.docente.findAll.mockResolvedValue([{ docenteId: 'T1', nombre: 'Docente sintético' }]);
    db.comentario.findAll.mockResolvedValue([]);
    db.comentario.create.mockImplementation(async values => record({ ...values, comentarioId: 91, createdAt: '2026-01-01T00:00:00.000Z' }));
    files = Array.from({ length: 8 }, (_, i) => record({
        archivoId: i + 1, userId: 'S1', userName: 'Alumno sintético', fileTypeId: i + 1,
        status: 'UPLOADED', fileStatus: 'DELIVERED', originalName: `documento-${i + 1}.pdf`,
        storedName: `synthetic/documento-${i + 1}.pdf`, revision: i === 5 ? { etapa: 'defensa', historial: [] } : null,
    }));
    db.file.findAll.mockResolvedValue(files);
    db.file.findByPk.mockImplementation(async id => files.find(file => file.archivoId === Number(id)) || null);
    db.file.findOne.mockImplementation(async ({ where }) => files.find(file => file.archivoId === Number(where.archivoId)) || null);
    storage.generateDownloadSignedUrl.mockResolvedValue('https://storage.googleapis.com/synthetic/document.pdf');
    db.sequelizeInstance.transaction.mockImplementation(callback => callback({ LOCK: { UPDATE: 'UPDATE' } }));
});

async function request(method, path, body, userId = 'A1') {
    const result = await fetch(baseUrl + path, {
        method, headers: { 'Content-Type': 'application/json', ...(userId ? { Authorization: `Bearer ${userId}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: result.status, body: await result.json() };
}

test('administrator reads all historical observations, preserving author and association', async () => {
    const historical = { comentarioId: 1, modulo: 'TERNA', referenciaId: 10, userId: 'T1',
        mensaje: 'Observación histórica', createdAt: '2000-01-01T00:00:00.000Z' };
    db.comentario.findAll.mockResolvedValue([record(historical)]);
    const response = await request('GET', '/ternas/10/observaciones');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ ...historical, autor: 'Docente sintético' }]);
    expect(db.comentario.findAll).toHaveBeenCalledWith(expect.objectContaining({
        where: { modulo: 'TERNA', referenciaId: 10, eliminado: false },
    }));
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test('observation creation uses authenticated authorship and one insert', async () => {
    const response = await request('POST', '/ternas/10/observaciones', { mensaje: ' Revisión académica ', userId: 'T1' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ userId: 'A1', referenciaId: 10, mensaje: 'Revisión académica' });
    expect(db.comentario.create).toHaveBeenCalledTimes(1);
    expect(db.comentario.create).toHaveBeenCalledWith({ modulo: 'TERNA', referenciaId: 10, userId: 'A1', mensaje: 'Revisión académica' });
});

test.each(['T1', 'S1', 'R4'])('non-admin %s cannot access observations directly', async user => {
    expect((await request('GET', '/ternas/10/observaciones', undefined, user)).status).toBe(403);
    expect((await request('POST', '/ternas/10/observaciones', { mensaje: 'Intento' }, user)).status).toBe(403);
    expect(db.comentario.findAll).not.toHaveBeenCalled();
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test('anonymous requests are rejected using the existing authentication middleware', async () => {
    expect((await request('GET', '/ternas/10/observaciones', undefined, null)).status).toBe(401);
});

test.each(['', ' ', 'x'.repeat(2001), null, {}])('invalid observation is rejected without writes', async mensaje => {
    expect((await request('POST', '/ternas/10/observaciones', { mensaje })).status).toBe(400);
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test('unknown or invalid terna and storage failures have controlled responses', async () => {
    expect((await request('GET', '/ternas/not-an-id/observaciones')).status).toBe(400);
    expect((await request('POST', '/ternas/999/observaciones', { mensaje: 'Observación' })).status).toBe(404);
    db.comentario.findAll.mockRejectedValue(new Error('synthetic database failure'));
    const response = await request('GET', '/ternas/10/observaciones');
    expect(response.status).toBe(500);
    expect(response.body.message).not.toContain('database');
});

test('administrator lists eight sources with a verified student/terna association', async () => {
    const response = await request('POST', '/files/list', { userId: 'S1', ternaId: 10 });
    expect(response.status).toBe(200);
    expect(response.body.totalFiles).toBe(8);
    expect(response.body.data[0].files.map(file => file.fileTypeId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

test.each([1, 2, 3, 4, 5])('teacher cannot obtain URL or review restricted type %i', async archivoId => {
    expect((await request('POST', '/files/download-url', { archivoId }, 'T1')).status).toBe(403);
    expect((await request('PATCH', '/files/updateFileStatus', { id: archivoId, fileStatus: 'DELIVERED' }, 'T1')).status).toBe(403);
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
    expect(storage.verifyUploadedFile).not.toHaveBeenCalled();
});

test.each(['coordina', 'estilo', 'tecnico'])('%s only receives the three academic documents', async rol => {
    db.detalleTerna.findOne.mockResolvedValue({ rol, docenteId: 'T1' });
    const response = await request('POST', '/files/list', { userId: 'S1' }, 'T1');
    expect(response.body.totalFiles).toBe(3);
    expect(response.body.data[0].files.map(file => file.fileTypeId)).toEqual([6, 7, 8]);
    expect(db.file.findAll).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'S1', fileTypeId: { [db.Sequelize.Op.notIn]: [1, 2, 3, 4, 5] } },
    }));
});

test.each([1, 2, 3, 4, 5])('teacher cannot obtain an upload URL for restricted type %i', async archivoId => {
    for (const path of ['/files/signed-urls', '/files/update-signed-urls']) {
        expect((await request('POST', path, { userId: 'S1', archivoId, fileTypeId: archivoId }, 'T1')).status).toBe(403);
    }
    expect(storage.generateSignedUrlByUser).not.toHaveBeenCalled();
});

test.each([1, 2, 3, 4, 5, 6, 7, 8])('administrator can preview actual type %i through GCP', async archivoId => {
    const response = await request('POST', '/files/download-url', { archivoId, userId: 'S1', ternaId: 10 });
    expect(response.status).toBe(200);
    expect(response.body.archivoId).toBe(archivoId);
    expect(storage.generateDownloadSignedUrl).toHaveBeenCalledWith(`synthetic/documento-${archivoId}.pdf`);
});

test.each([6, 7, 8])('teacher retains download of academic type %i', async archivoId => {
    expect((await request('POST', '/files/download-url', { archivoId }, 'T1')).status).toBe(200);
    expect(storage.generateDownloadSignedUrl).toHaveBeenCalledTimes(1);
});

test('student retains ownership access while a foreign file/terna is rejected', async () => {
    expect((await request('POST', '/files/download-url', { archivoId: 1 }, 'S1')).status).toBe(200);
    storage.generateDownloadSignedUrl.mockClear();
    expect((await request('POST', '/files/download-url', { archivoId: 1, userId: 'S2', ternaId: 10 })).status).toBe(403);
    expect((await request('POST', '/files/list', { userId: 'S2', ternaId: 10 })).status).toBe(403);
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
});

test('missing individual document and unuploaded file do not prevent other downloads', async () => {
    files = files.filter(file => file.fileTypeId !== 3);
    files[0].status = 'PENDING';
    expect((await request('POST', '/files/download-url', { archivoId: 3 })).status).toBe(404);
    expect((await request('POST', '/files/download-url', { archivoId: 1 })).status).toBe(400);
    expect((await request('POST', '/files/download-url', { archivoId: 7, userId: 'S1', ternaId: 10 })).status).toBe(200);
});

test('a signing failure is isolated to that request', async () => {
    storage.generateDownloadSignedUrl.mockRejectedValueOnce(new Error('synthetic signing failure'));
    expect((await request('POST', '/files/download-url', { archivoId: 7 })).status).toBe(500);
    expect((await request('POST', '/files/download-url', { archivoId: 8 })).status).toBe(200);
});

test('ambiguous processes for the same student fail closed without emitting a URL', async () => {
    db.terna.findAll.mockResolvedValue([{ ternaId: 10 }, { ternaId: 20 }]);
    expect((await request('POST', '/files/list', { userId: 'S1', ternaId: 10 })).status).toBe(409);
    expect((await request('POST', '/files/download-url', { archivoId: 7, userId: 'S1', ternaId: 10 })).status).toBe(409);
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
});

describe.each([1, 2, 3, 4, 5, 7, 8])('administrator reviews transferred document %i', archivoId => {
    test.each(['DELIVERED', 'CHANGE_REQUESTED'])('%s preserves the existing delivery workflow', async fileStatus => {
        const file = files.find(row => row.archivoId === archivoId);
        file.fileStatus = 'PENDING';
        file.update = jest.fn();
        const response = await request('PATCH', '/files/updateFileStatus', { id: archivoId, userId: 'S1', ternaId: 10,
            fileStatus, version: file.storedName, comentario: 'Corregir el contenido.' });
        expect(response.status).toBe(200);
        expect(response.body.message).toBe('Archivo actualizado.');
        expect(file.update).toHaveBeenCalledWith(expect.objectContaining({ fileStatus, revision: {
            historial: [expect.objectContaining({ usuario: 'A1', rol: 1, version: file.storedName,
                comentario: 'Corregir el contenido.', accion: fileStatus === 'DELIVERED' ? 'aprobacion' : 'cambios' })]
        } }), expect.objectContaining({ transaction: expect.anything() }));
    });
});

test('review rejects an incorrect terna association before updating a file', async () => {
    const file = files[0]; file.fileStatus = 'PENDING'; file.update = jest.fn();
    const response = await request('PATCH', '/files/updateFileStatus', { id: 1, userId: 'S2', ternaId: 10, fileStatus: 'DELIVERED' });
    expect(response.status).toBe(403);
    expect(file.update).not.toHaveBeenCalled();
});
