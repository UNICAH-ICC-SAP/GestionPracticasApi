'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    practica: { findByPk: jest.fn() }, defensaSolicitud: { findAll: jest.fn(), findByPk: jest.fn(), create: jest.fn() },
    terna: { findByPk: jest.fn(), findAll: jest.fn() },
    detalleTerna: { findAll: jest.fn() }, docente: { findAll: jest.fn() },
    file: { findOne: jest.fn(), findAll: jest.fn() }, periodos: { findAll: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() }, detalle_periodo: { findAll: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));
jest.mock('../app/services/accessService', () => ({ canAccessStudent: jest.fn() }));
jest.mock('../app/services/practicaMailService', () => ({ queue: jest.fn() }));
const db = require('../app/config/db');
const { canAccessStudent } = require('../app/services/accessService');
const service = require('../app/services/defensaService');
const coordinator = { userId: '30', roleId: 2 };
const body = { ternaId: 1, fecha: '2099-01-05', inicio: '08:00', fin: '08:50' };
let terna;
let requests;
async function scheduleConfirmed(user, proposal) {
    const owner = await db.terna.findByPk(proposal.ternaId);
    const result = await service.request({ roleId: 3, userId: owner.alumnoId }, { ...proposal, modalidad: 'ORDINARIA' });
    for (const userId of ['9599', '20', user.userId]) await service.respond({ userId, roleId: 2 }, { solicitudId: result.solicitudId, aceptar: true });
    return owner.defensa;
}

beforeEach(() => {
    jest.resetAllMocks();
    requests = [];
    db.practica.findByPk.mockResolvedValue({ fecha_inicio: '2000-01-01', fecha_final: '2000-03-01', supervisorDocenteId: '30', supervisadaEn: new Date(), estado: 'FINALIZADA' });
    db.file.findAll.mockResolvedValue([1, 2, 3, 4, 5, 6, 7, 8].map(fileTypeId => ({ archivoId: fileTypeId, fileTypeId,
        status: 'UPLOADED', fileStatus: 'DELIVERED', revision: { etapa: 'defensa' } })));
    db.defensaSolicitud.findAll.mockImplementation(async ({ where }) => requests.filter(row => where.ternaId ? row.ternaId === where.ternaId :
        row.fecha === where.fecha && row.estado === 'SOLICITADA' && row.venceEn > new Date()));
    db.defensaSolicitud.findByPk.mockImplementation(async id => requests.find(row => row.solicitudId === id));
    db.defensaSolicitud.create.mockImplementation(async values => {
        const row = { ...values, update: jest.fn(async changes => { Object.assign(row, changes); return row; }) };
        requests.push(row); return row;
    });
    canAccessStudent.mockResolvedValue(true);
    terna = { ternaId: 1, alumnoId: '08011991250021', idEstadoTerna: 3, defensa: null, reload: jest.fn(), update: jest.fn() };
    terna.update.mockImplementation(async values => Object.assign(terna, values));
    db.terna.findByPk.mockResolvedValue(terna);
    db.terna.findAll.mockImplementation(async (options = {}) => options.where?.alumnoId ? [terna] : []);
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

test('three independent confirmations revalidate teachers and record the scheduled projection', async () => {
    const result = await scheduleConfirmed(coordinator, body);
    expect(result).toMatchObject({ fecha: body.fecha, docentes: ['9599', '20', '30'], inicio: '08:00' });
    expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({ lock: 'UPDATE' }));
    expect(terna.idEstadoTerna).toBe(4);
});

test('a member cannot schedule or bypass the technical/style/coordinator approvals', async () => {
    await expect(service.schedule({ userId: '9599', roleId: 2 }, body)).rejects.toMatchObject({ status: 409 });
    db.file.findOne.mockResolvedValue({ revision: { etapa: 'estilo' }, status: 'UPLOADED', fileStatus: 'PENDING' });
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
    expect(terna.update).not.toHaveBeenCalled();
});

test('a class overlap prevents both slot discovery and confirmation', async () => {
    const day = new Date(`${body.fecha}T12:00:00Z`).getUTCDay() || 7;
    db.detalle_periodo.findAll.mockResolvedValue([{ id_periodo: 'I-2099', docenteId: '9599', dia_inicio: day, dia_final: day, hora_inicio: '08:00', hora_final: '09:00' }]);
    expect(await service.slots(coordinator, 1, body.fecha, 50)).toEqual([]);
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
    expect(terna.update).not.toHaveBeenCalled();
});

test('another defense, missing availability and an existing reservation prevent confirmation', async () => {
    db.terna.findAll.mockImplementation(async (options = {}) => options.where?.alumnoId ? [terna] : [{ defensa: { fecha: body.fecha, docentes: ['20'], inicio: '08:00', fin: '08:50' } }]);
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
    db.terna.findAll.mockImplementation(async (options = {}) => options.where?.alumnoId ? [terna] : []);
    db.horario_disponibilidad.findAll.mockResolvedValue([]);
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
    terna.defensa = { ...body };
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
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
    await expect(scheduleConfirmed(coordinator, { ...body, fin: '09:00' })).rejects.toMatchObject({ status: 409 });
    db.horario_disponibilidad.findAll.mockResolvedValue([{ docenteId: '30', disponible: 1, franja_inicio: '08:00', franja_fin: '10:00' }]);
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
});

test('una clase adyacente no bloquea, pero una ocupación parcial sí', async () => {
    const day = new Date(`${body.fecha}T12:00:00Z`).getUTCDay() || 7;
    const row = { id_periodo: 'I-2099', docenteId: '9599', dia_inicio: day, dia_final: day, hora_inicio: '08:50', hora_final: '10:00' };
    db.detalle_periodo.findAll.mockResolvedValue([row]);
    expect(await service.slots(coordinator, 1, body.fecha, 50)).toContainEqual({ inicio: '08:00', fin: '08:50' });
    db.detalle_periodo.findAll.mockResolvedValue([{ ...row, hora_inicio: '08:49' }]);
    await expect(scheduleConfirmed(coordinator, body)).rejects.toMatchObject({ status: 409 });
});

test('reservas compiten bajo el bloqueo docente y la segunda confirmación revalida', async () => {
    const second = { ...terna, ternaId: 2, alumnoId: 'S2', defensa: null, idEstadoTerna: 3 };
    second.update = jest.fn(async values => Object.assign(second, values));
    const rows = [terna, second]; let tail = Promise.resolve();
    db.terna.findByPk.mockImplementation(async id => rows.find(row => row.ternaId === Number(id)));
    db.terna.findAll.mockImplementation(async (options = {}) => options.where?.alumnoId ? rows.filter(row => row.alumnoId === options.where.alumnoId) : rows.filter(row => row.defensa));
    db.sequelizeInstance.transaction.mockImplementation(async (options, callback) => {
        let release; const previous = tail; tail = new Promise(resolve => { release = resolve; });
        const transaction = { LOCK: { UPDATE: 'UPDATE' }, previous };
        try { return await callback(transaction); } finally { release(); }
    });
    db.docente.findAll.mockImplementation(async ({ transaction, lock }) => { if (lock) await transaction.previous; return []; });
    const result = await Promise.allSettled([scheduleConfirmed(coordinator, body), scheduleConfirmed(coordinator, { ...body, ternaId: 2 })]);
    expect(result.filter(row => row.status === 'fulfilled')).toHaveLength(1);
    expect(result.filter(row => row.status === 'rejected')).toHaveLength(1);
    expect(rows.filter(row => row.defensa)).toHaveLength(1);
});
