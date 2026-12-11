'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'), defensaSolicitud: { findAll: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() }, detalle_periodo: { findAll: jest.fn() },
    periodos: { findAll: jest.fn() }, terna: { findAll: jest.fn() }
}));
const db = require('../app/config/db');
const rules = require('../app/services/availabilityRules');
const service = require('../app/services/availabilityService');
const period = { id_periodo: 'III-2099', fecha_inicio: '2099-09-01', fecha_final: '2099-12-31' };
const assignment = { id_detalle: 101, docenteId: 'D1', id_periodo: 'III-2099', seccion: 'A', dia_inicio: 1, dia_final: 4,
    hora_inicio: '10:00', hora_final: '12:00', observacion: '', creditos: 0, TipoClase: 'NO APLICA' };
const teacher = { userId: 'D1', roleId: 2 };
// 2099-12-07 es lunes; las fechas son civiles institucionales.
const fecha = '2099-12-07';

beforeEach(() => {
    jest.resetAllMocks();
    db.defensaSolicitud.findAll.mockResolvedValue([]);
    db.periodos.findAll.mockResolvedValue([period]);
    db.detalle_periodo.findAll.mockResolvedValue([assignment]);
    db.horario_disponibilidad.findAll.mockResolvedValue([{ docenteId: 'D1', franja_inicio: '08:00', franja_fin: '16:00', disponible: 1 }]);
    db.terna.findAll.mockResolvedValue([{ ternaId: 5, defensa: { fecha, inicio: '14:00', fin: '15:00', docentes: ['D1', 'D2', 'D3'] } }]);
});

test('la disponibilidad efectiva sustrae clases y reservas sin destruir la declaración', async () => {
    const result = await service.get(teacher, 'D1', fecha);
    expect(result.declarada).toEqual([{ inicio: '08:00', fin: '16:00' }]);
    expect(result.efectiva).toEqual([{ inicio: '08:00', fin: '10:00' }, { inicio: '12:00', fin: '14:00' }, { inicio: '15:00', fin: '16:00' }]);
    expect(result.clases[0]).toMatchObject({ asignacionId: 101, seccion: 'A' });
    expect(result.defensas[0].ternaId).toBe(5);
});

test.each([1, 3])('el perfil %s no consulta disponibilidad del docente', async roleId => {
    if (roleId === 1) await expect(service.get({ roleId, userId: 'otro' }, 'D1', fecha)).resolves.toMatchObject({ docenteId: 'D1' });
    else await expect(service.get({ roleId, userId: 'otro' }, 'D1', fecha)).rejects.toMatchObject({ status: 403 });
});

test('un docente no consulta a otro docente', async () => {
    await expect(service.get(teacher, 'D2', fecha)).rejects.toMatchObject({ status: 403 });
    expect(db.detalle_periodo.findAll).not.toHaveBeenCalled();
});

test('sin declaración no se inventa disponibilidad y las clases siguen visibles', async () => {
    db.horario_disponibilidad.findAll.mockResolvedValue([]);
    const result = await service.get(teacher, 'D1', fecha);
    expect(result.efectiva).toEqual([]); expect(result.clases).toHaveLength(1);
});

test.each([
    ['2099-12-07', 1, 4, true], ['2099-12-11', 1, 4, false], ['2099-12-12', 6, 6, true],
    ['2100-01-09', 6, 6, true], ['2100-02-01', 1, 6, false]
])('vigencia SAP parcial y entre años: %s días %s–%s', (date, start, end, expected) => {
    expect(rules.effectiveClass({ ...assignment, dia_inicio: start, dia_final: end,
        observacion: '[SAP 2099-12-01 2100-01-30] Campus: otro' }, period, date)).toBe(expected);
});

test.each([{ docenteId: null }, { dia_final: 0 }, { hora_final: '09:00' }])('una asignación sin horario efectivo no bloquea: %j', changes => {
    expect(rules.effectiveClass({ ...assignment, ...changes }, period, fecha)).toBe(false);
});

test('clase finalizada, eliminada o desasignada deja de bloquear', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([{ ...assignment, observacion: '[SAP 2099-09-01 2099-12-06]' }, { ...assignment, docenteId: null }]);
    expect((await service.get(teacher, 'D1', fecha)).clases).toEqual([]);
    db.detalle_periodo.findAll.mockResolvedValue([]);
    expect((await service.get(teacher, 'D1', fecha)).clases).toEqual([]);
});

test('una nueva carga incompatible informa conflicto y preserva defensa y disponibilidad', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([{ ...assignment, hora_inicio: '14:30', hora_final: '17:00' }]);
    const result = await service.get(teacher, 'D1', fecha);
    expect(result.conflictos).toEqual([expect.objectContaining({ ternaId: 5, asignacionId: 101 })]);
    expect(result.defensas).toHaveLength(1); expect(result.declarada).toHaveLength(1);
});

test('intervalos adyacentes, huecos y ocupaciones parciales conservan límites exactos', () => {
    expect(rules.overlap({ inicio: '10:00', fin: '11:00' }, { inicio: '11:00', fin: '12:00' })).toBe(false);
    expect(rules.subtract([{ franja_inicio: '08:00', franja_fin: '12:00' }], [{ inicio: '08:15', fin: '11:35' }]))
        .toEqual([{ inicio: '08:00', fin: '08:15' }, { inicio: '11:35', fin: '12:00' }]);
});

test.each(['2099-02-30', 'no-fecha', undefined])('se rechaza fecha inválida %s', async date => {
    await expect(service.get(teacher, 'D1', date)).rejects.toMatchObject({ status: 400 });
});
