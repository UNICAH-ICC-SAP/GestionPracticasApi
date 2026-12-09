'use strict';

jest.mock('../app/config/db', () => require('./helpers/cargaDocumentalFixture').createDatabase());
jest.mock('../app/services/cargaDocumentalStorageService', () => ({
    objectName: () => 'synthetic/object.pdf', verify: jest.fn(), signedDownload: jest.fn(),
    signedUpload: jest.fn(async () => ({ uploadUrl: 'https://storage.example.invalid/upload', headers: {} }))
}));
const express = require('express');
const db = require('../app/config/db');
const tokens = require('../app/services/tokenService');
const storage = require('../app/services/cargaDocumentalStorageService');
let server, url, originalSecret;

beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN; process.env.SECRET_TOKEN = 'gp-fun-002-synthetic-only';
    const app = express(); app.use(express.json());
    app.use('/api/cargaDocumental', require('../app/routes/cargaDocumentalRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/api/cargaDocumental/asignaciones/101`;
});
afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN; else process.env.SECRET_TOKEN = originalSecret;
});
beforeEach(() => { jest.clearAllMocks(); db.reset(); });

async function request(userId, suffix = '', body, method = body === undefined ? 'GET' : 'POST') {
    const user = db.rows.users.find(user => user.userId === userId);
    const response = await fetch(url + suffix, { method,
        headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tokens.createToken(user)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, body: await response.json() };
}

test('router montado y autenticación existente: 401 sin sesión y cinco documentos para titular/admin', async () => {
    expect((await request()).status).toBe(401);
    for (const userId of ['D100', 'A100']) {
        const result = await request(userId);
        expect(result.status).toBe(200); expect(result.body.documentos).toHaveLength(5);
        expect(result.body.asignacion.asignacionId).toBe(101);
    }
});

test.each(['D200', 'S100'])('la URL directa no permite acceso de %s', async userId => {
    expect((await request(userId)).status).toBe(403);
    expect((await request(userId, '/GESTION_CLASE/observaciones', { mensaje: 'No permitido.' })).status).toBe(403);
});

test('autor real procede de la sesión, no del body', async () => {
    const result = await request('D100', '/GESTION_CLASE/observaciones', { mensaje: 'Consulta.', autorId: 'A100', roleId: 1, tipo: 'APROBACION' });
    expect(result.status).toBe(200);
    expect(result.body.documentos[0].observaciones[0]).toMatchObject({ autorId: 'D100', autorRol: 'DOCENTE', tipo: 'OBSERVACION' });
});

test('administrador no carga y docente no revisa; no se firma una URL', async () => {
    expect((await request('A100', '/GESTION_CLASE/cargas', { archivo: { nombre: 'test.pdf', mime: 'application/pdf', tamano: 10 } })).status).toBe(403);
    expect((await request('D100', '/GESTION_CLASE/revisiones', { accion: 'APROBAR' })).status).toBe(403);
    expect(storage.signedUpload).not.toHaveBeenCalled();
});

test('DTO inválido, tipo desconocido y versiones ajenas se rechazan sin exponer SQL', async () => {
    expect((await request('D100', '/DESCONOCIDO/observaciones', { mensaje: 'Consulta.' })).status).toBe(400);
    expect((await request('D100', '/GESTION_CLASE/cargas', {})).status).toBe(400);
    expect((await request('D100', '/GESTION_CLASE/versiones/00000000-0000-4000-8000-000000000001/url', { descargar: true })).status).toBe(404);
    db.secciones.findByPk.mockRejectedValueOnce(new Error('SQL password synthetic'));
    const result = await request('A100');
    expect(result.status).toBe(500); expect(JSON.stringify(result.body)).not.toContain('SQL');
});

test.each(['PUT', 'PATCH', 'DELETE'])('no expone edición ni eliminación histórica mediante %s', async method => {
    const response = await fetch(url + '/GESTION_CLASE/observaciones', { method,
        headers: { Authorization: `Bearer ${tokens.createToken(db.rows.users[0])}` } });
    expect(response.status).toBe(404);
});
