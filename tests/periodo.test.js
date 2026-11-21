'use strict';

jest.mock('../app/config/db', () => ({
    periodos: { findByPk: jest.fn(), findAll: jest.fn() },
    users: { findByPk: jest.fn() }
}));

const express = require('express');
const db = require('../app/config/db');
const tokens = require('../app/services/tokenService');
const admin = { userId: '1', roleId: 1, pass: 'periodo-test-hash' };
const teacher = { userId: '9599', roleId: 2, pass: 'periodo-test-hash' };
const student = { userId: '0801199125021', roleId: 3, pass: 'periodo-test-hash' };
const fechas = { fecha_inicio: '2026-09-16', fecha_final: '2026-12-19' };
let periodo;
let server;
let baseUrl;
let originalSecret;

beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN;
    process.env.SECRET_TOKEN = 'periodo-tests-only';
    const app = express();
    app.use(express.json());
    app.use('/api/periodo', require('../app/routes/periodoRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/periodo`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN;
    else process.env.SECRET_TOKEN = originalSecret;
});

beforeEach(() => {
    jest.resetAllMocks();
    periodo = { id_periodo: 'III-2026', fecha_inicio: '2026-09-01', fecha_final: '2026-12-15', update: jest.fn() };
    periodo.update.mockImplementation(async values => Object.assign(periodo, values));
    db.periodos.findByPk.mockResolvedValue(periodo);
    db.periodos.findAll.mockResolvedValue([periodo]);
    db.users.findByPk.mockImplementation(async id => [admin, teacher, student].find(user => user.userId === id));
});

async function request(user, data = fechas, idPeriodo = 'III-2026') {
    const response = await fetch(`${baseUrl}/${encodeURIComponent(idPeriodo)}/fechas`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tokens.createToken(user)}` } : {}) },
        body: JSON.stringify(data)
    });
    return { status: response.status, body: await response.json() };
}

test('el administrador actualiza ambas fechas sin modificar el identificador ni otros campos', async () => {
    expect(await request(admin, { ...fechas, id_periodo: 'OTRO', observacion: 'ignorar' })).toEqual({
        status: 200, body: { id_periodo: 'III-2026', ...fechas }
    });
    expect(db.periodos.findByPk).toHaveBeenCalledWith('III-2026');
    expect(periodo.update).toHaveBeenCalledTimes(1);
    expect(periodo.update).toHaveBeenCalledWith(fechas, { fields: ['fecha_inicio', 'fecha_final'] });
});

test.each([teacher, student])('el perfil $roleId no puede editar aunque envíe parámetros de administrador', async user => {
    expect((await request(user, { ...fechas, roleId: 1, userId: '1' })).status).toBe(403);
    expect(db.periodos.findByPk).not.toHaveBeenCalled();
    expect(periodo.update).not.toHaveBeenCalled();
});

test('se requiere una sesión válida para editar', async () => {
    expect((await request()).status).toBe(401);
    expect(db.periodos.findByPk).not.toHaveBeenCalled();
});

test.each([
    {},
    { fecha_inicio: fechas.fecha_inicio },
    { ...fechas, fecha_inicio: '' },
    { ...fechas, fecha_inicio: '2026-02-30' },
    { ...fechas, fecha_inicio: '2026-13-01' },
    { ...fechas, fecha_final: '2026-12-32' },
    { ...fechas, fecha_inicio: '16/09/2026' },
    { ...fechas, fecha_inicio: '2026-09-16T00:00:00.000Z' },
    { ...fechas, fecha_inicio: { value: '2026-09-16' } },
    { ...fechas, fecha_final: '2026-08-01' }
])('rechaza fechas incompletas, inválidas o invertidas: %j', async data => {
    expect((await request(admin, data)).status).toBe(400);
    expect(db.periodos.findByPk).not.toHaveBeenCalled();
    expect(periodo.update).not.toHaveBeenCalled();
});

test('permite un período de un solo día y fechas de año bisiesto', async () => {
    const data = { fecha_inicio: '2028-02-29', fecha_final: '2028-02-29' };
    expect(await request(admin, data)).toEqual({ status: 200, body: { id_periodo: 'III-2026', ...data } });
});

test('un período inexistente devuelve 404 sin escribir', async () => {
    db.periodos.findByPk.mockResolvedValue(null);
    expect(await request(admin)).toEqual({ status: 404, body: { message: 'El período seleccionado no existe.' } });
    expect(periodo.update).not.toHaveBeenCalled();
});

test.each(['consulta', 'escritura'])('un fallo de %s devuelve 500 sin exponer detalles de la base de datos', async operation => {
    if (operation === 'consulta') db.periodos.findByPk.mockRejectedValue(new Error('private SQL details'));
    else periodo.update.mockRejectedValue(new Error('private SQL details'));
    expect(await request(admin)).toEqual({ status: 500, body: { message: 'No se pudieron actualizar las fechas del período.' } });
});

test.each([admin, teacher, student])('la consulta de períodos sigue disponible para el perfil $roleId', async user => {
    const response = await fetch(`${baseUrl}/get`, { headers: { Authorization: `Bearer ${tokens.createToken(user)}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ id_periodo: periodo.id_periodo, fecha_inicio: periodo.fecha_inicio, fecha_final: periodo.fecha_final }]);
    expect(periodo.update).not.toHaveBeenCalled();
});
