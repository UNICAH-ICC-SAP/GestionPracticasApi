'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    defensaSolicitud: { findAll: jest.fn() },
    ...Object.fromEntries(['terna', 'detalleTerna', 'alumno', 'docente', 'facultad', 'periodos', 'horario_disponibilidad', 'detalle_periodo'].map(key => [key, { findAll: jest.fn() }])),
    users: { findByPk: jest.fn() }
}));
const db = require('../app/config/db');
const express = require('express');
const tokens = require('../app/services/tokenService');
const users = [1, 2, 3].map(roleId => ({ userId: `U${roleId}`, roleId, pass: 'synthetic-password-version', passwordResetRequired: false }));
let server, url, originalSecret;
beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN; process.env.SECRET_TOKEN = 'gp-fun-003-synthetic-secret';
    const app = express(); app.use(express.json());
    app.use('/api/ternas', require('../app/routes/ternaRoutes'));
    app.use('/api/horario', require('../app/routes/horarioDisponibilidadRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN; else process.env.SECRET_TOKEN = originalSecret;
});
beforeEach(() => {
    jest.clearAllMocks();
    db.defensaSolicitud.findAll.mockResolvedValue([]);
    db.users.findByPk.mockImplementation(async id => users.find(user => user.userId === id));
    for (const model of ['terna', 'detalleTerna', 'alumno', 'docente', 'facultad', 'periodos', 'horario_disponibilidad', 'detalle_periodo']) db[model].findAll.mockResolvedValue([]);
});
async function request(path, roleId, body) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(roleId ? { Authorization: `Bearer ${tokens.createToken(users.find(user => user.roleId === roleId))}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
}
const filters = { desde: '2099-01-01', hasta: '2099-12-31' };

test.each([undefined, 2, 3])('router administrativo rechaza perfil %s aun con rol forjado en body', async roleId => {
    for (const operation of ['consultar', 'excel']) {
        expect((await request(`/ternas/pago/${operation}`, roleId, { filtros: filters, tarifas: {}, roleId: 1 })).status).toBe(roleId ? 403 : 401);
    }
    expect(db.terna.findAll).not.toHaveBeenCalled();
});

test('administrador consulta y exporta bajo autenticación existente con DTO explícito', async () => {
    expect((await request('/ternas/pago/consultar', 1, { filtros: filters, tarifas: {} })).body.indicadores).toMatchObject({ ternas: 0, participaciones: 0 });
    const result = await request('/ternas/pago/excel', 1, { filtros: filters, tarifas: {} });
    expect(result.status).toBe(200); expect(result.body.nombre).toBe('ternas-para-pago.xlsx'); expect(result.body.archivo).toEqual(expect.any(String));
});

test('ruta de disponibilidad efectiva permite titular/admin y deniega alumno/docente ajeno', async () => {
    expect((await request('/horario/effective?docenteId=U2&fecha=2099-12-07', 2)).status).toBe(200);
    expect((await request('/horario/effective?docenteId=U2&fecha=2099-12-07', 1)).status).toBe(200);
    expect((await request('/horario/effective?docenteId=otro&fecha=2099-12-07', 2)).status).toBe(403);
    expect((await request('/horario/effective?docenteId=U2&fecha=2099-12-07', 3)).status).toBe(403);
});

test('errores de entrada y SQL se traducen sin exponer detalles internos', async () => {
    expect((await request('/ternas/pago/consultar', 1, { filtros: {} })).status).toBe(400);
    db.terna.findAll.mockRejectedValueOnce(new Error('SQL synthetic-private-marker'));
    const result = await request('/ternas/pago/consultar', 1, { filtros: filters, tarifas: {} });
    expect(result.status).toBe(500); expect(JSON.stringify(result.body)).not.toContain('SQL');
});
