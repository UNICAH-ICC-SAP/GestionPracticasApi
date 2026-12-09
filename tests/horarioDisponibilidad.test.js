'use strict';

jest.mock('../app/config/db', () => ({
    horario_disponibilidad: { findAll: jest.fn(), destroy: jest.fn(), bulkCreate: jest.fn() },
    docente: { findByPk: jest.fn() }, terna: { findAll: jest.fn() },
    sequelizeInstance: { transaction: jest.fn() }
}));
const db = require('../app/config/db');
const controller = require('../app/controllers/horarioDisponibilidadController');
let res;
let req;

beforeEach(() => {
    jest.resetAllMocks();
    res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    req = { user: { userId: '9599', roleId: 2 }, body: { docenteId: '9599', tipo: 'defensa', disponibilidades: [] } };
    db.sequelizeInstance.transaction.mockImplementation(async callback => callback({ LOCK: { UPDATE: 'UPDATE' } }));
    db.docente.findByPk.mockResolvedValue({ docenteId: '9599' });
    db.terna.findAll.mockResolvedValue([]);
});

test('a teacher cannot replace another teacher availability', async () => {
    req.body.docenteId = '20';
    await controller.upsert(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(db.horario_disponibilidad.destroy).not.toHaveBeenCalled();
});

test('invalid rows cannot erase previously configured availability', async () => {
    req.body.disponibilidades = ['invalid'];
    await controller.upsert(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.horario_disponibilidad.destroy).not.toHaveBeenCalled();
});

test('availability changes cannot invalidate a future booked defense', async () => {
    db.terna.findAll.mockResolvedValue([{ defensa: { docentes: ['9599', '20', '30'], fecha: '2099-01-05', inicio: '08:00', fin: '08:50' } }]);
    await controller.upsert(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(db.horario_disponibilidad.destroy).not.toHaveBeenCalled();
});

test('valid availability is replaced atomically under the teacher lock', async () => {
    req.body.disponibilidades = [{ fecha: '2099-01-05', dia: 1, franja_inicio: '08:00', franja_fin: '08:50', disponible: true }];
    await controller.upsert(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.docente.findByPk).toHaveBeenCalledWith('9599', expect.objectContaining({ lock: 'UPDATE' }));
    expect(db.horario_disponibilidad.bulkCreate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ transaction: expect.any(Object) }));
});

test('docente consulta sus intervalos y modifica sus horarios explícitamente', async () => {
    req.query = { docenteId: '9599', tipo: 'defensa' };
    db.horario_disponibilidad.findAll.mockResolvedValue([{ fecha: '2099-01-05', franja_inicio: '08:00', franja_fin: '08:50' }]);
    await controller.get(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.horario_disponibilidad.findAll).toHaveBeenCalledWith({ where: req.query });
    req.body.disponibilidades = [{ fecha: '2099-01-05', dia: 1, franja_inicio: '10:00', franja_fin: '12:00', disponible: true }];
    await controller.upsert(req, res);
    expect(db.horario_disponibilidad.bulkCreate.mock.calls[0][0]).toMatchObject([{ franja_inicio: '10:00', franja_fin: '12:00' }]);
});

test('retirar disponibilidad propia conserva reservas y deniega retiros ajenos', async () => {
    req.query = { docenteId: '9599', tipo: 'defensa' };
    await controller.deleteAll(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.horario_disponibilidad.destroy).toHaveBeenCalledWith(expect.objectContaining({ where: req.query }));
    req.query.docenteId = 'otro';
    await controller.deleteAll(req, res);
    expect(res.status).toHaveBeenLastCalledWith(403);
    expect(db.horario_disponibilidad.destroy).toHaveBeenCalledTimes(1);
});

test('no puede retirarse una franja que dejaría fuera parte de una defensa', async () => {
    db.terna.findAll.mockResolvedValue([{ defensa: { docentes: ['9599'], fecha: '2099-01-05', inicio: '08:00', fin: '08:50' } }]);
    req.body.disponibilidades = [{ fecha: '2099-01-05', dia: 1, franja_inicio: '08:00', franja_fin: '08:49', disponible: true }];
    await controller.upsert(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(db.horario_disponibilidad.destroy).not.toHaveBeenCalled();
});
