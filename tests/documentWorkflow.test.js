'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    practica: { findByPk: jest.fn() },
    terna: { findAll: jest.fn() }, detalleTerna: { findOne: jest.fn() }
}));
jest.mock('../app/services/accessService', () => ({ canAccessStudent: jest.fn() }));
const db = require('../app/config/db');
const { canAccessStudent } = require('../app/services/accessService');
const workflow = require('../app/services/documentWorkflowService');
const defense = require('../app/services/defensaService');
const student = { userId: '0801199125021', roleId: 3 };
const technical = { userId: '5722', roleId: 2 };
const style = { userId: '6408', roleId: 2 };
const coordinator = { userId: '9599', roleId: 2 };
const transaction = { LOCK: { UPDATE: 'UPDATE' } };
let terna;
let file;

beforeEach(() => {
    jest.resetAllMocks();
    db.practica.findByPk.mockResolvedValue({ fecha_inicio: '2000-01-01', fecha_final: '2000-03-01', estado: 'INICIADA' });
    canAccessStudent.mockResolvedValue(true);
    terna = { ternaId: 1, alumnoId: student.userId, idEstadoTerna: 2, update: jest.fn() };
    file = { userId: student.userId, fileTypeId: 6, storedName: 'version-1.pdf', status: 'PENDING', fileStatus: 'PENDING' };
    db.terna.findAll.mockResolvedValue([terna]);
    const roles = { 5722: 'tecnico', 6408: 'estilo', 9599: 'coordina' };
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => roles[where.docenteId] === where.rol ? where : null);
});

function reviewBody(fileStatus, extra = {}) {
    return { fileStatus, version: file.storedName, etapa: file.revision?.etapa || 'tecnico', ...extra };
}

test('students can submit all seven administrative types for approval', async () => {
    for (const type of [1, 2, 3, 4, 5, 7, 8]) {
        await expect(workflow.uploadAccess(student, student.userId, type)).resolves.toBeUndefined();
    }
    const result = await workflow.transition(student, { ...file, fileTypeId: 1 }, { status: 'UPLOADED', fileStatus: 'DELIVERED' }, transaction);
    expect(result.fileStatus).toBe('PENDING');
});

test.each([7, 8])('only the actual coordinator can submit type %i, always for administrative review', async type => {
    await expect(workflow.uploadAccess(technical, student.userId, type)).rejects.toMatchObject({ status: 403 });
    await expect(workflow.uploadAccess(style, student.userId, type)).rejects.toMatchObject({ status: 403 });
    const result = await workflow.transition(coordinator, { ...file, fileTypeId: type }, { status: 'UPLOADED' }, transaction);
    expect(result).toMatchObject({ status: 'UPLOADED', fileStatus: 'PENDING', revision: {
        historial: [{ accion: 'entrega', usuario: coordinator.userId, rol: 2, version: file.storedName }]
    } });
});

test('teachers cannot upload student documents or monographs', async () => {
    for (const type of [1, 2, 3, 4, 5, 6]) {
        await expect(workflow.uploadAccess(technical, student.userId, type)).rejects.toMatchObject({ status: 403 });
    }
});

test('monograph advances technical then style then coordinator, and only then defense', async () => {
    Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
    expect(file.revision.etapa).toBe('tecnico');
    expect(terna.update).toHaveBeenCalledWith({ idEstadoTerna: 3 }, { transaction });
    await expect(workflow.transition(coordinator, file, reviewBody('DELIVERED'), transaction)).rejects.toMatchObject({ status: 403 });
    for (const [actor, next] of [[technical, 'estilo'], [style, 'coordina'], [coordinator, 'defensa']]) {
        Object.assign(file, await workflow.transition(actor, file, reviewBody('DELIVERED'), transaction));
        expect(file.revision.etapa).toBe(next);
        expect(file.fileStatus).toBe(next === 'defensa' ? 'DELIVERED' : 'PENDING');
    }
    expect(file.revision.historial.map(row => row.accion)).toEqual(['entrega', 'aprobacion', 'aprobacion', 'aprobacion']);
});

test('a change request resumes at the same reviewer after a new student upload', async () => {
    file.status = 'UPLOADED';
    file.revision = { etapa: 'estilo', historial: [] };
    Object.assign(file, await workflow.transition(style, file, reviewBody('CHANGE_REQUESTED', { comentario: 'Corregir referencias.' }), transaction));
    expect(file.fileStatus).toBe('CHANGE_REQUESTED');
    file.status = 'PENDING';
    file.storedName = 'version-2.pdf';
    Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
    expect(file.revision.etapa).toBe('estilo');
    expect(file.fileStatus).toBe('PENDING');
    await expect(workflow.transition(style, file, reviewBody('DELIVERED', { version: 'version-1.pdf' }), transaction)).rejects.toMatchObject({ status: 409 });
});

test('students cannot approve their submission and reviewers must state requested changes', async () => {
    file.status = 'UPLOADED';
    await expect(workflow.transition(student, file, { fileStatus: 'DELIVERED' }, transaction)).rejects.toMatchObject({ status: 403 });
    await expect(workflow.transition(technical, file, reviewBody('CHANGE_REQUESTED'), transaction)).rejects.toMatchObject({ status: 400 });
});

test('approved monographs cannot be replaced or silently restart their reviews', async () => {
    file.revision = { etapa: 'defensa', historial: [] };
    await expect(workflow.uploadAccess(student, student.userId, 6, file, transaction)).rejects.toMatchObject({ status: 409 });
});

test('legacy uploaded monographs start technical review without assuming historical approvals', async () => {
    file.status = 'UPLOADED';
    file.fileStatus = 'DELIVERED';
    expect(workflow.reviewStatus(file)).toBe('PENDING');
    const result = await workflow.transition(technical, file, reviewBody('DELIVERED'), transaction);
    expect(result.revision.etapa).toBe('estilo');
    expect(result.fileStatus).toBe('PENDING');
});

test('every reviewer can request repeated corrections but approves their stage only once', async () => {
    Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
    for (const [actor, etapa, next] of [[technical, 'tecnico', 'estilo'], [style, 'estilo', 'coordina'], [coordinator, 'coordina', 'defensa']]) {
        for (let intento = 1; intento <= 4; intento++) {
            const version = file.storedName;
            Object.assign(file, await workflow.transition(actor, file, reviewBody('CHANGE_REQUESTED', { comentario: `Corrección ${intento}` }), transaction));
            expect(file.revision.etapa).toBe(etapa);
            expect(file.revision.esperandoCambios).toBe(true);
            await expect(workflow.transition(actor, file, reviewBody('DELIVERED'), transaction)).rejects.toMatchObject({ status: 409 });
            await expect(workflow.uploadAccess(student, student.userId, 6, file, transaction)).resolves.toBeUndefined();
            file.status = 'PENDING';
            file.storedName = `${etapa}-${intento}.pdf`;
            Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
            expect(file.revision.etapa).toBe(etapa);
            expect(file.revision.esperandoCambios).toBe(false);
            await expect(workflow.transition(actor, file, reviewBody('DELIVERED', { version }), transaction)).rejects.toMatchObject({ status: 409 });
        }
        const body = reviewBody('DELIVERED');
        Object.assign(file, await workflow.transition(actor, file, body, transaction));
        expect(file.revision.etapa).toBe(next);
        await expect(workflow.transition(actor, file, body, transaction)).rejects.toMatchObject({ status: next === 'defensa' ? 409 : 403 });
    }
    const approvals = file.revision.historial.filter(item => item.accion === 'aprobacion');
    expect(approvals.map(item => item.etapa)).toEqual(['tecnico', 'estilo', 'coordina']);
    expect(file.revision.historial.filter(item => item.accion === 'cambios')).toHaveLength(12);
    expect(file.fileStatus).toBe('DELIVERED');
    await expect(workflow.uploadAccess(student, student.userId, 6, file, transaction)).rejects.toMatchObject({ status: 409 });
});

test('a repeated approval cannot approve two roles assigned to the same teacher', async () => {
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => where);
    Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
    const body = reviewBody('DELIVERED');
    Object.assign(file, await workflow.transition(technical, file, body, transaction));
    await expect(workflow.transition(technical, file, body, transaction)).rejects.toMatchObject({ status: 409 });
    expect(file.revision.etapa).toBe('estilo');
    expect(file.revision.historial.filter(item => item.accion === 'aprobacion')).toHaveLength(1);
});

test('review and correction start dates follow handoffs and are kept for each completed turn', async () => {
    jest.useFakeTimers();
    try {
        const at = hour => `2026-11-18T${hour}:00:00.000Z`;
        jest.setSystemTime(new Date(at('08')));
        Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
        expect(file.revision.fechaInicioRevision).toBe(at('08'));
        expect(file.revision.fechaInicioAlumno).toBeNull();
        jest.setSystemTime(new Date(at('09')));
        Object.assign(file, await workflow.transition(technical, file, reviewBody('CHANGE_REQUESTED', { comentario: 'Corregir objetivos.' }), transaction));
        expect(file.revision.fechaInicioRevision).toBeNull();
        expect(file.revision.fechaInicioAlumno).toBe(at('09'));
        expect(file.revision.historial[1]).toMatchObject({ fechaInicio: at('08'), fecha: at('09') });
        jest.setSystemTime(new Date(at('10')));
        file.status = 'PENDING';
        file.storedName = 'version-2.pdf';
        Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
        expect(file.revision.historial[2]).toMatchObject({ fechaInicio: at('09'), fecha: at('10') });
        expect(file.revision.fechaInicioRevision).toBe(at('10'));
        for (const [actor, hour] of [[technical, '11'], [style, '12'], [coordinator, '13']]) {
            jest.setSystemTime(new Date(at(hour)));
            const inicio = file.revision.fechaInicioRevision;
            Object.assign(file, await workflow.transition(actor, file, reviewBody('DELIVERED'), transaction));
            expect(file.revision.historial.at(-1)).toMatchObject({ fechaInicio: inicio, fecha: at(hour) });
            expect(file.revision.fechaInicioRevision).toBe(actor === coordinator ? null : at(hour));
        }
        expect(workflow.revisionOf(file)).toEqual(file.revision);
    } finally { jest.useRealTimers(); }
});

test('legacy history supplies real start dates without inventing unknown dates or changing stored data', () => {
    const revision = { etapa: 'estilo', historial: [
        { accion: 'entrega', etapa: 'tecnico', usuario: student.userId, fecha: '2026-11-17T10:00:00.000Z' },
        { accion: 'cambios', etapa: 'tecnico', usuario: technical.userId, fecha: '2026-11-17T11:00:00.000Z' },
        { accion: 'entrega', etapa: 'tecnico', usuario: student.userId, fecha: '2026-11-17T12:00:00.000Z' },
        { accion: 'aprobacion', etapa: 'tecnico', usuario: technical.userId, fecha: '2026-11-17T13:00:00.000Z' }
    ] };
    const normalized = workflow.revisionOf({ revision });
    expect(normalized.fechaInicioRevision).toBe(revision.historial[3].fecha);
    expect(normalized.historial.map(item => item.fechaInicio)).toEqual([null, revision.historial[0].fecha, revision.historial[1].fecha, revision.historial[2].fecha]);
    expect(revision.historial[1].fechaInicio).toBeUndefined();
    expect(workflow.revisionOf({})).toMatchObject({ etapa: 'tecnico', fechaInicioRevision: null, fechaInicioAlumno: null });
});

test('a teacher cannot approve from an obsolete stage or repeat a historically approved stage', async () => {
    file.status = 'UPLOADED';
    file.revision = { etapa: 'tecnico', historial: [] };
    await expect(workflow.transition(technical, file, reviewBody('DELIVERED', { etapa: undefined }), transaction)).rejects.toMatchObject({ status: 409 });
    file.revision.historial.push({ etapa: 'tecnico', accion: 'aprobacion', fecha: '2026-11-17T10:00:00.000Z' });
    await expect(workflow.transition(technical, file, reviewBody('DELIVERED'), transaction)).rejects.toMatchObject({ status: 409 });
});

test('defense requires the complete contiguous availability of every teacher and rejects class overlaps', () => {
    const context = { docentes: ['9599', '20', '30'], dia: 1, clases: [], reservas: [],
        disponibilidad: ['9599', '20', '30'].flatMap(docenteId => [
            { docenteId, disponible: 1, franja_inicio: '08:00', franja_fin: '08:30' },
            { docenteId, disponible: 1, franja_inicio: '08:30', franja_fin: '09:00' }
        ]) };
    expect(defense.available(context, 480, 540)).toBe(true);
    context.clases = [{ docenteId: '9599', dia_inicio: 1, dia_final: 1, hora_inicio: '08:50', hora_final: '09:40' }];
    expect(defense.available(context, 480, 540)).toBe(false);
    context.clases = [];
    context.reservas = [{ docentes: ['20'], inicio: '08:00', fin: '08:50' }];
    expect(defense.available(context, 480, 540)).toBe(false);
    context.reservas = [];
    context.disponibilidad.pop();
    expect(defense.available(context, 480, 540)).toBe(false);
});
