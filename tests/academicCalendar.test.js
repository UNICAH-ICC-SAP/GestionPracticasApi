'use strict';

jest.mock('../app/config/db', () => ({
    detalle_periodo: { findAll: jest.fn() }, periodos: { findAll: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() }, terna: { findAll: jest.fn() }
}));
jest.mock('../app/middlewares/auth', () => ({ isAuth: (req, res, next) => {
    if (!req.headers['x-test-user']) return res.status(401).send({ message: 'Sin sesión sintética.' });
    req.user = { userId: req.headers['x-test-user'], roleId: Number(req.headers['x-test-role'] || 2) };
    return next();
} }));
const db = require('../app/config/db');
const service = require('../app/services/availabilityService');
const { effectiveClass } = require('../app/services/availabilityRules');
const { encodeObservation } = require('../app/services/classScheduleService');
const express = require('express');
const router = require('../app/routes/horarioDisponibilidadRoutes');
const teacher = { userId: 'D1', roleId: 2 }, fecha = '2099-12-07';
const period = { id_periodo: 'III-2099', fecha_inicio: '2099-09-01', fecha_final: '2099-12-31' };
const assignment = (id, from, to, start, end) => ({ id_detalle: id, docenteId: 'D1', id_periodo: 'III-2099',
    seccion: 'A', dia_inicio: from, dia_final: to, hora_inicio: start, hora_final: end, observacion: '',
    ccb: { clase: { id_clase: `C${id}`, nombre_clase: `Clase sintética ${id}`, creditos: 3 } } });
const base = () => [assignment(101, 1, 4, '13:00', '13:50'), assignment(102, 5, 5, '13:00', '16:50'),
    assignment(103, 1, 4, '14:00', '14:50'), assignment(104, 1, 4, '15:00', '15:50')];
beforeEach(() => {
    jest.resetAllMocks(); db.detalle_periodo.findAll.mockResolvedValue(base()); db.periodos.findAll.mockResolvedValue([period]);
});

test('cuatro identidades conservan doce créditos y trece días de impartición sin filas diarias nuevas', async () => {
    const source = base(); db.detalle_periodo.findAll.mockResolvedValue(source);
    const before = JSON.stringify(source);
    const result = await service.classes(teacher, 'D1', fecha);
    expect(result).toMatchObject({ docenteId: 'D1', desde: fecha, hasta: '2099-12-12', zonaHoraria: 'America/Tegucigalpa' });
    expect(result.clases.map(row => row.asignacionId)).toEqual([101, 102, 103, 104]);
    expect(result.clases.reduce((sum, row) => sum + row.creditos, 0)).toBe(12);
    expect(result.clases.reduce((sum, row) => sum + row.dias.length, 0)).toBe(13);
    expect(JSON.stringify(source)).toBe(before);
    expect(db.horario_disponibilidad.findAll).not.toHaveBeenCalled();
    expect(db.terna.findAll).not.toHaveBeenCalled();
    expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { docenteId: 'D1' } }));
});

test.each(['2099-12-07', '2099-12-11', '2099-12-13'])('la semana civil de %s usa el mismo motor diario de defensas', async reference => {
    const result = await service.classes(teacher, 'D1', reference);
    const date = new Date(`${result.desde}T12:00:00Z`);
    for (let day = 1; day <= 6; day++) {
        const current = new Date(date); current.setUTCDate(date.getUTCDate() + day - 1);
        expect(result.clases.filter(row => row.dias.includes(day)).map(row => row.asignacionId))
            .toEqual(base().filter(row => effectiveClass(row, period, current.toISOString().slice(0, 10))).map(row => row.id_detalle));
    }
});

test('días discontinuos, vigencia particular y horario especial cero no se inventan ni se omiten', async () => {
    const row = { ...assignment(105, 1, 5, '13:35:30', '14:15:30'), observacion: encodeObservation({
        dias_semana: [1, 3, 5], fecha_inicio: '2099-12-08', fecha_final: '2099-12-11',
        horario_especial: true, tipo_asignacion: 'NO APLICA', creditos: 0
    }, 'Nota preservada') };
    db.detalle_periodo.findAll.mockResolvedValue([row]);
    expect((await service.classes(teacher, 'D1', fecha)).clases).toEqual([expect.objectContaining({
        asignacionId: 105, dias: [3, 5], inicio: '13:35:30', fin: '14:15:30', creditos: 0
    })]);
});

test('periodos vencidos o futuros, fechas SAP y asignaciones inválidas no ocupan semanas ajenas', async () => {
    const source = [
        { ...assignment(101, 1, 4, '13:00', '13:50'), id_periodo: 'OLD' },
        { ...assignment(102, 1, 4, '13:00', '13:50'), id_periodo: 'FUTURE' },
        { ...assignment(103, 1, 4, '13:00', '13:50'), observacion: '[SAP 2099-12-08 2099-12-09]' },
        { ...assignment(104, 1, 4, '13:00', '13:50'), docenteId: 'D2' },
        assignment(105, 1, 4, '15:00', '14:00')
    ];
    db.detalle_periodo.findAll.mockResolvedValue(source);
    db.periodos.findAll.mockResolvedValue([period,
        { id_periodo: 'OLD', fecha_inicio: '2099-01-01', fecha_final: '2099-03-31' },
        { id_periodo: 'FUTURE', fecha_inicio: '2100-01-01', fecha_final: '2100-03-31' }]);
    expect((await service.classes(teacher, 'D1', fecha)).clases).toEqual([expect.objectContaining({ asignacionId: 103, dias: [2, 3] })]);
});

test('asociaciones curriculares generales mantienen cada identidad física sin fusionar asignaciones', async () => {
    const row = assignment(101, 1, 4, '13:00', '13:50');
    db.detalle_periodo.findAll.mockResolvedValue([row, { ...row, id_detalle: 202, id_ccb: 999 }]);
    expect((await service.classes(teacher, 'D1', fecha)).clases.map(row => row.asignacionId)).toEqual([101, 202]);
});

test.each([null, undefined, '', '3'])('un crédito de catálogo %p no se convierte indiscriminadamente en cero', async value => {
    const row = assignment(101, 1, 4, '13:00', '13:50'); row.ccb.clase.creditos = value;
    db.detalle_periodo.findAll.mockResolvedValue([row]);
    expect((await service.classes(teacher, 'D1', fecha)).clases[0].creditos).toBeNull();
});

test.each([{ roleId: 3, userId: 'D1' }, { roleId: 2, userId: 'D2' }])('perfil ajeno no obtiene asignaciones: %j', async actor => {
    await expect(service.classes(actor, 'D1', fecha)).rejects.toMatchObject({ status: 403 });
    expect(db.detalle_periodo.findAll).not.toHaveBeenCalled();
});
test.each(['2099-02-30', '', undefined])('fecha inválida %p se rechaza antes de consultar', async value => {
    await expect(service.classes(teacher, 'D1', value)).rejects.toMatchObject({ status: 400 });
    expect(db.detalle_periodo.findAll).not.toHaveBeenCalled();
});

let server, url;
beforeAll(async () => {
    const app = express(); app.use('/api/horario', router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/api/horario/classes?docenteId=D1&fecha=${fecha}`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); });
test.each([['D1', 2, 200], ['ADMIN', 1, 200], ['D2', 2, 403], ['D1', 3, 403], ['', 2, 401]])(
    'router real: usuario %s rol %s recibe %s con autenticación sintética', async (user, role, status) => {
        const response = await fetch(url, { headers: user ? { 'x-test-user': user, 'x-test-role': String(role) } : {} });
        expect(response.status).toBe(status);
        if (status === 200) expect((await response.json()).clases).toHaveLength(4);
        else expect(db.detalle_periodo.findAll).not.toHaveBeenCalled();
    }
);
test('HTTP devuelve fallo genérico sin detalles SQL ni aparente éxito', async () => {
    db.detalle_periodo.findAll.mockRejectedValueOnce(new Error('SQL synthetic internal detail'));
    const response = await fetch(url, { headers: { 'x-test-user': 'D1' } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: 'No se pudo consultar la ocupación académica.' });
});
