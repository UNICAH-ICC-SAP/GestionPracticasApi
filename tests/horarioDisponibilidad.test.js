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
