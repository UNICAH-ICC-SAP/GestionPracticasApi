'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    sequelize: { transaction: jest.fn() },
    facultad: { findAll: jest.fn() },
    docente: { findAll: jest.fn() },
    terna: { findAll: jest.fn() },
    periodos: { findOne: jest.fn(), findAll: jest.fn() },
    clases: { findOne: jest.fn(), findAll: jest.fn() },
    carrera_clase_bloque: { findAll: jest.fn(), findOne: jest.fn() },
    detalle_periodo: { findOne: jest.fn(), findAll: jest.fn(), create: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() }
}));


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
    db.terna.findAll.mockResolvedValue([]);
    assigned = [];
    current = {
        id_detalle: 1, id_ccb: 1, id_periodo: 'III-2026', docenteId: '9599',
        seccion: '1701', dia_inicio: 1, dia_final: 1, hora_inicio: '17:00', hora_final: '17:50', save: jest.fn()
    };
    req = { body: { id_clase: 'IF101', docenteId: '9599', seccion: '1701',
        dia_inicio: 1, dia_final: 1, hora_inicio: '17:00', hora_final: '17:50', horario_especial: 1 } };
    res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    db.sequelize.transaction.mockImplementation((options, callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
    db.facultad.findAll.mockResolvedValue([{ facultadId: 'INF' }]);
    db.docente.findAll.mockResolvedValue([{ docenteId: '9599', estadoDocente: 1 }]);
    db.periodos.findOne.mockResolvedValue({ id_periodo: 'III-2026', fecha_inicio: '2026-09-01', fecha_final: '2026-12-31' });
    db.periodos.findAll.mockResolvedValue([{ id_periodo: 'III-2026', fecha_inicio: '2026-09-01', fecha_final: '2026-12-31' }]);
    db.clases.findAll.mockResolvedValue([{ id_clase: 'IF101', TipoClase: 1 }]);
    db.clases.findOne.mockResolvedValue({ TipoClase: 1 });
    db.carrera_clase_bloque.findAll.mockImplementation(async ({ where } = {}) => [
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        ...(!where ? [{ id_ccb: 2, id_clase: 'IF102', facultadId: 'INF', id_bloque: 2 }] : [])
    ]);
    db.carrera_clase_bloque.findOne.mockResolvedValue({ id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 });
    db.detalle_periodo.findAll.mockImplementation(async ({ where } = {}) => {
        if (where) return [current];
        return [...(req.body.editing ? [current] : []), ...assigned].filter((row, index, all) => all.findIndex(other => other.id_detalle === row.id_detalle) === index);
    });
    req.body.id_detalle = 1;
    db.detalle_periodo.create.mockImplementation(async values => values);
    db.horario_disponibilidad.findAll.mockResolvedValue([1, 2, 3, 4, 5, 6].map(dia => slot(dia)));
});

describe.each([
    { name: 'crear sección', action: controller.insert, success: 201 },
    { name: 'editar sección', action: controller.update, success: 200 }
])('$name', operation => {
    test.each([1, 2])('permite varias clases del docente sin superposición aunque la clase existente esté en el bloque %s', async block => {
        assigned = [{ ...current, id_detalle: 2, id_ccb: block, hora_inicio: '16:00', hora_final: '16:50' }];
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
        const query = db.detalle_periodo.findAll.mock.calls.find(([options]) => !options.where)[0];
        expect(query).not.toHaveProperty('where');
        expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({ lock: 'UPDATE' }));
    });

    test.each([1, 2])('rechaza el choque del mismo docente aunque la clase existente esté en el bloque %s', async block => {
        assigned = [{ ...current, id_detalle: 2, id_ccb: block, hora_inicio: '17:30', hora_final: '18:20' }];
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Duplicidad|se superpone/) }));
        expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        expect(current.save).not.toHaveBeenCalled();
    });

    test.each([
        { start: '16:10', end: '17:00' },
        { start: '17:50', end: '18:40' }
    ])('permite clases consecutivas sin cruce: $start–$end', async ({ start, end }) => {
        assigned = [{ ...current, id_detalle: 2, hora_inicio: start, hora_final: end }];
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('no considera conflicto la misma hora en otro día', async () => {
        assigned = [{ ...current, id_detalle: 2, dia_inicio: 2, dia_final: 2 }];
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('permite la asignación sin disponibilidad declarada', async () => {
        db.horario_disponibilidad.findAll.mockResolvedValue([]);
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
        expect(db.horario_disponibilidad.findAll).not.toHaveBeenCalled();
    });

    test.each([
        { disponible: 0 }, { tipo: 'defensa' }, { fecha: '2026-11-23' }
    ])('asigna independientemente de la disponibilidad declarada: %j', async fields => {
        db.horario_disponibilidad.findAll.mockResolvedValue([{ ...slot(), ...fields }]);
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('asigna todos los días sin exigir disponibilidad', async () => {
        req.body.dia_final = 4;
        db.horario_disponibilidad.findAll.mockResolvedValue([slot()]);
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('acepta franjas contiguas que cubren la duración completa', async () => {
        db.horario_disponibilidad.findAll.mockResolvedValue([slot(1, '17:00', '17:30'), slot(1, '17:30', '17:50')]);
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test('la nueva carga conserva la defensa e informa conflicto usando la advertencia existente', async () => {
        db.periodos.findOne.mockResolvedValue({ id_periodo: 'III-2026', fecha_inicio: '2026-09-01', fecha_final: '2026-12-31' });
        const defense = { fecha: '2026-12-07', inicio: '17:00', fin: '17:50', docentes: ['9599'] };
        db.terna.findAll.mockResolvedValue([{ ternaId: 700, defensa: defense }]);
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ warning: expect.stringContaining('terna 700') }));
        expect(defense.inicio).toBe('17:00');
    });

    test('los huecos de disponibilidad no restringen clases', async () => {
        db.horario_disponibilidad.findAll.mockResolvedValue([slot(1, '17:00', '17:20'), slot(1, '17:30', '17:50')]);
        req.body.editing = operation.success === 200;
        await operation.action(req, res);
        expect(res.status).toHaveBeenCalledWith(operation.success);
    });

    test.each([
        { dia_inicio: 4, dia_final: 1 }, { hora_inicio: 'inválida' }, { hora_final: '16:00' }
    ])('rechaza días u horas inválidos antes de guardar: %j', async changes => {
        Object.assign(req.body, changes);
        req.body.editing = operation.success === 200;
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
    req.body.editing = true;
    await controller.update(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(current.save).not.toHaveBeenCalled();
});

test('editar no compara la sección consigo misma ni con sus réplicas en otros bloques', async () => {
    assigned = [current];
    req.body.editing = true;
    await controller.update(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id_detalle: 1 }) }));
    expect(current.save).toHaveBeenCalledTimes(1);
});

test('la cobertura no cambia si las franjas están desordenadas o se superponen', () => {
    expect(availabilityError([slot(1, '17:20', '17:50'), slot(1, '17:00', '17:30')], '9599', [1], '17:00', '17:50')).toBeNull();
});
