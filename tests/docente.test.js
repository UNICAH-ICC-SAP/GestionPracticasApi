'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    users: { findByPk: jest.fn(), create: jest.fn() },
    docente: { findByPk: jest.fn(), create: jest.fn(), findAll: jest.fn() },
    facultad: { findByPk: jest.fn() },
    alumno: { create: jest.fn() },
    terna: { create: jest.fn() },
    detalleTerna: { bulkCreate: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));

const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../app/config/db');
const tokens = require('../app/services/tokenService');
const admin = { userId: '1', roleId: 1, pass: 'fixture-hash' };
const teacher = { userId: '9599', roleId: 2, pass: 'fixture-hash' };
const student = { userId: '0801199125021', roleId: 3, pass: 'fixture-hash' };
const profile = { docenteId: '987654', nombre: 'DOCENTE DE PRUEBA', email: 'acalix', facultadId: 'IF01002', telefono: '(504) 9500-0648' };
const initialPassword = 'Fixture-password-only';
const transaction = { id: 'teacher-transaction' };
let record;
let server;
let baseUrl;
let originalSecret;
let originalPassword;

beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN;
    originalPassword = process.env.DOCENTE_DEFAULT_PASSWORD;
    process.env.SECRET_TOKEN = 'docente-tests-only';
    const app = express();
    app.use(express.json());
    app.use('/api/docente', require('../app/routes/docenteRoutes'));
    app.use('/api/user', require('../app/routes/userRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/docente`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN;
    else process.env.SECRET_TOKEN = originalSecret;
    if (originalPassword === undefined) delete process.env.DOCENTE_DEFAULT_PASSWORD;
    else process.env.DOCENTE_DEFAULT_PASSWORD = originalPassword;
});

beforeEach(() => {
    jest.resetAllMocks();
    process.env.DOCENTE_DEFAULT_PASSWORD = initialPassword;
    record = { ...profile, email: 'acalix@unicah.edu', update: jest.fn().mockResolvedValue(undefined) };
    db.users.findByPk.mockImplementation(async id => [admin, teacher, student].find(user => user.userId === id));
    db.users.create.mockImplementation(async data => data);
    db.docente.findByPk.mockResolvedValue(record);
    db.docente.create.mockImplementation(async data => data);
    db.facultad.findByPk.mockImplementation(async id => ({ facultadId: id }));
    db.sequelizeInstance.transaction.mockImplementation(async callback => callback(transaction));
});

async function request(path, data, user = admin, method = 'POST') {
    const response = await fetch(baseUrl + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tokens.createToken(user)}` } : {}) },
        body: JSON.stringify(data)
    });
    return { status: response.status, body: await response.json() };
}

test.each(['IF01002', 'IDIN01001', 'COP'])('crea cuenta y docente con la facultad real %s en una única transacción', async facultadId => {
    const result = await request('/register', { ...profile, facultadId, userId: 'otro', roleId: 1, pass: 'client-password' });
    expect(result.status).toBe(201);
    expect(result.body.userId).toBe(profile.docenteId);
    expect(result.body.pass).toBeUndefined();
    expect(result.body.invitationToken).toBeUndefined();
    const created = db.users.create.mock.calls[0][0];
    expect(created).toMatchObject({ userId: profile.docenteId, roleId: 2, passwordResetRequired: true });
    expect(created.pass).not.toBe(initialPassword);
    expect(await bcrypt.compare(initialPassword, created.pass)).toBe(true);
    expect(await bcrypt.compare('client-password', created.pass)).toBe(false);
    expect(db.users.create).toHaveBeenCalledWith(expect.anything(), { transaction });
    expect(db.docente.create).toHaveBeenCalledWith({ ...profile, facultadId, email: 'acalix@unicah.edu', estadoDocente: true }, { transaction });
    expect(db.alumno.create).not.toHaveBeenCalled();
    expect(db.terna.create).not.toHaveBeenCalled();
    expect(db.detalleTerna.bulkCreate).not.toHaveBeenCalled();
});

test.each(['acalix@gmail.com', 'acalix@hotmail.com', 'acalix@otro-dominio.org', 'acalix@unicah.edu'])('crea con el correo completo %s sin agregar otro dominio', async email => {
    expect((await request('/register', { ...profile, email })).status).toBe(201);
    expect(db.docente.create).toHaveBeenCalledWith(expect.objectContaining({ email }), { transaction });
});

test('el docente creado puede ingresar con su número de empleado y la contraseña del entorno', async () => {
    expect((await request('/register', profile)).status).toBe(201);
    const created = db.users.create.mock.calls[0][0];
    db.users.findByPk.mockImplementation(async id => id === created.userId ? created : admin);
    const response = await fetch(baseUrl.replace('/docente', '/user/login'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: profile.docenteId, pass: initialPassword })
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ userId: profile.docenteId, roleId: 2, passwordResetRequired: true });
    expect((await tokens.decodeToken(body.token)).sub).toBe(profile.docenteId);
});

test.each(['', ' ', '@unicah.edu', 'acalix@', 'acalix@gmail', 'a calix', 'acalix@gmail.com@unicah.edu', 'a'.repeat(40)])('rechaza el correo %s sin crear cuenta ni perfil', async email => {
    expect((await request('/register', { ...profile, email })).status).toBe(400);
    expect(db.users.create).not.toHaveBeenCalled();
    expect(db.docente.create).not.toHaveBeenCalled();
});

test.each([undefined, '', 'a'.repeat(73)])('sin una contraseña inicial válida no realiza escrituras', async password => {
    if (password === undefined) delete process.env.DOCENTE_DEFAULT_PASSWORD;
    else process.env.DOCENTE_DEFAULT_PASSWORD = password;
    expect((await request('/register', profile)).status).toBe(503);
    expect(db.sequelizeInstance.transaction).not.toHaveBeenCalled();
    expect(db.users.create).not.toHaveBeenCalled();
});

test('un número de empleado duplicado devuelve conflicto', async () => {
    db.users.create.mockRejectedValue({ name: 'SequelizeUniqueConstraintError' });
    expect((await request('/register', profile)).status).toBe(409);
    expect(db.docente.create).not.toHaveBeenCalled();
});

test('si falla la creación del perfil se rechaza la transacción y no se informa éxito', async () => {
    db.docente.create.mockRejectedValue(new Error('simulated profile failure'));
    const result = await request('/register', profile);
    expect(result.status).toBe(500);
    expect(result.body.userId).toBeUndefined();
    expect(db.users.create.mock.calls[0][1]).toEqual({ transaction });
    expect(db.docente.create.mock.calls[0][1]).toEqual({ transaction });
});

test.each([teacher, student, null])('crear y editar requieren administrador: %j', async user => {
    const status = user ? 403 : 401;
    expect((await request('/register', profile, user)).status).toBe(status);
    expect((await request('/update?docenteId=987654', { email: 'acalix' }, user, 'PUT')).status).toBe(status);
    expect(db.users.create).not.toHaveBeenCalled();
    expect(db.docente.findByPk).not.toHaveBeenCalled();
});

test.each([
    ['acalix', 'acalix@unicah.edu'],
    ['acalix@UNICAH.EDU', 'acalix@unicah.edu'],
    ['acalix@gmail.com', 'acalix@gmail.com'],
    ['acalix@hotmail.com', 'acalix@hotmail.com'],
    ['acalix@otro-dominio.org', 'acalix@otro-dominio.org']
])('edita el correo %s como %s sin modificar cuenta ni contraseña', async (email, expected) => {
    expect((await request('/update?docenteId=987654', { email, docenteId: 'otro', userId: 'otro', pass: 'ignored', roleId: 1 }, admin, 'PUT')).status).toBe(200);
    expect(record.update).toHaveBeenCalledWith({ email: expected }, { fields: ['email'] });
    expect(db.users.create).not.toHaveBeenCalled();
});

test.each(['', '@unicah.edu', 'a@b', 'a@b.com@unicah.edu'])('editar rechaza el correo inválido %s antes de guardar', async email => {
    expect((await request('/update?docenteId=987654', { email }, admin, 'PUT')).status).toBe(400);
    expect(record.update).not.toHaveBeenCalled();
});

test('editar mantiene los campos y responde éxito aunque sus valores no hayan cambiado', async () => {
    const data = { nombre: profile.nombre, email: 'acalix@unicah.edu', telefono: profile.telefono, facultadId: profile.facultadId };
    expect((await request('/update?docenteId=987654', data, admin, 'PUT')).status).toBe(200);
    expect(record.update).toHaveBeenCalledWith(data, { fields: Object.keys(data) });
});

test('editar distingue un docente inexistente de un fallo al guardar', async () => {
    db.docente.findByPk.mockResolvedValueOnce(null);
    expect((await request('/update?docenteId=987654', { email: 'acalix' }, admin, 'PUT')).status).toBe(404);
    record.update.mockRejectedValue(new Error('private SQL details'));
    expect(await request('/update?docenteId=987654', { email: 'acalix' }, admin, 'PUT')).toEqual({
        status: 500, body: { message: 'No se pudo actualizar el docente.' }
    });
});

test.each([undefined, 'Teacher-fixture-password'])('el alta del alumno conserva su invitación sin depender de la contraseña del docente: %s', async password => {
    if (password === undefined) delete process.env.DOCENTE_DEFAULT_PASSWORD;
    else process.env.DOCENTE_DEFAULT_PASSWORD = password;
    db.facultad.findByPk.mockResolvedValue({ facultadId: 'ING' });
    db.docente.findAll.mockResolvedValue([{ docenteId: '10' }, { docenteId: '11' }, { docenteId: '12' }]);
    db.terna.create.mockResolvedValue({ ternaId: 25 });
    const response = await fetch(baseUrl.replace('/docente', '/user/register'), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.createToken(admin)}` },
        body: JSON.stringify({
            accountType: 'alumno',
            profile: { alumnoId: '6', nombre: 'Alumno', email: 'alumno@example.com', facultadId: 'ING', telefono: '50499999999' },
            detalleTernas: [{ docenteId: '10', rol: 'coordina' }, { docenteId: '11', rol: 'estilo' }, { docenteId: '12', rol: 'tecnico' }]
        })
    });
    expect(response.status).toBe(201);
    const result = await response.json();
    expect(result.ternaId).toBe(25);
    expect((await tokens.decodeToken(result.invitationToken, 'invitation')).sub).toBe('6');
    const user = db.users.create.mock.calls[0][0];
    expect(user).toMatchObject({ userId: '6', roleId: 3, passwordResetRequired: true });
    expect(await bcrypt.compare('Teacher-fixture-password', user.pass)).toBe(false);
    expect(db.alumno.create).toHaveBeenCalledTimes(1);
    expect(db.docente.create).not.toHaveBeenCalled();
});
