'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    ...Object.fromEntries(['terna', 'facultad', 'docente', 'clases', 'carrera_clase_bloque', 'detalle_periodo', 'periodos']
        .map(key => [key, { findAll: jest.fn(), findByPk: jest.fn(), findOne: jest.fn(), bulkCreate: jest.fn() }])),
    sequelize: { transaction: jest.fn(), getQueryInterface: jest.fn() }
}));
const db = require('../app/config/db');
const service = require('../app/services/cargaImportService');
const { effectiveSchedule, publicAssignment } = require('../app/services/classScheduleService');
const period = { id_periodo: 'SYNTH', fecha_inicio: '2026-09-16', fecha_final: '2026-12-19' };
const rows = [
    [176, '1301', '13:00', '13:50', 'LUN MAR MIE JUE'],
    [169, '1301', '13:00', '16:50', 'VIE'],
    [167, '1401', '14:00', '14:50', 'LUN MAR MIE JUE'],
    [150, '1501', '15:00', '15:50', 'LUN MAR MIE JUE']
].map(([ccb, seccion, hora_inicio, hora_final, dias]) => ({ docenteId: 'SYNTH-T', codigo: `C${ccb}`,
    seccion, hora_inicio, hora_final, dias, fecha_inicio: period.fecha_inicio, fecha_final: period.fecha_final,
    creditos: '3', tipo_asignacion: 'ASIGNADO', campus: 'SAP', observacion: 'Texto original SAP' }));

beforeEach(() => {
    jest.clearAllMocks();
    db.periodos.findByPk.mockResolvedValue(period); db.periodos.findAll.mockResolvedValue([period]);
    db.periodos.findOne.mockResolvedValue(period);
    db.docente.findAll.mockResolvedValue([{ docenteId: 'SYNTH-T', estadoDocente: 1 }]);
    db.clases.findAll.mockResolvedValue(rows.map(row => ({ id_clase: row.codigo, creditos: 3, TipoClase: 1 })));
    db.carrera_clase_bloque.findAll.mockResolvedValue(rows.map(row => ({ id_ccb: Number(row.codigo.slice(1)), id_clase: row.codigo, facultadId: 'INF', id_bloque: 1 })));
    db.detalle_periodo.findAll.mockResolvedValue([]); db.terna.findAll.mockResolvedValue([]);
    db.sequelize.getQueryInterface.mockReturnValue({ describeTable: async () => ({ observacion: {} }) });
    db.sequelize.transaction.mockImplementation(async (options, fn) => fn({ LOCK: { UPDATE: 'UPDATE' } }));
});

test('consulta real de secciones conserva cuatro identidades y metadatos después de persistir', async () => {
    const preview = await service.prepare(rows, period.id_periodo, 'INF');
    const records = preview.registros.map((row, index) => ({ ...row, id_detalle: [340, 344, 345, 349][index],
        ccb: { id_ccb: row.id_ccb, facultadId: 'INF', id_bloque: 1,
            clase: { id_clase: row.id_clase, creditos: 3, nombre_clase: row.id_clase } } }));
    db.detalle_periodo.findAll.mockResolvedValue(records);
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    await require('../app/controllers/seccionesController').get({ query: { id_periodo: period.id_periodo, docenteId: 'SYNTH-T' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    const result = res.send.mock.calls[0][0]; expect(result).toHaveLength(4);
    expect(result.flatMap(row => row.dias_semana)).toHaveLength(13);
    expect(result.every(row => row.observacion.includes('Texto original SAP'))).toBe(true);
});

test('días discontinuos se guardan como rangos contiguos separados sin inventar días', async () => {
    const preview = await service.prepare([{ ...rows[0], dias: 'LUN MAR JUE SAB' }], period.id_periodo, 'INF');
    expect(preview.registros.map(row => [row.dia_inicio, row.dia_final])).toEqual([[1, 2], [4, 4], [6, 6]]);
    const effective = preview.registros.flatMap(row => effectiveSchedule(row, period).dias_semana);
    expect(effective).toEqual([1, 2, 4, 6]);
    db.detalle_periodo.findAll.mockResolvedValue(preview.registros);
    expect(await service.confirm([{ ...rows[0], dias: 'LUN MAR JUE SAB' }], period.id_periodo, 'INF')).toEqual({ insertados: 0, duplicados: 4 });
});

test('una modificación de metadatos no se trata como reintento idéntico ni se persiste parcialmente', async () => {
    const preview = await service.prepare(rows, period.id_periodo, 'INF');
    db.detalle_periodo.findAll.mockResolvedValue(preview.registros);
    await expect(service.confirm([{ ...rows[0], observacion: 'Nota modificada' }], period.id_periodo, 'INF')).rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('cuatro asignaciones conservan trece segmentos diarios y doce créditos', async () => {
    const preview = await service.prepare(rows, period.id_periodo, 'INF');
    expect(preview.filas.every(row => !row.errores.length)).toBe(true);
    expect(preview.registros).toHaveLength(4);
    expect(preview.registros.map(row => [row.id_ccb, row.dia_inicio, row.dia_final])).toEqual([
        [176, 1, 4], [169, 5, 5], [167, 1, 4], [150, 1, 4]
    ]);
    expect(preview.registros.flatMap(row => effectiveSchedule(row, period).dias_semana)).toHaveLength(13);
    expect(preview.registros.map(row => publicAssignment(row, period)).reduce((total, row) => total + row.creditos, 0)).toBe(12);
    expect(publicAssignment(preview.registros[1], period).horario_especial).toBe(true);
    expect(await service.confirm(rows, period.id_periodo, 'INF')).toMatchObject({ insertados: 4 });
    expect(db.detalle_periodo.bulkCreate.mock.calls[0][0]).toEqual(preview.registros);
    db.detalle_periodo.findAll.mockResolvedValue(preview.registros);
    expect(await service.confirm(rows, period.id_periodo, 'INF')).toEqual({ insertados: 0, duplicados: 13 });
});
