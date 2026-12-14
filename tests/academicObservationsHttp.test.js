'use strict';

jest.mock('../app/config/db', () => ({ Sequelize: require('sequelize'),
    secciones: { findByPk: jest.fn() }, users: { findByPk: jest.fn() },
    comentario: { findAll: jest.fn(), create: jest.fn() }, docente: { findAll: jest.fn() }
}));
jest.mock('../app/services/gcpBucketService', () => ({}));
jest.mock('../app/services/emailService', () => ({}));
const db = require('../app/config/db');
const tokens = require('../app/services/tokenService');
const users = [1, 2, 3].map(roleId => ({ userId: `SYNTH-U${roleId}`, roleId, pass: 'synthetic-password-version', passwordResetRequired: false }));
let server, url, originalSecret, rows;
beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN; process.env.SECRET_TOKEN = 'academic-observations-synthetic-only';
    // Real application composition, with DB and external adapters replaced before import.
    const app = require('../app/app');
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/api/comentarios`;
});
afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN; else process.env.SECRET_TOKEN = originalSecret;
});
beforeEach(() => {
    jest.clearAllMocks(); rows = [];
    db.users.findByPk.mockImplementation(async id => users.find(user => user.userId === id));
    db.secciones.findByPk.mockImplementation(async id => [142, 143, 144].includes(id)
        ? { id_detalle: id, docenteId: id === 144 ? 'OTHER' : 'SYNTH-U2' } : null);
    db.docente.findAll.mockResolvedValue([{ docenteId: 'SYNTH-U2', nombre: 'Docente sintético' }]);
    db.comentario.findAll.mockImplementation(async ({ where }) => rows.filter(row => Object.entries(where).every(([key, value]) => row[key] === value)));
    db.comentario.create.mockImplementation(async values => {
        const row = { ...values, comentarioId: rows.length + 1, eliminado: false, createdAt: '2099-01-01T12:00:00Z' };
        Object.defineProperty(row, 'toJSON', { value: () => ({ ...row }) }); rows.push(row); return row;
    });
});
async function request(roleId, reference = 142, body, modulo = 'CARGA_ASIGNADA') {
    const user = users.find(user => user.roleId === roleId);
    const response = await fetch(url + (body === undefined ? `/findBy?modulo=${modulo}&referenciaId=${reference}` : '/insert'), {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tokens.createToken(user)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify({ modulo, referenciaId: reference, ...body }) })
    });
    return { status: response.status, body: await response.json() };
}

test.each([1, 2])('ruta real montada: consulta válida sin comentarios es 200 vacío, perfil %s', async role => {
    expect(await request(role)).toEqual({ status: 200, body: [] });
    expect(db.comentario.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { modulo: 'CARGA_ASIGNADA', referenciaId: 142, eliminado: false } }));
});
test('creación no admite autor forjado y consulta preserva contenido, historia y asignación', async () => {
    const result = await request(2, 142, { userId: 'FORGED', mensaje: ' Observación académica. ' });
    expect(result.status).toBe(200); expect(result.body).toMatchObject({ userId: 'SYNTH-U2', mensaje: 'Observación académica.' });
    expect((await request(1)).body).toEqual([expect.objectContaining({ mensaje: 'Observación académica.', autor: 'Docente sintético' })]);
    expect((await request(2, 143)).body).toEqual([]);
    expect(db.comentario.create.mock.calls[0][0]).not.toHaveProperty('fileTypeId');
});
test.each([[undefined, 142, 401], [3, 142, 403], [2, 144, 403], [2, 999, 404], [1, '0', 400], [1, '142x', 400]])('deniega perfil %s, referencia %s → %s', async (role, ref, status) => {
    expect((await request(role, ref)).status).toBe(status);
    expect((await request(role, ref, { mensaje: 'No autorizado' })).status).toBe(status);
    expect(db.comentario.findAll).not.toHaveBeenCalled(); expect(db.comentario.create).not.toHaveBeenCalled();
});
test.each(['TERNA', 'DOCUMENTO_TERNA', 'OTRO'])('el router genérico rechaza módulo %s, conserva contratos especializados', async module => {
    expect((await request(1, 142, undefined, module)).status).toBe(400);
    expect((await request(1, 142, { mensaje: 'No mezclar' }, module)).status).toBe(400);
    expect(db.comentario.findAll).not.toHaveBeenCalled(); expect(db.comentario.create).not.toHaveBeenCalled();
});
test.each(['', '   ', 'a'.repeat(2001), 123])('rechaza contenido inválido', async mensaje => {
    expect((await request(2, 142, { mensaje })).status).toBe(400); expect(db.comentario.create).not.toHaveBeenCalled();
});
test('fallos reales no se normalizan como consulta vacía ni filtran detalles SQL', async () => {
    db.comentario.findAll.mockRejectedValueOnce(new Error('SQL-private-marker'));
    const result = await request(2); expect(result.status).toBe(500); expect(JSON.stringify(result.body)).not.toContain('SQL');
    db.comentario.create.mockRejectedValueOnce(new Error('SQL-private-marker'));
    expect((await request(2, 142, { mensaje: 'Intento' })).status).toBe(500);
});
