'use strict';

jest.mock('../app/config/db', () => require('./helpers/cargaDocumentalFixture').createDatabase());
jest.mock('../app/services/cargaDocumentalStorageService', () => ({
    objectName: (id, tipo, cargaId) => `synthetic/${id}/${tipo}/${cargaId}.pdf`, verify: jest.fn(), signedDownload: jest.fn(),
    storeGenerated: jest.fn(async () => ({ generacion: '100', checksum: 'synthetic' })),
    verifyGenerated: jest.fn(async () => ({ generacion: '100', checksum: 'synthetic' })),
    evidenceObject: (id, form, key) => `synthetic/${id}/${form}/${key}.pdf`,
    readEvidence: jest.fn(async () => ({ bytes: Buffer.from('%PDF-1.7 synthetic evidence'), generacion: '10', checksum: 'synthetic', sha256: 'a'.repeat(64) })),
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

test('formulario B01 recorre router real: preparar, recuperar, confirmar y consultar versión', async () => {
    db.rows.cargaCatalogoPeriodo[0].revision = 2;
    const suffix = '/INFORME_GESTION_DOCENTE';
    const body = { informeId: '00000000-0000-4000-8000-000000000001', versionBaseId: null, solicitudId: null,
        valores: { totalAlumnos: 0, aprobados: 0, reprobados: 0, abandonos: 0, indicePromedioAsistencia: 0, cumplimientoItinerarioPastoral: 100 } };
    expect((await request('D100')).body.catalogo.revision).toBe(2);
    expect((await request('A100', suffix + '/formularios', body)).status).toBe(403);
    expect((await request('D100', suffix + '/formularios', body)).status).toBe(200);
    expect((await request('D100', suffix + '/formularios')).body[0].valores.totalAlumnos).toBe(0);
    expect((await request('A100', suffix + '/formularios')).status).toBe(403);
    const delivered = await request('D100', suffix + `/formularios/${body.informeId}/reserva`, {});
    expect(delivered.status).toBe(200);
    const versionId = delivered.body.documentos[5].versionActual.versionId;
    expect((await request('A100', suffix + `/versiones/${versionId}/formulario`)).body.valores).toEqual(body.valores);
    expect((await request('D200', suffix + `/versiones/${versionId}/formulario`)).status).toBe(403);
    expect((await request('D100', suffix + '/cargas', { archivo: { nombre: 'test.pdf', mime: 'application/pdf', tamano: 10 } })).status).toBe(400);
});

test('formulario inválido o identidad de ruta incompatible no inicia GCP', async () => {
    db.rows.cargaCatalogoPeriodo[0].revision = 2;
    expect((await request('D100', '/INFORME_GESTION_DOCENTE/formularios', { informeId: 'invalid', valores: {} })).status).toBe(400);
    expect((await request('D100', '/INFORME_GESTION_DOCENTE/formularios/00000000-0000-4000-8000-000000000001/reserva',
        { informeId: '00000000-0000-4000-8000-000000000002' })).status).toBe(400);
    expect(storage.storeGenerated).not.toHaveBeenCalled();
});

test('B02 autoriza evidencias solo del titular y permite consulta administrativa únicamente de versiones confirmadas', async () => {
    db.rows.cargaCatalogoPeriodo[0].revision = 2;
    const input = { informeId: '00000000-0000-4000-8000-000000000011', versionBaseId: null, solicitudId: null,
        valores: { nombreActividad: 'Actividad sintética', investigacion: true, vinculacion: true, extension: false, puntaje: 0,
            objetivoGeneral: 'Objetivo', presupuesto: 'Sin costo.', descripcionActividad: 'Descripción', resultadosObtenidos: 'Resultados', observacionesInforme: null },
        evidencias: [{ evidenciaId: '00000000-0000-4000-8000-000000000012', nombre: 'evidencia.pdf', mime: 'application/pdf', tamano: 26 }] };
    const path = `/GESTION_CLASE/formularios/${input.informeId}`;
    expect((await request('A100', '/GESTION_CLASE/formularios', input)).status).toBe(403);
    expect((await request('D100', '/GESTION_CLASE/formularios', input)).status).toBe(200);
    expect((await request('A100', '/GESTION_CLASE/formularios')).status).toBe(403);
    expect((await request('A100', path + `/evidencias/${input.evidencias[0].evidenciaId}/carga`, {})).status).toBe(403);
    expect((await request('D100', path + `/evidencias/${input.evidencias[0].evidenciaId}/carga`, {})).status).toBe(200);
    const result = await request('D100', path + '/reserva', {}); expect(result.status).toBe(200);
    const versionId = result.body.documentos[0].versionActual.versionId;
    expect((await request('A100', `/GESTION_CLASE/versiones/${versionId}/formulario`)).body.valores).toEqual(input.valores);
    expect((await request('A100', `/GESTION_CLASE/versiones/${versionId}/evidencias/${input.evidencias[0].evidenciaId}/url`, { descargar: true })).status).toBe(200);
    expect((await request('D200', `/GESTION_CLASE/versiones/${versionId}/formulario`)).status).toBe(403);
    expect((await request('D100', '/GESTION_CLASE/cargas', { archivo: { nombre: 'test.pdf', mime: 'application/pdf', tamano: 10 } })).status).toBe(400);
});
