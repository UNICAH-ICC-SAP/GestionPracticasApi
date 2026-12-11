'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    practica: { findAll: jest.fn() }, defensaSolicitud: { findAll: jest.fn() },
    periodos: { findAll: jest.fn() },
    terna: { findAll: jest.fn() },
    detalleTerna: { findAll: jest.fn() },
    docente: { findAll: jest.fn() },
    file: { findAll: jest.fn() },
    users: { findByPk: jest.fn() },
    permissions: { findOne: jest.fn() },
    userPermission: { findOne: jest.fn() },
    rolePermission: { findOne: jest.fn() }
}));

const express = require('express');
const db = require('../app/config/db');
const dashboard = require('../app/services/dashboardService');
const tokens = require('../app/services/tokenService');
const now = new Date('2026-11-17T18:00:00Z');
const admin = { userId: '1', roleId: 1, pass: 'test-password-hash' };
const teacher = { userId: '9599', roleId: 2, pass: 'test-password-hash' };
const student = { userId: '0801199125021', roleId: 3, pass: 'test-password-hash' };
const period = { id_periodo: 'III-2026', fecha_inicio: '2026-09-01', fecha_final: '2026-12-19' };
let server;
let baseUrl;
let originalSecret;

test('administrative reminders are derived from current versions and disappear after correction and approval', async () => {
    db.terna.findAll.mockResolvedValue([terna(12, 2)]);
    const documents = [1, 2, 3, 4, 5, 7, 8].map(type => ({ archivoId: type, userId: '12', fileTypeId: type,
        status: 'UPLOADED', fileStatus: 'DELIVERED' }));
    documents.find(row => row.fileTypeId === 1).fileStatus = 'PENDING';
    documents.find(row => row.fileTypeId === 8).fileStatus = 'CHANGE_REQUESTED';
    db.file.findAll.mockResolvedValue([...documents, file(12, 'defensa')]);
    const first = (await dashboard.getResumen(admin, now)).documentacion;
    expect(first).toMatchObject({ inicialesPendientes: 1, enRevision: 1, cambiosSolicitados: 1, monografiasAprobadas: 1,
        recordatorios: [{ ternaId: 12, pendientes: [], enRevision: [1], cambios: [8] }] });
    documents.forEach(row => { row.fileStatus = 'DELIVERED'; });
    const next = (await dashboard.getResumen(admin, now)).documentacion;
    expect(next).toMatchObject({ inicialesPendientes: 0, enRevision: 0, cambiosSolicitados: 0, recordatorios: [] });
});

test('administrative reminders do not attribute the same student files to ambiguous processes', async () => {
    db.terna.findAll.mockResolvedValue([terna(12, 2), { ...terna(13, 2), alumnoId: '12' }]);
    db.file.findAll.mockResolvedValue([file(12, 'defensa')]);
    expect((await dashboard.getResumen(admin, now)).documentacion).toMatchObject({ asociacionesAmbiguas: 2,
        monografiasAprobadas: 0, recordatorios: [] });
});

beforeAll(async () => {
    originalSecret = process.env.SECRET_TOKEN;
    process.env.SECRET_TOKEN = 'dashboard-tests-only';
    const app = express();
    app.use('/api/dashboard', require('../app/routes/dashboardRoutes'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    if (originalSecret === undefined) delete process.env.SECRET_TOKEN;
    else process.env.SECRET_TOKEN = originalSecret;
});

beforeEach(() => {
    jest.resetAllMocks();
    db.practica.findAll.mockResolvedValue([]); db.defensaSolicitud.findAll.mockResolvedValue([]);
    db.periodos.findAll.mockResolvedValue([period]);
    db.terna.findAll.mockResolvedValue([]);
    db.detalleTerna.findAll.mockResolvedValue([]);
    db.docente.findAll.mockResolvedValue([]);
    db.file.findAll.mockResolvedValue([]);
    db.users.findByPk.mockImplementation(async id => [admin, teacher, student].find(user => user.userId === id));
    db.permissions.findOne.mockResolvedValue({ permissionId: 1 });
    db.userPermission.findOne.mockResolvedValue(null);
    db.rolePermission.findOne.mockResolvedValue({ permissionId: 1 });
});

function terna(id, state) {
    return { ternaId: id, alumnoId: String(id), idEstadoTerna: state, defensa: null };
}

function file(id, stage, changes = {}) {
    return { archivoId: id, userId: String(id), fileTypeId: 6, status: 'UPLOADED',
        fileStatus: stage === 'defensa' ? 'DELIVERED' : 'PENDING', revision: { etapa: stage }, ...changes };
}

async function request(user, query = '', path = '/resumen') {
    const response = await fetch(`${baseUrl}/api/dashboard${path}${query}`, {
        headers: user ? { Authorization: `Bearer ${tokens.createToken(user)}` } : {}
    });
    return { status: response.status, body: await response.json() };
}

test('counts each terna once and separates approved defenses from the review stages', async () => {
    db.terna.findAll.mockResolvedValue([terna(1, 1), terna(2, 2), ...[3, 4, 5, 6, 7, 8].map(id => terna(id, 3)), terna(9, 4), terna(10, 5)]);
    db.file.findAll.mockResolvedValue([file(7, 'estilo', { fileStatus: 'CHANGE_REQUESTED' }), file(6, 'coordina'), file(5, 'estilo'), file(4, 'tecnico'), file(3, 'defensa')]);
    const result = await dashboard.getResumen(admin, now);
    expect(result.indicadores).toEqual({ total: 10, activas: 8, enCurso: 1, disponiblesDefensa: 1,
        enRevisionMonografia: 5, defensasAgendadas: 1, finalizadas: 1, inactivas: 1 });
    expect(result.revision).toEqual({ tecnico: 1, estilo: 1, coordina: 1, cambiosSolicitados: 1, sinEntrega: 1, porValidar: 0 });
    expect(Object.values(result.revision).reduce((sum, value) => sum + value, 0)).toBe(result.indicadores.enRevisionMonografia);
    expect(result).toMatchObject({ alcance: 'general', periodo: { ...period, estado: 'VIGENTE' }, actualizadoEn: now.toISOString() });
});

test('a pending replacement cannot reuse approval of an older monograph', async () => {
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    db.file.findAll.mockResolvedValue([file(3, 'estilo', { archivoId: 9, status: 'PENDING' }), file(3, 'defensa', { archivoId: 8 })]);
    const result = await dashboard.getResumen(admin, now);
    expect(result.indicadores).toMatchObject({ disponiblesDefensa: 0, enRevisionMonografia: 1 });
    expect(result.revision.sinEntrega).toBe(1);
    expect(db.file.findAll).toHaveBeenCalledWith(expect.objectContaining({ order: [['archivoId', 'DESC']] }));
});

test('legacy delivered files start at technical review and do not invent approvals', async () => {
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    db.file.findAll.mockResolvedValue([file(3, 'defensa', { revision: null })]);
    const result = await dashboard.getResumen(admin, now);
    expect(result.indicadores.disponiblesDefensa).toBe(0);
    expect(result.revision.tecnico).toBe(1);
});

test('scheduled defenses are not counted again as available and administrative tracking still reads documents', async () => {
    db.terna.findAll.mockResolvedValue([{ ...terna(3, 4), defensa: { fecha: '2026-11-20' } }]);
    const result = await dashboard.getResumen(admin, now);
    expect(result.indicadores).toMatchObject({ activas: 1, defensasAgendadas: 1, disponiblesDefensa: 0, enRevisionMonografia: 0 });
    expect(db.file.findAll).toHaveBeenCalledTimes(1);
});

test.each(['2026-11-17T06:00:00Z', '2026-11-18T05:59:59Z'])('period dates are inclusive and use the day in Honduras at %s', async instant => {
    db.periodos.findAll.mockResolvedValue([
        { id_periodo: 'NEXT', fecha_inicio: '2026-11-18', fecha_final: '2026-12-19' },
        { id_periodo: 'TODAY', fecha_inicio: new Date('2026-11-17T00:00:00Z'), fecha_final: new Date('2026-11-17T00:00:00Z') }
    ]);
    expect((await dashboard.getResumen(admin, new Date(instant))).periodo).toEqual({
        id_periodo: 'TODAY', fecha_inicio: '2026-11-17', fecha_final: '2026-11-17', estado: 'VIGENTE'
    });
});

test('between periods shows the nearest upcoming period and then the last completed one', async () => {
    const future = { id_periodo: 'I-2027', fecha_inicio: '2027-01-10', fecha_final: '2027-04-10' };
    db.periodos.findAll.mockResolvedValue([period, future, { id_periodo: 'II-2027', fecha_inicio: '2027-05-10', fecha_final: '2027-08-10' }]);
    expect((await dashboard.getResumen(admin, new Date('2026-12-25T18:00:00Z'))).periodo).toMatchObject({ ...future, estado: 'PROXIMO' });
    db.periodos.findAll.mockResolvedValue([period, future]);
    expect((await dashboard.getResumen(admin, new Date('2027-04-20T18:00:00Z'))).periodo).toMatchObject({ ...future, estado: 'FINALIZADO' });
});

test('no registered periods or ternas returns an explicit empty report', async () => {
    db.periodos.findAll.mockResolvedValue([]);
    const result = await dashboard.getResumen(admin, now);
    expect(result.periodo).toBeNull();
    expect(Object.values(result.indicadores).every(value => value === 0)).toBe(true);
    expect(db.file.findAll).not.toHaveBeenCalled();
});

test.each([teacher, student])('the general report service rejects role $roleId before reading statistics', async user => {
    await expect(dashboard.getResumen(user, now)).rejects.toMatchObject({ status: 403 });
    expect(db.periodos.findAll).not.toHaveBeenCalled();
    expect(db.terna.findAll).not.toHaveBeenCalled();
    expect(db.file.findAll).not.toHaveBeenCalled();
});

test.each([teacher, student])('the API rejects role $roleId even with VIEW_HOME and forged admin parameters', async user => {
    const result = await request(user, '?userId=1&roleId=1&alumnoId=other');
    expect(result.status).toBe(403);
    expect(db.periodos.findAll).not.toHaveBeenCalled();
    expect(db.terna.findAll).not.toHaveBeenCalled();
});

test('an administrator can retrieve the general report without client filters changing its scope', async () => {
    const result = await request(admin, '?alumnoId=other');
    expect(result.status).toBe(200);
    expect(result.body.alcance).toBe('general');
    expect(db.terna.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
});

test('the dashboard requires authentication and respects an explicit denied home permission', async () => {
    expect((await request()).status).toBe(401);
    db.userPermission.findOne.mockResolvedValue({ type: 'DENY' });
    expect((await request(admin)).status).toBe(403);
    expect(db.terna.findAll).not.toHaveBeenCalled();
});

test('database failures are reported without exposing SQL or internal details', async () => {
    db.terna.findAll.mockRejectedValue(new Error('private SQL details'));
    expect(await request(admin)).toEqual({ status: 500, body: { message: 'No se pudo obtener el informe estadístico.' } });
});

test('unknown roles cannot request global statistics', async () => {
    await expect(dashboard.getResumen({ userId: '4', roleId: 4 }, now)).rejects.toMatchObject({ status: 403 });
    expect(db.terna.findAll).not.toHaveBeenCalled();
});

test('teacher totals are grouped by assigned role and pending reviews only include the current turn', async () => {
    const assignments = [
        [1, 'coordina'], [2, 'coordina'], [3, 'estilo'], [4, 'tecnico'], [4, 'tecnico'],
        [5, 'estilo'], [6, 'coordina'], [7, 'tecnico'], [8, 'coordina'], [9, 'tecnico'], [10, 'tecnico'], [11, 'estilo']
    ].map(([ternaId, rol]) => ({ ternaId, rol }));
    db.detalleTerna.findAll.mockResolvedValue(assignments);
    db.terna.findAll.mockResolvedValue([
        terna(1, 2), ...[2, 3, 4, 5, 6, 9, 10].map(id => terna(id, 3)), terna(7, 4), terna(8, 5), terna(11, 1)
    ]);
    db.file.findAll.mockResolvedValue([
        file(10, 'tecnico', { status: 'PENDING' }), file(9, 'tecnico', { revision: null, fileStatus: 'DELIVERED' }),
        file(6, 'defensa'), file(5, 'estilo', { fileStatus: 'CHANGE_REQUESTED' }),
        file(4, 'tecnico'), file(3, 'tecnico'), file(2, 'coordina')
    ]);
    const result = await dashboard.getResumenDocente(teacher, now);
    expect(result).toMatchObject({ alcance: 'docente', indicadores: { total: 11, activas: 9, enCurso: 1,
        enRevisionMonografia: 6, disponiblesDefensa: 1, defensasAgendadas: 1 }, docente: {
        monografiasPendientes: 3,
        roles: [
            { rol: 'coordina', total: 4, enCurso: 1, enRevisionMonografia: 1, disponiblesDefensa: 1, monografiasPendientes: 1 },
            { rol: 'estilo', total: 3, enCurso: 0, enRevisionMonografia: 2, disponiblesDefensa: 0, monografiasPendientes: 0 },
            { rol: 'tecnico', total: 4, enCurso: 0, enRevisionMonografia: 3, disponiblesDefensa: 0, monografiasPendientes: 2 }
        ]
    } });
    expect(db.detalleTerna.findAll).toHaveBeenCalledWith({ where: { docenteId: teacher.userId }, attributes: ['ternaId', 'rol'], raw: true });
    expect(db.terna.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: {
        ternaId: { [db.Sequelize.Op.in]: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] }
    } }));
});

test('a teacher with no assignments receives zero totals and an empty database scope', async () => {
    const result = await dashboard.getResumenDocente(teacher, now);
    expect(result.docente.monografiasPendientes).toBe(0);
    expect(result.docente.roles).toHaveLength(3);
    expect(result.docente.roles.every(row => row.total === 0 && row.monografiasPendientes === 0)).toBe(true);
    expect(db.terna.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { ternaId: { [db.Sequelize.Op.in]: [] } } }));
    expect(db.file.findAll).not.toHaveBeenCalled();
});

test('pending reviews follow resubmissions, approvals and change requests without counting another reviewer turn', async () => {
    db.detalleTerna.findAll.mockResolvedValue([{ ternaId: 3, rol: 'estilo' }]);
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    for (const [document, expected] of [
        [file(3, 'tecnico'), 0],
        [file(3, 'estilo'), 1],
        [file(3, 'estilo', { fileStatus: 'CHANGE_REQUESTED' }), 0],
        [file(3, 'estilo', { revision: { etapa: 'estilo', esperandoCambios: true } }), 0],
        [file(3, 'estilo', { status: 'PENDING' }), 0],
        [file(3, 'estilo'), 1],
        [file(3, 'coordina'), 0],
        [file(3, 'defensa'), 0]
    ]) {
        db.file.findAll.mockResolvedValue([document]);
        const result = await dashboard.getResumenDocente(teacher, now);
        expect(result.docente.monografiasPendientes).toBe(expected);
        expect(result.docente.roles.find(row => row.rol === 'estilo').monografiasPendientes).toBe(expected);
    }
});

test('a teacher pending count never falls back to an older uploaded file', async () => {
    db.detalleTerna.findAll.mockResolvedValue([{ ternaId: 3, rol: 'tecnico' }]);
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    db.file.findAll.mockResolvedValue([file(3, 'tecnico', { archivoId: 10, status: 'FAILED' }), file(3, 'tecnico')]);
    expect((await dashboard.getResumenDocente(teacher, now)).docente.monografiasPendientes).toBe(0);
});

test('teacher API ignores a forged teacher identifier and cannot return the general report', async () => {
    db.detalleTerna.findAll.mockResolvedValue([{ ternaId: 3, rol: 'tecnico' }]);
    db.terna.findAll.mockResolvedValue([terna(3, 2)]);
    const result = await request(teacher, '?docenteId=other&userId=1&roleId=1', '/docente');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ alcance: 'docente', indicadores: { total: 1 } });
    expect(db.detalleTerna.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { docenteId: '9599' } }));
    expect((await request(teacher)).status).toBe(403);
});

test.each([admin, student, { userId: '4', roleId: 4 }])('the teacher service rejects role $roleId before querying assignments', async user => {
    await expect(dashboard.getResumenDocente(user, now)).rejects.toMatchObject({ status: 403 });
    expect(db.detalleTerna.findAll.mock.calls.some(([options]) => options.where?.rol)).toBe(false);
    expect(db.periodos.findAll).not.toHaveBeenCalled();
    expect(db.terna.findAll).not.toHaveBeenCalled();
});

test('teacher API requires a teacher session and respects denied home permission', async () => {
    expect((await request(undefined, '', '/docente')).status).toBe(401);
    expect((await request(student, '', '/docente')).status).toBe(403);
    expect((await request(admin, '', '/docente')).status).toBe(403);
    db.userPermission.findOne.mockResolvedValue({ type: 'DENY' });
    expect((await request(teacher, '', '/docente')).status).toBe(403);
    expect(db.detalleTerna.findAll.mock.calls.some(([options]) => options.where?.rol)).toBe(false);
});

test('student documents separate sent, approved, corrections and documents delivered by teachers', async () => {
    db.file.findAll.mockResolvedValue([
        file(8, 'tecnico', { archivoId: 18, fileTypeId: 8, status: 'PENDING', fileStatus: 'DELIVERED' }),
        file(7, 'tecnico', { archivoId: 17, fileTypeId: 7, fileStatus: 'DELIVERED' }),
        file(6, 'tecnico', { archivoId: 16, revision: null, fileStatus: 'DELIVERED' }),
        file(4, 'tecnico', { archivoId: 14, fileTypeId: 4, status: 'FAILED' }),
        file(3, 'tecnico', { archivoId: 13, fileTypeId: 3, fileStatus: 'CHANGE_REQUESTED' }),
        file(2, 'tecnico', { archivoId: 12, fileTypeId: 2, fileStatus: 'DELIVERED' }),
        file(1, 'tecnico', { archivoId: 11, fileTypeId: 1 }),
        file(4, 'tecnico', { archivoId: 4, fileTypeId: 4, fileStatus: 'DELIVERED' })
    ]);
    const result = await dashboard.getResumenAlumno(student, now);
    expect(result.alumno.documentos).toMatchObject({ total: 8, pendientes: 4, enviados: 4, aprobados: 2,
        enRevision: 2, cambiosSolicitados: 1, pendientesAlumno: 4, pendientesDocente: 1 });
    expect(result.alumno.documentos.detalle).toEqual([
        { fileTypeId: 1, responsable: 'alumno', estado: 'EN_REVISION' },
        { fileTypeId: 2, responsable: 'alumno', estado: 'APROBADO' },
        { fileTypeId: 3, responsable: 'alumno', estado: 'CAMBIOS_SOLICITADOS' },
        { fileTypeId: 4, responsable: 'alumno', estado: 'PENDIENTE' },
        { fileTypeId: 5, responsable: 'alumno', estado: 'PENDIENTE' },
        { fileTypeId: 6, responsable: 'alumno', estado: 'EN_REVISION' },
        { fileTypeId: 7, responsable: 'alumno', responsableAlternativo: 'coordinador', estado: 'APROBADO' },
        { fileTypeId: 8, responsable: 'alumno', responsableAlternativo: 'coordinador', estado: 'PENDIENTE' }
    ]);
    expect(result.alumno.documentos.pendientes + result.alumno.documentos.enviados).toBe(8);
    expect(result.alumno.supervision.realizada).toBeNull();
});

test('the current student reviewer is resolved from the current terna role and historical comments remain historical', async () => {
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    db.file.findAll.mockResolvedValue([file(3, 'estilo', { revision: { etapa: 'estilo', esperandoCambios: false, historial: [
        { accion: 'cambios', etapa: 'tecnico', usuario: '10', comentario: 'Corregir referencias.', fecha: now.toISOString() },
        { accion: 'entrega', etapa: 'tecnico', usuario: student.userId, fecha: now.toISOString() },
        { accion: 'aprobacion', etapa: 'tecnico', usuario: '10', comentario: '', fecha: now.toISOString() }
    ] } })]);
    db.detalleTerna.findAll.mockResolvedValue([{ docenteId: '20', rol: 'estilo' }]);
    db.docente.findAll.mockResolvedValue([{ docenteId: '10', nombre: 'Revisor técnico' }, { docenteId: '20', nombre: 'Revisora de estilos' }]);
    const result = await dashboard.getResumenAlumno(student, now);
    expect(result.alumno.monografia).toMatchObject({ estado: 'EN_REVISION', etapa: 'estilo', tieneObservaciones: true,
        tieneCambiosPendientes: false, revisorActual: { docenteId: '20', nombre: 'Revisora de estilos', rol: 'estilo' },
        observaciones: [{ comentario: 'Corregir referencias.', nombre: 'Revisor técnico', pendiente: false }]
    });
    expect(db.detalleTerna.findAll).toHaveBeenCalledWith({ where: { ternaId: 3, rol: 'estilo' }, attributes: ['docenteId', 'rol'], raw: true });
});

test.each(['UPLOADED', 'PENDING', 'FAILED'])('student corrections remain outstanding while the replacement is %s', async status => {
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    db.file.findAll.mockResolvedValue([file(3, 'estilo', { status, fileStatus: 'CHANGE_REQUESTED', revision: {
        etapa: 'estilo', esperandoCambios: true, historial: [
            { accion: 'cambios', etapa: 'tecnico', usuario: '10', comentario: 'Observación anterior.' },
            { accion: 'entrega', etapa: 'tecnico', usuario: student.userId },
            { accion: 'cambios', etapa: 'estilo', usuario: '20', comentario: 'Corregir formato.' }
        ]
    } })]);
    db.detalleTerna.findAll.mockResolvedValue([{ docenteId: '20', rol: 'estilo' }]);
    const result = await dashboard.getResumenAlumno(student, now);
    expect(result.alumno.monografia).toMatchObject({ estado: status === 'UPLOADED' ? 'CAMBIOS_SOLICITADOS' : 'PENDIENTE_ENTREGA',
        tieneCambiosPendientes: true, observaciones: [
            { comentario: 'Observación anterior.', pendiente: false }, { comentario: 'Corregir formato.', pendiente: true }
        ] });
});

test('an approved student monograph has no current reviewer and does not imply a completed supervision', async () => {
    db.terna.findAll.mockResolvedValue([terna(3, 3)]);
    db.file.findAll.mockResolvedValue([file(3, 'defensa'),
        file(7, 'tecnico', { fileTypeId: 7, fileStatus: 'DELIVERED' }),
        file(8, 'tecnico', { fileTypeId: 8, fileStatus: 'DELIVERED' })]);
    const result = await dashboard.getResumenAlumno(student, now);
    expect(result.alumno.monografia).toMatchObject({ estado: 'APROBADA_DEFENSA', revisorActual: null, tieneCambiosPendientes: false });
    expect(result.alumno.supervision).toEqual({ realizada: null, fecha: null });
    expect(db.detalleTerna.findAll.mock.calls.some(([options]) => options.where?.rol)).toBe(false);
});

test('ambiguous student ternas do not select or expose the wrong reviewer', async () => {
    db.terna.findAll.mockResolvedValue([terna(4, 3), terna(3, 2)]);
    db.file.findAll.mockResolvedValue([file(3, 'tecnico')]);
    const result = await dashboard.getResumenAlumno(student, now);
    expect(result.alumno.monografia).toMatchObject({ estado: 'TERNA_AMBIGUA', ternaId: null, revisorActual: null });
    expect(db.detalleTerna.findAll.mock.calls.some(([options]) => options.where?.rol)).toBe(false);
});

test('a student without files or ternas sees eight pending documents and explicit missing records', async () => {
    const result = await dashboard.getResumenAlumno(student, now);
    expect(result.alumno.documentos).toMatchObject({ pendientes: 8, pendientesAlumno: 8, pendientesDocente: 2, enviados: 0, aprobados: 0 });
    expect(result.alumno.monografia).toMatchObject({ estado: 'SIN_TERNA', tieneObservaciones: false, revisorActual: null });
    expect(db.docente.findAll).not.toHaveBeenCalled();
});

test('student API reads only the authenticated student and ignores forged owner or terna identifiers', async () => {
    const result = await request(student, '?userId=other&alumnoId=other&ternaId=99', '/alumno');
    expect(result.status).toBe(200);
    expect(result.body.alcance).toBe('alumno');
    expect(result.body).not.toHaveProperty('indicadores');
    expect(db.terna.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { alumnoId: student.userId } }));
    expect(db.file.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: {
        userId: student.userId, fileTypeId: { [db.Sequelize.Op.in]: [1, 2, 3, 4, 5, 6, 7, 8] }
    } }));
});

test.each([admin, teacher, { userId: '4', roleId: 4 }])('the student service rejects role $roleId before reading personal records', async user => {
    await expect(dashboard.getResumenAlumno(user, now)).rejects.toMatchObject({ status: 403 });
    expect(db.terna.findAll).not.toHaveBeenCalled();
    expect(db.file.findAll).not.toHaveBeenCalled();
});

test('student API requires a student session and respects denied dashboard access', async () => {
    expect((await request(undefined, '', '/alumno')).status).toBe(401);
    expect((await request(admin, '', '/alumno')).status).toBe(403);
    expect((await request(teacher, '', '/alumno')).status).toBe(403);
    db.userPermission.findOne.mockResolvedValue({ type: 'DENY' });
    expect((await request(student, '', '/alumno')).status).toBe(403);
    expect(db.file.findAll).not.toHaveBeenCalled();
});
