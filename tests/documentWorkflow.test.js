'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    terna: { findAll: jest.fn() }, detalleTerna: { findOne: jest.fn() }
}));
jest.mock('../app/services/accessService', () => ({ canAccessStudent: jest.fn() }));
const db = require('../app/config/db');
const { canAccessStudent } = require('../app/services/accessService');
const workflow = require('../app/services/documentWorkflowService');
const defense = require('../app/services/defensaService');
const student = { userId: '08011991250021', roleId: 3 };
const technical = { userId: '9599', roleId: 2 };
const style = { userId: '20', roleId: 2 };
const coordinator = { userId: '30', roleId: 2 };
const transaction = { LOCK: { UPDATE: 'UPDATE' } };
let terna;
let file;

beforeEach(() => {
    jest.resetAllMocks();
    canAccessStudent.mockResolvedValue(true);
    terna = { ternaId: 1, alumnoId: student.userId, idEstadoTerna: 2, update: jest.fn() };
    file = { userId: student.userId, fileTypeId: 6, storedName: 'version-1.pdf', status: 'PENDING', fileStatus: 'PENDING' };
    db.terna.findAll.mockResolvedValue([terna]);
    const roles = { 9599: 'tecnico', 20: 'estilo', 30: 'coordina' };
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => roles[where.docenteId] === where.rol ? where : null);
});

test('students submit for approval and cannot upload teacher-only documents', async () => {
    await expect(workflow.uploadAccess(student, student.userId, 7)).rejects.toMatchObject({ status: 403 });
    await expect(workflow.uploadAccess(student, student.userId, 8)).rejects.toMatchObject({ status: 403 });
    const result = await workflow.transition(student, { ...file, fileTypeId: 1 }, { status: 'UPLOADED', fileStatus: 'DELIVERED' }, transaction);
    expect(result.fileStatus).toBe('PENDING');
});

test.each([7, 8])('teacher document %i is delivered immediately after verified upload', async type => {
    const result = await workflow.transition(technical, { ...file, fileTypeId: type }, { status: 'UPLOADED' }, transaction);
    expect(result).toEqual({ status: 'UPLOADED', fileStatus: 'DELIVERED' });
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
    await expect(workflow.transition(coordinator, file, { fileStatus: 'DELIVERED', version: file.storedName }, transaction)).rejects.toMatchObject({ status: 403 });
    for (const [actor, next] of [[technical, 'estilo'], [style, 'coordina'], [coordinator, 'defensa']]) {
        Object.assign(file, await workflow.transition(actor, file, { fileStatus: 'DELIVERED', version: file.storedName }, transaction));
        expect(file.revision.etapa).toBe(next);
        expect(file.fileStatus).toBe(next === 'defensa' ? 'DELIVERED' : 'PENDING');
    }
    expect(file.revision.historial.map(row => row.accion)).toEqual(['entrega', 'aprobacion', 'aprobacion', 'aprobacion']);
});

test('a change request resumes at the same reviewer after a new student upload', async () => {
    file.status = 'UPLOADED';
    file.revision = { etapa: 'estilo', historial: [] };
    Object.assign(file, await workflow.transition(style, file, { fileStatus: 'CHANGE_REQUESTED', version: file.storedName, comentario: 'Corregir referencias.' }, transaction));
    expect(file.fileStatus).toBe('CHANGE_REQUESTED');
    file.status = 'PENDING';
    file.storedName = 'version-2.pdf';
    Object.assign(file, await workflow.transition(student, file, { status: 'UPLOADED' }, transaction));
    expect(file.revision.etapa).toBe('estilo');
    expect(file.fileStatus).toBe('PENDING');
    await expect(workflow.transition(style, file, { fileStatus: 'DELIVERED', version: 'version-1.pdf' }, transaction)).rejects.toMatchObject({ status: 409 });
});

test('students cannot approve their submission and reviewers must state requested changes', async () => {
    file.status = 'UPLOADED';
    await expect(workflow.transition(student, file, { fileStatus: 'DELIVERED' }, transaction)).rejects.toMatchObject({ status: 403 });
    await expect(workflow.transition(technical, file, { fileStatus: 'CHANGE_REQUESTED', version: file.storedName }, transaction)).rejects.toMatchObject({ status: 400 });
});

test('approved monographs cannot be replaced or silently restart their reviews', async () => {
    file.revision = { etapa: 'defensa', historial: [] };
    await expect(workflow.uploadAccess(student, student.userId, 6, file, transaction)).rejects.toMatchObject({ status: 409 });
});

test('legacy uploaded monographs start technical review without assuming historical approvals', async () => {
    file.status = 'UPLOADED';
    file.fileStatus = 'DELIVERED';
    expect(workflow.reviewStatus(file)).toBe('PENDING');
    const result = await workflow.transition(technical, file, { fileStatus: 'DELIVERED', version: file.storedName }, transaction);
    expect(result.revision.etapa).toBe('estilo');
    expect(result.fileStatus).toBe('PENDING');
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
