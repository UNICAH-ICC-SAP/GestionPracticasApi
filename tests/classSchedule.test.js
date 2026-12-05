'use strict';

jest.mock('../app/config/db', () => ({
    periodos: { findOne: jest.fn() },
    clases: { findOne: jest.fn() },
    carrera_clase_bloque: { findAll: jest.fn(), findOne: jest.fn() },
    detalle_periodo: { findOne: jest.fn(), findAll: jest.fn(), create: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() }
}));

const { Op } = require('sequelize');
const db = require('../app/config/db');
const controller = require('../app/controllers/seccionesController');
const { availabilityError } = require('../app/services/classScheduleService');

let assigned;
let current;
let req;
let res;

const slot = (dia = 1, from = '17:00', to = '19:00') => ({
    docenteId: '9599', dia, franja_inicio: from, franja_fin: to, tipo: 'clase', disponible: 1, fecha: null
});

beforeEach(() => {
    jest.resetAllMocks();
    assigned = [];
    current = {
        id_detalle: 1, id_ccb: 1, id_periodo: 'III-2026', docenteId: '9599',
        seccion: '1701', dia_inicio: 1, dia_final: 1, hora_inicio: '17:00', hora_final: '17:50', save: jest.fn()
    };
    req = { body: { id_clase: 'IF101', docenteId: '9599', seccion: '1701',
        dia_inicio: 1, dia_final: 1, hora_inicio: '17:00', hora_final: '17:50', horario_especial: 1 } };
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    db.periodos.findOne.mockResolvedValue({ id_periodo: 'III-2026' });
    db.clases.findOne.mockResolvedValue({ TipoClase: 1 });
    db.carrera_clase_bloque.findAll.mockResolvedValue([{ id_ccb: 1, facultadId: 'INF', id_bloque: 1 }]);
    db.carrera_clase_bloque.findOne.mockResolvedValue({ id_ccb: 1, facultadId: 'INF', id_bloque: 1 });
    db.detalle_periodo.findAll.mockResolvedValue([current]);
    db.detalle_periodo.create.mockImplementation(async values => values);
    // Simular la consulta SQL del docente con sus límites estrictos y exclusiones de edición.
    db.detalle_periodo.findOne.mockImplementation(async ({ where, include }) => {
        if (include || !where.docenteId) return null;
        return assigned.find(record => record.id_periodo === where.id_periodo && record.docenteId === where.docenteId &&
            !where.id_detalle?.[Op.notIn]?.includes(record.id_detalle) &&
            record.dia_inicio <= where.dia_inicio[Op.lte] && record.dia_final >= where.dia_final[Op.gte] &&
            record.hora_inicio.slice(0, 5) < String(where.hora_inicio[Op.lt]).slice(0, 5) &&
            record.hora_final.slice(0, 5) > String(where.hora_final[Op.gt]).slice(0, 5)) || null;
    });
    db.horario_disponibilidad.findAll.mockResolvedValue([1, 2, 3, 4, 5, 6].map(dia => slot(dia)));
});

describe.each([
    { name: 'crear sección', action: controller.insert, success: 201 },
    { name: 'editar sección', action: controller.update, success: 200 }
])('$name', operation => {
    test.each([1, 2])('permite varias clases del docente sin superposición aunque la clase existente esté en el bloque %s', async block => {
        assigned = [{ ...current, id_detalle: 2, id_ccb: block, hora_inicio: '16:00', hora_final: '16:50' }];
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
        const query = db.detalle_periodo.findOne.mock.calls.find(([options]) => options.where.docenteId)?.[0];
        expect(query.where.docenteId).toBe('9599');
        expect(query.where).not.toHaveProperty('id_ccb');
    });

    test.each([1, 2])('rechaza el choque del mismo docente aunque la clase existente esté en el bloque %s', async block => {
        assigned = [{ ...current, id_detalle: 2, id_ccb: block, hora_inicio: '17:30', hora_final: '18:20' }];
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('se superpone') }));
        expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        expect(current.save).not.toHaveBeenCalled();
    });

    test.each([
        { start: '16:10', end: '17:00' },
        { start: '17:50', end: '18:40' }
    ])('permite clases consecutivas sin cruce: $start–$end', async ({ start, end }) => {
        assigned = [{ ...current, id_detalle: 2, hora_inicio: start, hora_final: end }];
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('no considera conflicto la misma hora en otro día', async () => {
        assigned = [{ ...current, id_detalle: 2, dia_inicio: 2, dia_final: 2 }];
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('rechaza la asignación si el docente no definió disponibilidad', async () => {
        db.horario_disponibilidad.findAll.mockResolvedValue([]);
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('no tiene disponibilidad de clase') }));
        expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        expect(current.save).not.toHaveBeenCalled();
    });

    test.each([
        { disponible: 0 }, { tipo: 'defensa' }, { fecha: '2026-11-23' }
    ])('rechaza una franja que no autoriza la clase semanal: %j', async fields => {
        db.horario_disponibilidad.findAll.mockResolvedValue([{ ...slot(), ...fields }]);
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        expect(current.save).not.toHaveBeenCalled();
    });

    test('exige disponibilidad para todos los días de la asignación', async () => {
        req.body.dia_final = 4;
        db.horario_disponibilidad.findAll.mockResolvedValue([slot()]);
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('MAR, MIE, JUE') }));
    });

    test('acepta franjas contiguas que cubren la duración completa', async () => {
        db.horario_disponibilidad.findAll.mockResolvedValue([slot(1, '17:00', '17:30'), slot(1, '17:30', '17:50')]);
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('rechaza huecos entre las franjas disponibles', async () => {
        db.horario_disponibilidad.findAll.mockResolvedValue([slot(1, '17:00', '17:20'), slot(1, '17:30', '17:50')]);
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        expect(current.save).not.toHaveBeenCalled();
    });

    test.each([
        { dia_inicio: 4, dia_final: 1 }, { hora_inicio: 'inválida' }, { hora_final: '16:00' }
    ])('rechaza días u horas inválidos antes de guardar: %j', async changes => {
        Object.assign(req.body, changes);
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        expect(current.save).not.toHaveBeenCalled();
    });
});

test.each([
    { dia_inicio: 2, dia_final: 2, hora_inicio: '17:00', hora_final: '17:50' },
    { dia_inicio: 1, dia_final: 1, hora_inicio: '17:00', hora_final: '18:30' }
])('editar vuelve a comprobar conflictos si solo cambian los días o la hora final: %j', async changes => {
    Object.assign(req.body, changes);
    assigned = [{ ...current, id_detalle: 2, dia_inicio: changes.dia_inicio, dia_final: changes.dia_final,
        hora_inicio: '17:45', hora_final: '18:30' }];
    await controller.update(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(current.save).not.toHaveBeenCalled();
});

test('editar no compara la sección consigo misma ni con sus réplicas en otros bloques', async () => {
    assigned = [current];
    await controller.update(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    const query = db.detalle_periodo.findOne.mock.calls.find(([options]) => options.where.docenteId)[0];
    expect(query.where.id_detalle[Op.notIn]).toEqual([current.id_detalle]);
    expect(current.save).toHaveBeenCalledTimes(1);
});

test('la cobertura no cambia si las franjas están desordenadas o se superponen', () => {
    expect(availabilityError([slot(1, '17:20', '17:50'), slot(1, '17:00', '17:30')], '9599', [1], '17:00', '17:50')).toBeNull();
});
