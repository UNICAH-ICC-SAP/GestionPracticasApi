'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    terna: { findByPk: jest.fn(), findAll: jest.fn() },
    detalleTerna: { findAll: jest.fn() }, docente: { findAll: jest.fn() },
    file: { findOne: jest.fn() }, periodos: { findAll: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() }, detalle_periodo: { findAll: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));
jest.mock('../app/services/accessService', () => ({ canAccessStudent: jest.fn() }));
const db = require('../app/config/db');
const { canAccessStudent } = require('../app/services/accessService');
const service = require('../app/services/defensaService');
const coordinator = { userId: '30', roleId: 2 };
const body = { ternaId: 1, fecha: '2099-01-05', inicio: '08:00', fin: '08:50' };
let terna;

beforeEach(() => {
    jest.resetAllMocks();
    canAccessStudent.mockResolvedValue(true);
    terna = { ternaId: 1, alumnoId: '08011991250021', idEstadoTerna: 3, defensa: null, reload: jest.fn(), update: jest.fn() };
    terna.update.mockImplementation(async values => Object.assign(terna, values));
    db.terna.findByPk.mockResolvedValue(terna);
    db.terna.findAll.mockResolvedValue([]);
    db.detalleTerna.findAll.mockResolvedValue([
        { docenteId: '9599', rol: 'tecnico' }, { docenteId: '20', rol: 'estilo' }, { docenteId: '30', rol: 'coordina' }
    ]);
    db.file.findOne.mockResolvedValue({ revision: { etapa: 'defensa' }, status: 'UPLOADED', fileStatus: 'DELIVERED' });
    db.periodos.findAll.mockResolvedValue([{ id_periodo: 'I-2099', fecha_inicio: '2099-01-01', fecha_final: '2099-04-30' }]);
    db.detalle_periodo.findAll.mockResolvedValue([]);
    db.docente.findAll.mockResolvedValue([]);
    db.horario_disponibilidad.findAll.mockResolvedValue(['9599', '20', '30'].map(docenteId => ({
        docenteId, disponible: 1, fecha: body.fecha, franja_inicio: '08:00', franja_fin: '08:50'
    })));
    db.sequelizeInstance.transaction.mockImplementation(async (options, callback) =>
        (callback || options)({ LOCK: { UPDATE: 'UPDATE' } }));
});

test('only the coordinator schedules, revalidating all teachers and recording the reservation', async () => {
    const result = await service.schedule(coordinator, body);
    expect(result).toMatchObject({ fecha: body.fecha, docentes: ['20', '30', '9599'], inicio: '08:00' });
    expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({ lock: 'UPDATE' }));
    expect(terna.idEstadoTerna).toBe(4);
});

test('a member cannot schedule or bypass the technical/style/coordinator approvals', async () => {
    await expect(service.schedule({ userId: '9599', roleId: 2 }, body)).rejects.toMatchObject({ status: 403 });
    db.file.findOne.mockResolvedValue({ revision: { etapa: 'estilo' }, status: 'UPLOADED', fileStatus: 'PENDING' });
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
    expect(terna.update).not.toHaveBeenCalled();
});

test('a class overlap prevents both slot discovery and confirmation', async () => {
    const day = new Date(`${body.fecha}T12:00:00Z`).getUTCDay() || 7;
    db.detalle_periodo.findAll.mockResolvedValue([{ id_periodo: 'I-2099', docenteId: '9599', dia_inicio: day, dia_final: day, hora_inicio: '08:00', hora_final: '09:00' }]);
    expect(await service.slots(coordinator, 1, body.fecha, 50)).toEqual([]);
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
    expect(terna.update).not.toHaveBeenCalled();
});

test('another defense, missing availability and an existing reservation prevent confirmation', async () => {
    db.terna.findAll.mockResolvedValue([{ defensa: { fecha: body.fecha, docentes: ['20'], inicio: '08:00', fin: '08:50' } }]);
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
    db.terna.findAll.mockResolvedValue([]);
    db.horario_disponibilidad.findAll.mockResolvedValue([]);
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
    terna.defensa = { ...body };
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
});

test('the coordinator can cancel a future defense and preserve approved reviews for rescheduling', async () => {
    terna.idEstadoTerna = 4;
    terna.defensa = { ...body, docentes: ['9599', '20', '30'] };
    await expect(service.cancel({ userId: '9599', roleId: 2 }, 1)).rejects.toMatchObject({ status: 403 });
    await service.cancel(coordinator, 1);
    expect(terna.defensa).toBeNull();
    expect(terna.idEstadoTerna).toBe(3);
});

test('la defensa completa debe caber y los tres integrantes deben estar disponibles', async () => {
    await expect(service.schedule(coordinator, { ...body, fin: '09:00' })).rejects.toMatchObject({ status: 409 });
    db.horario_disponibilidad.findAll.mockResolvedValue([{ docenteId: '30', disponible: 1, franja_inicio: '08:00', franja_fin: '10:00' }]);
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
});

test('una clase adyacente no bloquea, pero una ocupación parcial sí', async () => {
    const day = new Date(`${body.fecha}T12:00:00Z`).getUTCDay() || 7;
    const row = { id_periodo: 'I-2099', docenteId: '9599', dia_inicio: day, dia_final: day, hora_inicio: '08:50', hora_final: '10:00' };
    db.detalle_periodo.findAll.mockResolvedValue([row]);
    expect(await service.slots(coordinator, 1, body.fecha, 50)).toContainEqual({ inicio: '08:00', fin: '08:50' });
    db.detalle_periodo.findAll.mockResolvedValue([{ ...row, hora_inicio: '08:49' }]);
    await expect(service.schedule(coordinator, body)).rejects.toMatchObject({ status: 409 });
});

test('reservas compiten bajo el bloqueo docente y la segunda confirmación revalida', async () => {
    const second = { ...terna, ternaId: 2, alumnoId: 'S2', defensa: null, idEstadoTerna: 3 };
    second.update = jest.fn(async values => Object.assign(second, values));
    const rows = [terna, second]; let tail = Promise.resolve();
    db.terna.findByPk.mockImplementation(async id => rows.find(row => row.ternaId === Number(id)));
    db.terna.findAll.mockImplementation(async () => rows.filter(row => row.defensa));
    db.sequelizeInstance.transaction.mockImplementation(async (options, callback) => {
        let release; const previous = tail; tail = new Promise(resolve => { release = resolve; });
        const transaction = { LOCK: { UPDATE: 'UPDATE' }, previous };
        try { return await callback(transaction); } finally { release(); }
    });
    db.docente.findAll.mockImplementation(async ({ transaction, lock }) => { if (lock) await transaction.previous; return []; });
    const result = await Promise.allSettled([service.schedule(coordinator, body), service.schedule(coordinator, { ...body, ternaId: 2 })]);
    expect(result.filter(row => row.status === 'fulfilled')).toHaveLength(1);
    expect(result.filter(row => row.status === 'rejected')).toHaveLength(1);
    expect(rows.filter(row => row.defensa)).toHaveLength(1);
});
