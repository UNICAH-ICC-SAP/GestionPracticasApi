'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'), terna: { findByPk: jest.fn(), findAll: jest.fn() },
    detalleTerna: { findOne: jest.fn() }, alumno: { findByPk: jest.fn() }, docente: { findAll: jest.fn() },
    file: { findByPk: jest.fn(), findAll: jest.fn(), update: jest.fn() }, comentario: { findAll: jest.fn(), create: jest.fn() },
    practica: { findByPk: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));
jest.mock('../app/services/gcpBucketService', () => ({}));
jest.mock('../app/middlewares/auth', () => ({ isAuth: (req, res, next) => {
    const role = Number(req.headers['x-synthetic-role']);
    if (![1, 2, 3].includes(role)) return res.status(401).send({ message: 'Sesión sintética requerida.' });
    req.user = { roleId: role, userId: role === 3 ? 'SYNTH-STUDENT' : role === 2 ? 'SYNTH-TEACHER' : 'SYNTH-ADMIN' };
    next();
} }));

const db = require('../app/config/db');
const service = require('../app/services/documentObservationService');
const reference = { ternaId: 10, alumnoId: 'SYNTH-STUDENT', fileTypeId: 7 };
const users = [1, 2, 3].map(roleId => ({ roleId, userId: roleId === 3 ? reference.alumnoId : roleId === 2 ? 'SYNTH-TEACHER' : 'SYNTH-ADMIN' }));
const tx = { LOCK: { UPDATE: 'UPDATE' } };
let rows, file;

beforeEach(() => {
    jest.clearAllMocks(); rows = [];
    db.comentario.scope = jest.fn().mockReturnValue(db.comentario);
    db.terna.findByPk.mockResolvedValue({ ternaId: 10, alumnoId: reference.alumnoId });
    db.terna.findAll.mockResolvedValue([{ ternaId: 10, alumnoId: reference.alumnoId }]);
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => where.docenteId === 'SYNTH-TEACHER' ? where : null);
    db.alumno.findByPk.mockResolvedValue({ nombre: 'Alumno sintético' });
    db.docente.findAll.mockResolvedValue([{ docenteId: 'SYNTH-TEACHER', nombre: 'Docente sintético' }, { docenteId: 'SYNTH-ADMIN', nombre: 'Coordinación sintética' }]);
    db.comentario.findAll.mockImplementation(async ({ where }) => rows.filter(row => Object.entries(where).every(([key, value]) => row[key] === value)));
    db.comentario.create.mockImplementation(async values => {
        const row = { ...values, comentarioId: rows.length + 1, eliminado: false, createdAt: new Date('2099-01-01T12:00:00Z') };
        rows.push(row); return row;
    });
    db.sequelizeInstance.transaction.mockImplementation(callback => callback(tx));
    file = { archivoId: 101, userId: reference.alumnoId, fileTypeId: 7, storedName: 'synthetic/current', fileStatus: 'DELIVERED',
        revision: { etapa: 'estilo', historial: [{ accion: 'aprobacion', etapa: 'tecnico' }], versiones: [{ storedName: 'synthetic/previous' }] } };
    db.file.findByPk.mockImplementation(async id => id === 101 ? file : null);
    db.file.findAll.mockResolvedValue([]); db.practica.findByPk.mockResolvedValue(null);
});

test.each([1, 2, 3, 4, 5, 6, 7, 8])('student conversation exists before any file, type %i', async fileTypeId => {
    const context = { ...reference, fileTypeId };
    expect(await service.list(users[2], context)).toMatchObject({ context, canObserve: true, observations: [] });
    const result = await service.create(users[2], { ...context, mensaje: ' Mensaje sintético. ' });
    expect(result.observations).toEqual([expect.objectContaining({ mensaje: 'Mensaje sintético.', autorRol: 3, userId: reference.alumnoId, archivoId: null, version: null })]);
    expect(db.file.findByPk).not.toHaveBeenCalled();
    expect(db.comentario.create).toHaveBeenCalledWith(expect.objectContaining({ modulo: 'DOCUMENTO_TERNA', referenciaId: 10 }), { transaction: tx });
});

test.each([[2, 3], [3, 2], [1, 2], [1, 3], [3, 1], [2, 1]])('shared authorized conversation %i -> %i', async (sender, reader) => {
    await service.create(users[sender - 1], { ...reference, mensaje: 'Conversación compartida.' });
    const result = await service.list(users[reader - 1], reference);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({ autorRol: sender, userId: users[sender - 1].userId, mensaje: 'Conversación compartida.' });
    expect(result.observations[0].autorNombre).not.toBe('Autor no registrado');
});

test.each([1, 2, 3, 4, 5])('teachers cannot read or write restricted type %i', async fileTypeId => {
    for (const operation of ['list', 'create']) await expect(service[operation](users[1], { ...reference, fileTypeId, mensaje: 'No autorizado.' })).rejects.toMatchObject({ status: 403 });
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test.each(['userId', 'roleId', 'autorRol', 'autor', 'usuario'])('client cannot supply author authority %s', async field => {
    await expect(service.create(users[2], { ...reference, mensaje: 'Mensaje.', [field]: field === 'roleId' ? 1 : 'FORGED' })).rejects.toMatchObject({ status: 400 });
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test('foreign student and teacher cannot enter another committee', async () => {
    for (const user of [{ roleId: 3, userId: 'FOREIGN' }, { roleId: 2, userId: 'FOREIGN' }, { roleId: 99, userId: reference.alumnoId }]) {
        await expect(service.create(user, { ...reference, mensaje: 'No autorizado.' })).rejects.toMatchObject({ status: 403 });
    }
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test('exact committee membership is checked independently of broader student access', async () => {
    let calls = 0;
    db.detalleTerna.findOne.mockImplementation(async () => ++calls === 1 ? {} : null);
    await expect(service.list(users[1], reference)).rejects.toMatchObject({ status: 403 });
});

test.each([{ ternaId: 0 }, { ternaId: [] }, { fileTypeId: 9 }, { fileTypeId: true }, { alumnoId: '' }])('invalid context %j', async invalid => {
    await expect(service.list(users[0], { ...reference, ...invalid })).rejects.toMatchObject({ status: 400 });
});

test('missing, crossed and ambiguous committees are rejected', async () => {
    db.terna.findByPk.mockResolvedValueOnce(null);
    await expect(service.list(users[0], reference)).rejects.toMatchObject({ status: 404 });
    await expect(service.list(users[0], { ...reference, alumnoId: 'OTHER' })).rejects.toMatchObject({ status: 403 });
    db.terna.findAll.mockResolvedValue([{ ternaId: 10 }, { ternaId: 20 }]);
    await expect(service.list(users[0], reference)).rejects.toMatchObject({ status: 409 });
});

test.each([null, '', '  ', 'x'.repeat(2001), 42])('invalid observation is rejected', async mensaje => {
    await expect(service.create(users[0], { ...reference, mensaje })).rejects.toMatchObject({ status: 400 });
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test('current/historical optional versions remain associated without changing workflow or approvals', async () => {
    const original = JSON.stringify(file);
    for (const version of ['synthetic/current', 'synthetic/previous']) await service.create(users[1], { ...reference, archivoId: 101, version, mensaje: 'Comentario sobre esta versión.' });
    expect(JSON.stringify(file)).toBe(original); expect(db.file.update).not.toHaveBeenCalled();
    file.revision.versiones.push({ storedName: file.storedName }); file.storedName = 'synthetic/replacement';
    const result = await service.list(users[2], reference);
    expect(result.observations).toHaveLength(2); expect(result.context).toEqual(reference);
});

test.each([
    [{ archivoId: 999 }, 403], [{ archivoId: 101, version: 'unknown' }, 409], [{ version: 'synthetic/current' }, 400],
])('crossed optional references %j', async (extra, status) => {
    await expect(service.create(users[0], { ...reference, ...extra, mensaje: 'Mensaje.' })).rejects.toMatchObject({ status });
    expect(db.comentario.create).not.toHaveBeenCalled();
});

test.each(['fileTypeId', 'userId'])('foreign file %s is rejected', async field => {
    file[field] = field === 'fileTypeId' ? 1 : 'OTHER';
    await expect(service.create(users[0], { ...reference, archivoId: 101, mensaje: 'Mensaje.' })).rejects.toMatchObject({ status: 403 });
});

test('different documents and committees and legacy modules are not mixed or rewritten', async () => {
    rows.push({ comentarioId: 100, modulo: 'TERNA', referenciaId: 10, mensaje: 'Administrativo histórico.' },
        { comentarioId: 101, modulo: 'CARGA_ASIGNADA', referenciaId: 10, mensaje: 'Carga histórica.' },
        { comentarioId: 102, modulo: 'DOCUMENTO_TERNA', referenciaId: 20, fileTypeId: 7, eliminado: false });
    const historical = JSON.stringify(rows);
    await service.create(users[0], { ...reference, mensaje: 'Documento 7.' });
    await service.create(users[0], { ...reference, fileTypeId: 8, mensaje: 'Documento 8.' });
    expect((await service.list(users[2], reference)).observations.map(row => row.mensaje)).toEqual(['Documento 7.']);
    expect(JSON.stringify(rows.slice(0, 3))).toBe(historical);
});

describe('mounted routes and synthetic authenticated context', () => {
    let server, url;
    beforeAll(async () => {
        const app = require('express')(); app.use(require('express').json());
        app.use('/files', require('../app/routes/fileRoutes'));
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        url = `http://127.0.0.1:${server.address().port}/files`;
    });
    afterAll(async () => { await new Promise(resolve => server.close(resolve)); });
    async function request(route, role, body) {
        const result = await fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-synthetic-role': String(role) }, body: JSON.stringify(body) });
        return { status: result.status, body: await result.json() };
    }
    test('existing authentication middleware gates both new operations', async () => {
        expect((await request('/observations/list', 0, reference)).status).toBe(401);
        expect((await request('/observations', 0, { ...reference, mensaje: 'Mensaje.' })).status).toBe(401);
        expect((await request('/observations', 3, { ...reference, mensaje: 'Mensaje.' })).body.observations[0].autorRol).toBe(3);
        expect((await request('/observations/list', 2, reference)).body.observations).toHaveLength(1);
    });
    test('document list supplies the actual unambiguous committee ID without needing an uploaded file', async () => {
        const result = await request('/list', 3, { userId: reference.alumnoId });
        expect(result.status).toBe(200); expect(result.body).toMatchObject({ ternaId: 10, totalFiles: 0, data: [] });
    });
    test('unexpected storage failures are sanitized instead of returning false success', async () => {
        db.comentario.create.mockRejectedValueOnce(new Error('PRIVATE-SQL-MARKER'));
        const result = await request('/observations', 1, { ...reference, mensaje: 'Mensaje.' });
        expect(result.status).toBe(500); expect(JSON.stringify(result.body)).not.toContain('PRIVATE-SQL');
    });
});
