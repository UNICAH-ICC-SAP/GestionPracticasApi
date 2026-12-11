'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    practica: { findByPk: jest.fn() },
    defensaSolicitud: { findAll: jest.fn(), findByPk: jest.fn() },
    users: { findByPk: jest.fn(), create: jest.fn(), update: jest.fn() },
    permissions: { findOne: jest.fn() },
    userPermission: { findOne: jest.fn(), create: jest.fn() },
    rolePermission: { findOne: jest.fn(), create: jest.fn(), findAll: jest.fn() },
    alumno: { findAll: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
    docente: { findAll: jest.fn(), create: jest.fn() },
    facultad: { findByPk: jest.fn() },
    terna: { findAll: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
    detalleTerna: { findOne: jest.fn(), findAll: jest.fn(), bulkCreate: jest.fn() },
    file: { findByPk: jest.fn(), findOne: jest.fn(), create: jest.fn(), findAll: jest.fn() },
    plantilla_correo: { findAll: jest.fn(), findByPk: jest.fn(), update: jest.fn() },
    accionCorreo: { findOne: jest.fn() },
    detalle_periodo: { findAll: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));

jest.mock('../app/services/gcpBucketService', () => ({
    generateSignedUrlByUser: jest.fn(),
    generateDownloadSignedUrl: jest.fn(),
    verifyUploadedFile: jest.fn(),
    generateTemplateDownloadUrl: jest.fn()
}));
jest.mock('../app/services/practicaMailService', () => ({ queue: jest.fn().mockResolvedValue(undefined) }));

const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jwt-simple');
const db = require('../app/config/db');
const tokens = require('../app/services/tokenService');
const storage = require('../app/services/gcpBucketService');
const access = require('../app/services/accessService');

let server;
let baseUrl;
let users;
let originalSecret;

beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN;
    process.env.SECRET_TOKEN = 'security-tests-only-secret';
    const app = express();
    app.use(express.json());
    app.use('/user', require('../app/routes/userRoutes'));
    app.use('/files', require('../app/routes/fileRoutes'));
    app.use('/roles', require('../app/routes/rolePermissionsRoutes'));
    app.use('/permissions', require('../app/routes/userPermissionRoutes'));
    app.use('/alumno', require('../app/routes/alumnoRoutes'));
    app.use('/docente', require('../app/routes/docenteRoutes'));
    app.use('/ternas', require('../app/routes/ternaRoutes'));
    app.use('/detalle', require('../app/routes/detalleTernaRoutes'));
    app.use('/correo', require('../app/routes/enviarCorreoRoutes'));
    app.use('/secciones', require('../app/routes/seccionesRoutes'));
    app.use('/cargas/importar', require('../app/routes/cargaImportRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
    jest.resetAllMocks();
    db.practica.findByPk.mockResolvedValue({ fecha_inicio: '2000-01-01', fecha_final: '2000-03-01', estado: 'INICIADA' });
    db.sequelizeInstance.transaction.mockImplementation(async callback => callback({ LOCK: { UPDATE: 'UPDATE' } }));
    const pass = await bcrypt.hash('Current-password-123', 4);
    users = {
        '1': { userId: '1', roleId: 1, pass, passwordResetRequired: false },
        '2': { userId: '2', roleId: 2, pass, passwordResetRequired: false },
        '3': { userId: '3', roleId: 3, pass, passwordResetRequired: false },
        '4': { userId: '4', roleId: 3, pass, passwordResetRequired: false },
        '5': { userId: '5', roleId: 3, pass, passwordResetRequired: true },
    };
    db.users.findByPk.mockImplementation(async id => users[id] ? { ...users[id] } : null);
    db.users.create.mockImplementation(async data => ({ ...data }));
    db.users.update.mockImplementation(async (data, { where }) => {
        const user = users[where.userId];
        if (!user || user.pass !== where.pass ||
            (where.passwordResetRequired !== undefined && user.passwordResetRequired !== where.passwordResetRequired)) return [0];
        Object.assign(user, data);
        return [1];
    });
    db.permissions.findOne.mockResolvedValue(null);
    db.userPermission.findOne.mockResolvedValue(null);
    db.rolePermission.findOne.mockResolvedValue(null);
    db.terna.findAll.mockResolvedValue([]);
    db.detalleTerna.findAll.mockResolvedValue([]);
    db.detalleTerna.findOne.mockResolvedValue(null);
    db.alumno.findAll.mockResolvedValue([]);
    db.docente.findAll.mockResolvedValue([]);
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN;
    else process.env.SECRET_TOKEN = originalSecret;
});

async function request(method, path, body, userId, token) {
    const response = await fetch(baseUrl + path, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(userId || token ? { Authorization: `Bearer ${token || tokens.createToken(users[userId])}` } : {})
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, body: await response.json() };
}

test('teachers can read their sections but cannot impersonate another teacher', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([]);
    expect((await request('GET', '/secciones/getSections?id_periodo=III-2026', undefined, '2')).status).toBe(200);
    expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.objectContaining({
        where: { id_periodo: 'III-2026', docenteId: '2' }
    }));
    db.detalle_periodo.findAll.mockClear();
    expect((await request('GET', '/secciones/getSections?id_periodo=III-2026&docenteId=1', undefined, '2')).status).toBe(403);
    expect((await request('GET', '/secciones/getSections?id_periodo=III-2026', undefined, '3')).status).toBe(403);
    expect(db.detalle_periodo.findAll).not.toHaveBeenCalled();
});

test('administrators retain section access and teachers cannot mutate sections', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([]);
    expect((await request('GET', '/secciones/getSections?id_periodo=III-2026', undefined, '1')).status).toBe(200);
    expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.objectContaining({
        where: { id_periodo: 'III-2026' }
    }));
    for (const [method, path] of [['POST', 'insertSection'], ['PUT', 'updateSection'], ['DELETE', 'deleteSection']]) {
        expect((await request(method, `/secciones/${path}`, {}, '2')).status).toBe(403);
    }
});

test('password reset and account creation reject anonymous requests', async () => {
    expect((await request('PUT', '/user/resetPassword', { newPassword: 'New-password-123' })).status).toBe(401);
    expect((await request('POST', '/user/signUp', { userId: '6', accountType: 'alumno' })).status).toBe(401);
    expect(db.users.update).not.toHaveBeenCalled();
    expect(db.users.create).not.toHaveBeenCalled();
});

test('academic import preview, confirm and export require an administrator', async () => {
    for (const endpoint of ['preview', 'confirm', 'excel']) {
        expect((await request('POST', `/cargas/importar/${endpoint}`, {})).status).toBe(401);
        expect((await request('POST', `/cargas/importar/${endpoint}`, {}, '2')).status).toBe(403);
        expect((await request('POST', `/cargas/importar/${endpoint}`, {}, '3')).status).toBe(403);
    }
});

test('students cannot create accounts or grant role/user permissions', async () => {
    for (const path of ['/user/signUp', '/user/register', '/user/invitation', '/roles/insertRolePermission', '/permissions/insertUserPermission']) {
        expect((await request('POST', path, { userId: '6', roleId: 1, permissionId: 1 }, '3')).status).toBe(403);
    }
    expect(db.users.create).not.toHaveBeenCalled();
    expect(db.rolePermission.create).not.toHaveBeenCalled();
    expect(db.userPermission.create).not.toHaveBeenCalled();
});

test('renewing an invitation invalidates the previous password, session and invitation', async () => {
    const session = tokens.createToken(users['3']);
    const previous = tokens.createInvitation(users['3']);
    const response = await request('POST', '/user/invitation', { userId: '3' }, '1');
    expect(response.status).toBe(200);
    expect(users['3'].passwordResetRequired).toBe(true);
    expect((await request('GET', '/user/whoAmI', undefined, undefined, session)).status).toBe(401);
    expect((await request('POST', '/user/activate', { invitationToken: previous, newPassword: 'New-password-123' })).status).toBe(401);
    expect((await request('POST', '/user/activate', {
        invitationToken: response.body.invitationToken, newPassword: 'New-password-123'
    })).status).toBe(200);
});

test('server assigns the account role and never returns the password hash', async () => {
    const result = await request('POST', '/user/signUp', { userId: '6', accountType: 'alumno', roleId: 1, pass: 'shared-password' }, '1');
    expect(result.status).toBe(201);
    expect(result.body.roleId).toBe(3);
    expect(result.body.pass).toBeUndefined();
    expect(db.users.create).toHaveBeenCalledWith(expect.objectContaining({ roleId: 3, passwordResetRequired: true }));
    expect((await tokens.decodeToken(result.body.invitationToken, 'invitation')).sub).toBe('6');
});

test('reset rejects another user and an incorrect current password', async () => {
    expect((await request('PUT', '/user/resetPassword?userId=4', {
        currentPassword: 'Current-password-123', newPassword: 'New-password-123'
    }, '3')).status).toBe(403);
    expect((await request('PUT', '/user/resetPassword', {
        currentPassword: 'incorrect', newPassword: 'New-password-123'
    }, '3')).status).toBe(401);
    expect(db.users.update).not.toHaveBeenCalled();
});

test('changing a password invalidates existing access tokens', async () => {
    const token = tokens.createToken(users['3']);
    const result = await request('PUT', '/user/resetPassword', {
        currentPassword: 'Current-password-123', newPassword: 'New-password-123'
    }, undefined, token);
    expect(result.status).toBe(200);
    expect(await bcrypt.compare('New-password-123', users['3'].pass)).toBe(true);
    expect((await request('GET', '/user/whoAmI', undefined, undefined, token)).status).toBe(401);
});

test('invitation activates only once and cannot be used as an access token', async () => {
    const token = tokens.createInvitation(users['5']);
    expect((await request('GET', '/user/whoAmI', undefined, undefined, token)).status).toBe(401);
    const data = { invitationToken: token, newPassword: 'New-password-123' };
    expect((await request('POST', '/user/activate', data)).status).toBe(200);
    expect((await request('POST', '/user/activate', data)).status).toBe(401);
    expect(users['5'].passwordResetRequired).toBe(false);
});

test('malformed, expired and legacy tokens return 401 without leaving requests open', async () => {
    for (const token of ['invalid', jwt.encode({ sub: '3', exp: 1 }, process.env.SECRET_TOKEN),
        jwt.encode({ sub: '3', exp: Math.floor(Date.now() / 1000) + 60 }, process.env.SECRET_TOKEN)]) {
        const result = await request('GET', '/user/whoAmI', undefined, undefined, token);
        expect(result.status).toBe(401);
        expect(result.body.code).toBe('SESSION_INVALID');
    }
});

test('una sesión vencida permite iniciar sesión nuevamente con las credenciales correctas', async () => {
    const expired = jwt.encode({
        sub: '3', purpose: 'access', version: tokens.passwordVersion(users['3']),
        iat: Math.floor(Date.now() / 1000) - 120, exp: Math.floor(Date.now() / 1000) - 60
    }, process.env.SECRET_TOKEN);
    expect((await request('GET', '/user/whoAmI', undefined, undefined, expired)).body.code).toBe('SESSION_INVALID');
    const result = await request('POST', '/user/login', { userId: '3', pass: 'Current-password-123' }, undefined, expired);
    expect(result.status).toBe(200);
    expect(result.body.token).toBeTruthy();
    expect((await request('GET', '/user/whoAmI', undefined, undefined, result.body.token)).status).toBe(200);
});

test('credenciales incorrectas no se confunden con una sesión inválida', async () => {
    const login = await request('POST', '/user/login', { userId: '3', pass: 'incorrect' });
    const reset = await request('PUT', '/user/resetPassword', {
        currentPassword: 'incorrect', newPassword: 'New-password-123'
    }, '3');
    expect(login.status).toBe(401);
    expect(reset.status).toBe(401);
    expect(login.body.code).toBeUndefined();
    expect(reset.body.code).toBeUndefined();
});

test('accounts requiring a password change cannot access protected resources', async () => {
    expect((await request('GET', '/user/whoAmI', undefined, '5')).status).toBe(200);
    expect((await request('POST', '/files/list', { userId: '5' }, '5')).status).toBe(403);
});

test('invalid login never selects an arbitrary account and uses a generic error', async () => {
    expect((await request('POST', '/user/login', { pass: 'Current-password-123' })).status).toBe(400);
    expect(db.users.findByPk).not.toHaveBeenCalled();
    const missing = await request('POST', '/user/login', { userId: '9', pass: 'incorrect' });
    const incorrect = await request('POST', '/user/login', { userId: '3', pass: 'incorrect' });
    expect(missing).toEqual(incorrect);
    expect(missing.status).toBe(401);
});

test('a student cannot read or modify another student document', async () => {
    const file = { userId: '4', status: 'UPLOADED', update: jest.fn() };
    db.file.findByPk.mockResolvedValue(file);
    db.file.findOne.mockResolvedValue(file);
    for (const [method, path, body] of [
        ['POST', '/files/list', { userId: '4' }],
        ['POST', '/files/download-url', { archivoId: 1 }],
        ['PATCH', '/files/updateFileStatus', { id: 1, status: 'UPLOADED' }],
        ['POST', '/files/update-signed-urls', { archivoId: 1, fileTypeId: 1, file: {} }],
        ['POST', '/files/signed-urls', { userId: '4', file: {} }],
    ]) {
        expect((await request(method, path, body, '3')).status).toBe(403);
    }
    expect(file.update).not.toHaveBeenCalled();
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
    expect(storage.generateSignedUrlByUser).not.toHaveBeenCalled();
});

test('only assigned teachers may access a student document', async () => {
    db.file.findByPk.mockResolvedValue({ userId: '3', status: 'UPLOADED', storedName: 'file.pdf' });
    db.terna.findAll.mockResolvedValue([{ ternaId: 10 }]);
    expect((await request('POST', '/files/download-url', { archivoId: 1 }, '2')).status).toBe(403);
    db.detalleTerna.findOne.mockResolvedValue({ docenteId: '2', ternaId: 10 });
    storage.generateDownloadSignedUrl.mockResolvedValue('signed-url');
    expect((await request('POST', '/files/download-url', { archivoId: 1 }, '2')).status).toBe(200);
});

test('download validates the selected stored GCP object and never returns its public file URL', async () => {
    db.file.findByPk.mockResolvedValue({ archivoId: 12, userId: '3', status: 'UPLOADED', storedName: 'Gestion_Practicas/alumno/real.pdf',
        fileUrl: 'https://example.test/old.pdf', originalName: 'real.pdf' });
    storage.generateDownloadSignedUrl.mockResolvedValue('https://storage.googleapis.com/bucket/real.pdf?X-Goog-Signature=fresh');
    const result = await request('POST', '/files/download-url', { archivoId: 12 }, '3');
    expect(result.status).toBe(200);
    expect(storage.verifyUploadedFile).toHaveBeenCalled();
    expect(storage.generateDownloadSignedUrl).toHaveBeenCalledWith('Gestion_Practicas/alumno/real.pdf');
    expect(result.body).toMatchObject({ archivoId: 12, downloadUrl: expect.stringContaining('Signature=fresh') });
    expect(result.body.fileUrl).toBeUndefined();
});

test('a missing GCP object never produces a signed URL', async () => {
    db.file.findByPk.mockResolvedValue({ archivoId: 12, userId: '3', status: 'UPLOADED', storedName: 'missing.pdf' });
    storage.verifyUploadedFile.mockRejectedValue({ status: 400, message: 'No existe en GCP' });
    expect((await request('POST', '/files/download-url', { archivoId: 12 }, '3')).status).toBe(400);
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
});

test('monograph metadata identifies the real student file and signs only when the document is opened', async () => {
    db.terna.findByPk.mockResolvedValue({ ternaId: 9, alumnoId: '3', idEstadoTerna: 3 });
    db.alumno.findByPk.mockResolvedValue({ alumnoId: '3', nombre: 'Ariel' });
    const values = { archivoId: 12, userId: '3', fileTypeId: 6, storedName: 'student/monografia.pdf', status: 'UPLOADED',
        fileStatus: 'PENDING', fileUrl: 'https://example.test/old.pdf' };
    db.file.findOne.mockResolvedValue({ ...values, get: () => values });
    const metadata = await request('GET', '/ternas/getMonografiaCompleta?ternaId=9', undefined, '3');
    expect(metadata.status).toBe(200);
    expect(metadata.body.monografia).toMatchObject({ archivoId: 12, fileUrl: '' });
    expect(storage.generateDownloadSignedUrl).not.toHaveBeenCalled();
    db.file.findByPk.mockResolvedValue(values);
    storage.generateDownloadSignedUrl.mockResolvedValue('https://storage.googleapis.com/bucket/monografia.pdf?X-Goog-Signature=new');
    expect((await request('POST', '/files/download-url', { archivoId: metadata.body.monografia.archivoId }, '3')).status).toBe(200);
    expect(storage.generateDownloadSignedUrl).toHaveBeenCalledWith('student/monografia.pdf');
    expect((await request('GET', '/ternas/getMonografiaCompleta?ternaId=9', undefined, '4')).status).toBe(403);
});

test('monograph endpoints preserve repeated corrections and reviewer order for the specified student and teachers', async () => {
    const alumnoId = '0801199125021';
    const teachers = [
        { docenteId: '5722', nombre: 'Tirso Vinicio Pereira Lopez', rol: 'tecnico' },
        { docenteId: '6408', nombre: 'Ivis Ernesto Romero', rol: 'estilo' },
        { docenteId: '9599', nombre: 'Ariel Antonio Calix Vasquez', rol: 'coordina' }
    ];
    users[alumnoId] = { ...users['3'], userId: alumnoId };
    teachers.forEach(teacher => { users[teacher.docenteId] = { ...users['2'], userId: teacher.docenteId }; });
    const terna = { ternaId: 8, alumnoId, idEstadoTerna: 2, update: jest.fn(async values => Object.assign(terna, values)) };
    const file = { archivoId: 3, userId: alumnoId, fileTypeId: 6, storedName: 'monografia-1.pdf',
        userFolder: `${alumnoId}-ariel-calix-pruebas`, status: 'PENDING', fileStatus: 'PENDING',
        get: () => ({ ...file }), update: jest.fn(async values => Object.assign(file, values)) };
    file.revision = { cargaPendiente: { userId: alumnoId, fileTypeId: 6, storedName: file.storedName,
        status: 'PENDING', fileStatus: 'PENDING', usuario: alumnoId, rol: 3, versionAnterior: null } };
    db.terna.findByPk.mockResolvedValue(terna);
    db.terna.findAll.mockResolvedValue([terna]);
    db.alumno.findByPk.mockResolvedValue({ alumnoId, nombre: 'Ariel Calix (Pruebas)' });
    db.detalleTerna.findAll.mockResolvedValue(teachers.map(teacher => ({ ...teacher, ternaId: 8 })));
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => teachers.find(teacher =>
        teacher.docenteId === where.docenteId && (!where.rol || teacher.rol === where.rol)) || null);
    db.docente.findAll.mockResolvedValue(teachers.map(teacher => ({ ...teacher, get: () => teacher })));
    db.file.findByPk.mockResolvedValue(file);
    db.file.findOne.mockResolvedValue(file);
    const metadata = userId => request('GET', '/ternas/getMonografiaCompleta?ternaId=8', undefined, userId);
    const confirm = () => request('PATCH', '/files/updateFileStatus', { id: 3, status: 'UPLOADED', cargaId: file.revision.cargaPendiente?.storedName }, alumnoId);
    const review = (userId, fileStatus, extra = {}) => request('PATCH', '/files/updateFileStatus', {
        id: 3, fileStatus, etapa: file.revision.etapa, version: file.storedName, ...extra
    }, userId);
    expect((await metadata(alumnoId)).body.puedeEntregarMonografia).toBe(true);
    expect((await confirm()).status).toBe(200);
    expect(terna.idEstadoTerna).toBe(3);
    expect((await metadata('9599')).body.puedeRevisar).toBe(false);
    expect((await metadata(alumnoId)).body).toMatchObject({ puedeRevisar: false, puedeEntregarMonografia: false });
    let version = 1;
    for (const teacher of teachers) {
        expect((await metadata(teacher.docenteId)).body.puedeRevisar).toBe(true);
        for (let intento = 1; intento <= 2; intento++) {
            expect((await review(alumnoId, 'DELIVERED')).status).toBe(403);
            expect((await review(teacher.docenteId, 'CHANGE_REQUESTED')).status).toBe(400);
            expect((await review(teacher.docenteId, 'CHANGE_REQUESTED', { comentario: `Corregir ${teacher.rol}: intento ${intento}` })).status).toBe(200);
            const studentView = await metadata(alumnoId);
            expect(studentView.body).toMatchObject({ puedeRevisar: false, puedeEntregarMonografia: true, monografia: {
                fileStatus: 'CHANGE_REQUESTED', revision: { etapa: teacher.rol, esperandoCambios: true,
                    fechaInicioRevision: null, fechaInicioAlumno: expect.any(String) }
            } });
            expect(studentView.body.docentes.find(row => row.rolId === teacher.rol).docenteId).toBe(teacher.docenteId);
            expect((await metadata(teacher.docenteId)).body.puedeRevisar).toBe(false);
            expect((await review(teacher.docenteId, 'DELIVERED')).status).toBe(409);
            const previous = file.storedName;
            storage.generateSignedUrlByUser.mockResolvedValue({ originalName: 'monografia.pdf', storedName: `monografia-${++version}.pdf`,
                userFolder: file.userFolder, uploadUrl: 'https://storage.googleapis.com/test/upload', mimeType: 'application/pdf', sizeBytes: 100 });
            expect((await request('POST', '/files/update-signed-urls', { archivoId: 3, userId: alumnoId, fileTypeId: 6,
                file: { fileName: 'monografia.pdf', contentType: 'application/pdf', size: 100 } }, alumnoId)).status).toBe(200);
            expect((await metadata(teacher.docenteId)).body.puedeRevisar).toBe(false);
            storage.verifyUploadedFile.mockRejectedValueOnce({ status: 400, message: 'El PDF todavía no existe en GCP.' });
            expect((await confirm()).status).toBe(400);
            expect(file.status).toBe('UPLOADED');
            expect(file.storedName).toBe(previous);
            expect(file.fileStatus).toBe('CHANGE_REQUESTED');
            expect((await confirm()).status).toBe(200);
            expect(file.revision.etapa).toBe(teacher.rol);
            expect(file.fileStatus).toBe('PENDING');
            expect((await metadata(teacher.docenteId)).body.puedeRevisar).toBe(true);
            expect((await review(teacher.docenteId, 'DELIVERED', { version: previous })).status).toBe(409);
        }
        expect((await review(teacher.docenteId, 'DELIVERED')).status).toBe(200);
        expect((await metadata(teacher.docenteId)).body.puedeRevisar).toBe(false);
        expect((await review(teacher.docenteId, 'DELIVERED')).status).toBe(teacher.rol === 'coordina' ? 409 : 403);
    }
    const final = (await metadata(alumnoId)).body;
    expect(final).toMatchObject({ puedeEntregarMonografia: false, puedeRevisar: false,
        monografia: { fileStatus: 'DELIVERED', revision: { etapa: 'defensa', fechaInicioRevision: null, fechaInicioAlumno: null } } });
    expect(final.monografia.revision.historial.filter(item => item.accion === 'aprobacion').map(item => item.usuario)).toEqual(['5722', '6408', '9599']);
    expect(final.monografia.revision.historial.filter(item => item.accion === 'entrega')).toHaveLength(7);
    expect((await metadata('9599')).body.puedeAgendar).toBe(false);
    expect(db.file.findByPk).toHaveBeenCalledWith(3, expect.objectContaining({ lock: 'UPDATE' }));
});

test('teachers obtain GCP templates without pretending they are another student file', async () => {
    storage.generateTemplateDownloadUrl.mockResolvedValue({ archivoId: 7, downloadUrl: 'https://storage.googleapis.com/bucket/template.pdf' });
    expect((await request('POST', '/files/template-url', { fileTypeId: 7 }, '2')).status).toBe(200);
    expect(storage.generateTemplateDownloadUrl).toHaveBeenCalledWith(7);
    expect((await request('POST', '/files/template-url', { fileTypeId: 7 }, '3')).status).toBe(403);
});

test('new documents reuse the persisted student folder and ignore a client folder override', async () => {
    db.alumno.findByPk.mockResolvedValue({ nombre: 'Nombre corregido' });
    db.file.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ userFolder: '3-original' });
    storage.generateSignedUrlByUser.mockResolvedValue({ userFolder: '3-original', storedName: 'Gestion_Practicas/3-original/file.pdf', uploadUrl: 'signed-upload' });
    db.file.create.mockResolvedValue({ archivoId: 123 });
    const result = await request('POST', '/files/signed-urls', { userId: '3', fileTypeId: 1,
        userFolder: '4-otro-alumno', file: { fileName: 'file.pdf', contentType: 'application/pdf', size: 10 } }, '3');
    expect(result.status).toBe(200);
    expect(storage.generateSignedUrlByUser).toHaveBeenCalledWith(expect.objectContaining({ userId: '3', userFolder: '3-original', userName: 'Nombre corregido' }));
    expect(db.file.findOne).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId: '3' }, order: [['archivoId', 'ASC']] }));
});

test('replacement uploads also reuse the first folder registered for the student', async () => {
    db.alumno.findByPk.mockResolvedValue({ nombre: 'Nombre corregido' });
    const current = { archivoId: 12, userId: '3', fileTypeId: 1, status: 'UPLOADED', fileStatus: 'CHANGE_REQUESTED', update: jest.fn() };
    current.update.mockImplementation(async values => ({ ...current, ...values }));
    db.file.findOne.mockResolvedValueOnce(current).mockResolvedValueOnce(current).mockResolvedValueOnce({ userFolder: '3-original' });
    storage.generateSignedUrlByUser.mockResolvedValue({ userFolder: '3-original', storedName: 'Gestion_Practicas/3-original/new-file.pdf', uploadUrl: 'signed-upload' });
    const result = await request('POST', '/files/update-signed-urls', { archivoId: 12, userId: '3', fileTypeId: 1,
        file: { fileName: 'new-file.pdf', contentType: 'application/pdf', size: 10 } }, '3');
    expect(result.status).toBe(200);
    expect(storage.generateSignedUrlByUser).toHaveBeenCalledWith(expect.objectContaining({ userFolder: '3-original' }));
    expect(current.update).toHaveBeenCalledWith(expect.objectContaining({ revision: {
        cargaPendiente: expect.objectContaining({ userFolder: '3-original' })
    } }), expect.anything());
});

test('uploaded state requires verification and students cannot request review changes', async () => {
    const file = { userId: '3', fileTypeId: 1, status: 'PENDING', update: jest.fn(), revision: {
        cargaPendiente: { userId: '3', fileTypeId: 1, storedName: 'synthetic/pending.pdf', usuario: '3', rol: 3,
            status: 'PENDING', fileStatus: 'PENDING', versionAnterior: null }
    } };
    db.file.findByPk.mockResolvedValue(file);
    expect((await request('PATCH', '/files/updateFileStatus', { id: 1, fileStatus: 'CHANGE_REQUESTED' }, '3')).status).toBe(403);
    storage.verifyUploadedFile.mockRejectedValue({ status: 400, message: 'Missing upload' });
    expect((await request('PATCH', '/files/updateFileStatus', { id: 1, status: 'UPLOADED', cargaId: 'synthetic/pending.pdf' }, '3')).status).toBe(400);
    expect(file.update).not.toHaveBeenCalled();
});

test('students cannot inspect other user permissions', async () => {
    expect((await request('POST', '/permissions/getUserPermissionsByUser', { userId: '4' }, '3')).status).toBe(403);
    expect((await request('POST', '/roles/getRolesGrouped', { roleId: 1 }, '3')).status).toBe(403);
});

test('read filters cannot override the authenticated student scope', async () => {
    db.alumno.findAll.mockResolvedValue([{ alumnoId: '3', nombre: 'Alumno' }]);
    expect((await request('GET', '/alumno/getAlumnosBy?alumnoId=4', undefined, '3')).status).toBe(201);
    expect(db.alumno.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { alumnoId: '3' } }));
    await request('GET', '/alumno/getAllData?alumnoId=4', undefined, '3');
    expect(db.alumno.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { alumnoId: '3' } }));
    await request('GET', '/ternas/getTernaBy?alumnoId=4', undefined, '3');
    expect(db.terna.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { alumnoId: '3' } }));
});

test('teacher lists preserve the faculty filter and authenticated access scope', async () => {
    const result = await request('GET', '/docente/getDocentes?facultadId=ING', undefined, '3');
    expect(result.status).toBe(200);
    expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({
        where: {
            estadoDocente: 1,
            facultadId: 'ING',
            docenteId: { [db.Sequelize.Op.in]: ['3'] }
        }
    }));
});

test('profile lookup preserves the requested teacher within the allowed teachers', async () => {
    db.terna.findAll.mockResolvedValue([{ ternaId: 7 }]);
    db.detalleTerna.findAll.mockImplementation(async options =>
        options.attributes.includes('docenteId') ? [{ docenteId: '9599' }, { docenteId: '1000' }] : [{ ternaId: 7 }]);
    db.docente.findAll.mockResolvedValue([{ docenteId: '9599', nombre: 'Ariel Antonio Calix Vásquez' }]);

    const result = await request('GET', '/docente/getDocentesBy?docenteId=9599', undefined, '2');

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ userId: '9599', nombre: 'Ariel Antonio Calix Vásquez' });
    expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({
        where: { [db.Sequelize.Op.and]: [
            { docenteId: '9599' },
            { docenteId: { [db.Sequelize.Op.in]: ['2', '9599', '1000'] } }
        ] }
    }));
});

test('an unavailable teacher profile returns 404 instead of selecting another profile', async () => {
    const result = await request('GET', '/docente/getDocentesBy?docenteId=9599', undefined, '2');
    expect(result.status).toBe(404);
    expect(result.body.nombre).toBeUndefined();
});

test('explicit permission denial takes precedence over a role grant', async () => {
    db.permissions.findOne.mockResolvedValue({ permissionId: 7 });
    db.userPermission.findOne.mockResolvedValue({ type: 'DENY' });
    db.rolePermission.findOne.mockResolvedValue({ permissionId: 7 });
    expect(await access.hasPermission(users['2'], 'CONFIG_EMAIL_TEMPLATE')).toBe(false);
});

test('template responses omit SMTP credentials and unauthorized users are denied', async () => {
    expect((await request('GET', '/correo/obtenerPlantillas', undefined, '3')).status).toBe(403);
    db.permissions.findOne.mockResolvedValue({ permissionId: 7 });
    db.plantilla_correo.findAll.mockImplementation(async ({ attributes }) => {
        expect(attributes).not.toContain('correo_password');
        return [{ Id_correo: 1, cuerpo: '<p>Hola</p>' }];
    });
    const result = await request('GET', '/correo/obtenerPlantillas', undefined, '1');
    expect(result.status).toBe(200);
    expect(JSON.stringify(result.body)).not.toContain('correo_password');
});

test('editing a template without a new SMTP password preserves the stored credential', async () => {
    db.permissions.findOne.mockResolvedValue({ permissionId: 7 });
    db.plantilla_correo.update.mockResolvedValue([1]);
    db.plantilla_correo.findByPk.mockResolvedValue({ Id_correo: 1, asunto: 'Nuevo asunto' });
    const result = await request('PUT', '/correo/actualizarPlantilla/1', {
        correo_origen: 'sender@example.com', correo_password: '', asunto: 'Nuevo asunto', cuerpo: '<p>Hola</p>'
    }, '1');
    expect(result.status).toBe(200);
    expect(db.plantilla_correo.update.mock.calls[0][0]).not.toHaveProperty('correo_password');
    expect(db.plantilla_correo.findByPk).toHaveBeenCalledWith('1', expect.objectContaining({
        attributes: ['Id_correo', 'correo_origen', 'asunto', 'cuerpo']
    }));
});

test.each(['short', '😀'.repeat(25)])('activation rejects passwords outside bcrypt limits', async newPassword => {
    const result = await request('POST', '/user/activate', {
        invitationToken: tokens.createInvitation(users['5']), newPassword
    });
    expect(result.status).toBe(400);
    expect(db.users.update).not.toHaveBeenCalled();
});

test('registration uses a single transaction for user, profile, terna and details', async () => {
    const transaction = { id: 'test-transaction' };
    db.sequelizeInstance.transaction.mockImplementation(callback => callback(transaction));
    db.facultad.findByPk.mockResolvedValue({ facultadId: 'ING' });
    db.docente.findAll.mockResolvedValue([{ docenteId: '10' }, { docenteId: '11' }, { docenteId: '12' }]);
    db.terna.create.mockResolvedValue({ ternaId: 25 });
    const result = await request('POST', '/user/register', {
        accountType: 'alumno',
        profile: { alumnoId: '6', nombre: 'Alumno', email: 'alumno@example.com', facultadId: 'ING', telefono: '50499999999' },
        detalleTernas: [{ docenteId: '10', rol: 'coordina' }, { docenteId: '11', rol: 'estilo' }, { docenteId: '12', rol: 'tecnico' }]
    }, '1');
    expect(result.status).toBe(201);
    expect(result.body.ternaId).toBe(25);
    for (const create of [db.users.create, db.alumno.create, db.terna.create, db.detalleTerna.bulkCreate]) {
        expect(create).toHaveBeenCalledWith(expect.anything(), { transaction });
    }
});

test('registration does not return a successful account or invitation after a detail failure', async () => {
    db.sequelizeInstance.transaction.mockImplementation(callback => callback({}));
    db.facultad.findByPk.mockResolvedValue({});
    db.docente.findAll.mockResolvedValue([{}, {}, {}]);
    db.terna.create.mockResolvedValue({ ternaId: 25 });
    db.detalleTerna.bulkCreate.mockRejectedValue(new Error('database failed'));
    const result = await request('POST', '/user/register', {
        accountType: 'alumno',
        profile: { alumnoId: '6', nombre: 'Alumno', email: 'alumno@example.com', facultadId: 'ING', telefono: '50499999999' },
        detalleTernas: [{ docenteId: '10', rol: 'coordina' }, { docenteId: '11', rol: 'estilo' }, { docenteId: '12', rol: 'tecnico' }]
    }, '1');
    expect(result.status).toBe(500);
    expect(result.body.invitationToken).toBeUndefined();
});

// Integración HTTP del ciclo nuevo: Express aislado, ORM sintético y autenticación existente.
test('practice cycle read is scoped to the authenticated student and keeps missing defense explicit', async () => {
    const terna = { ternaId: 1, alumnoId: '3', defensa: null };
    db.terna.findByPk.mockResolvedValue(terna); db.terna.findAll.mockResolvedValue([terna]);
    db.file.findAll.mockResolvedValue([]); db.defensaSolicitud.findAll.mockResolvedValue([]);
    const own = await request('GET', '/ternas/1/ciclo', undefined, '3');
    expect(own.status).toBe(200); expect(own.body).toMatchObject({ ternaId: 1, solicitudes: [], puedeEditar: false, puedeSolicitar: false });
    expect((await request('GET', '/ternas/1/ciclo', undefined, '4')).status).toBe(403);
});

test('practice date route retains administrative responsibility and validates dates before persistence', async () => {
    const body = { fecha_inicio: '2099-05-01', fecha_final: '2099-04-01', iniciada: false };
    expect((await request('PUT', '/ternas/1/practica', body, '2')).status).toBe(403);
    expect((await request('PUT', '/ternas/1/practica', body, '1')).status).toBe(400);
});

test('defense response route rejects invalid request identity and forged student confirmations', async () => {
    const body = { solicitudId: 'invalid', aceptar: true };
    expect((await request('POST', '/ternas/defensa/responder', body, '2')).status).toBe(400);
    expect((await request('POST', '/ternas/defensa/responder', body, '3')).status).toBe(403);
    expect(db.defensaSolicitud.findByPk).not.toHaveBeenCalled();
});
