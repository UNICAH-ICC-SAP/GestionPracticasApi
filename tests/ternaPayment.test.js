'use strict';

jest.mock('../app/config/db', () => Object.fromEntries(['terna', 'detalleTerna', 'alumno', 'docente', 'facultad', 'periodos'].map(key => [key, { findAll: jest.fn() }])));
const db = require('../app/config/db');
const service = require('../app/services/ternaPaymentService');
const ExcelJS = require('exceljs');
const admin = { userId: 'admin', roleId: 1 };
const filters = { desde: '2099-12-01', hasta: '2099-12-31', periodo: '', carrera: '', docente: '', estado: '' };
let ternas;
let details;
beforeEach(() => {
    jest.resetAllMocks();
    ternas = [1, 2].map(id => ({ ternaId: id, alumnoId: `A${id}`, idEstadoTerna: id === 1 ? 4 : 5,
        defensa: { fecha: id === 1 ? filters.desde : filters.hasta, inicio: '23:00', fin: '23:50', docentes: ['D1', 'D2', 'D3'] } }));
    details = [1, 2].flatMap(ternaId => ['coordina', 'tecnico', 'estilo'].map((rol, i) => ({ ternaId, docenteId: `D${i + 1}`, rol })));
    db.terna.findAll.mockImplementation(async () => ternas);
    db.detalleTerna.findAll.mockImplementation(async () => details);
    db.alumno.findAll.mockResolvedValue([1, 2].map(id => ({ alumnoId: `A${id}`, nombre: `Alumno sintético ${id}`, facultadId: `F${id}` })));
    db.docente.findAll.mockResolvedValue([1, 2, 3].map(id => ({ docenteId: `D${id}`, nombre: id === 3 ? 'Docente distinto' : 'Nombre igual' })));
    db.facultad.findAll.mockResolvedValue([1, 2].map(id => ({ facultadId: `F${id}`, nombreFacultad: `Carrera ${id}` })));
    db.periodos.findAll.mockResolvedValue([{ id_periodo: 'III-2099', fecha_inicio: filters.desde, fecha_final: filters.hasta }]);
});

test.each([2, 3, 0])('perfil %s no puede consultar ni exportar', async roleId => {
    await expect(service.report({ roleId }, filters)).rejects.toMatchObject({ status: 403 });
    await expect(service.excel({ roleId }, filters, {})).rejects.toMatchObject({ status: 403 });
    expect(db.terna.findAll).not.toHaveBeenCalled();
});

test('agrupa por IDs, conserva funciones y cuenta ternas, defensas y participaciones sin tarifa implícita', async () => {
    details.push({ ...details[0] }); ternas.push({ ...ternas[0] });
    const result = await service.report(admin, filters);
    expect(result.indicadores).toEqual({ ternas: 2, defensas: 2, participaciones: 6, docentes: 3, conTarifa: 0,
        pendientesTarifa: 3, participacionesPendientes: 6, totalCentavos: 0, completo: false });
    expect(result.resumen.map(row => row.docenteId)).toEqual(['D1', 'D2', 'D3']);
    expect(result.detalle[0].integrantes.map(row => row.funcion)).toEqual(['Supervisor', 'Técnico', 'Estilo']);
    expect(result.resumen.every(row => row.importeCentavos === null)).toBe(true);
});

test.each([1, 2, 3, 4, 5])('defensa agendada se incluye independientemente del resultado académico o estado %s', async estado => {
    ternas[0].idEstadoTerna = estado;
    expect((await service.report(admin, filters)).indicadores.ternas).toBe(2);
});

test('sin defensa y canceladas se excluyen, incluso tras consulta y al exportar', async () => {
    const before = await service.report(admin, filters, { D1: '525', D2: '1000', D3: '1155' });
    expect(before.indicadores.totalCentavos).toBe(536000);
    ternas[0].defensa = null;
    const after = await service.excel(admin, filters, { D1: '525', D2: '1000', D3: '1155' });
    expect(after.reporte.indicadores).toMatchObject({ ternas: 1, participaciones: 3, totalCentavos: 268000 });
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(after.archivo, 'base64'));
    expect(book.getWorksheet('Ternas').rowCount).toBe(2);
});

test('reprogramar cambia la fecha de la programación vigente sin duplicar participaciones', async () => {
    ternas[0].defensa.fecha = '2099-12-20';
    expect((await service.report(admin, filters)).indicadores.participaciones).toBe(6);
    ternas[0].defensa.fecha = '2100-01-01';
    expect((await service.report(admin, filters)).indicadores.participaciones).toBe(3);
});

test.each([
    [{ carrera: 'F1' }, 1, 3], [{ docente: 'D2' }, 2, 2], [{ estado: '5' }, 1, 3],
    [{ periodo: 'III-2099' }, 2, 6], [{ desde: '2099-12-02', hasta: '2099-12-30' }, 0, 0]
])('filtros coherentes e inclusivos: %j', async (changes, ternaCount, participationCount) => {
    const result = await service.report(admin, { ...filters, ...changes }, { D1: '1', D2: '2', D3: '3' });
    expect(result.indicadores.ternas).toBe(ternaCount); expect(result.indicadores.participaciones).toBe(participationCount);
    if (changes.docente) { expect(result.resumen).toHaveLength(1); expect(result.detalle[0].integrantes).toHaveLength(3); }
});

test.each(['-1', 'NaN', 'Infinity', '1.001', 'texto', '1e3', '90071992547409.92', ' ', 1, -1])('tarifa inválida %s', value => {
    expect(() => service.cents(value)).toThrow();
});

test('centavos exactos, cero explícito, ausentes, parcial y sin límite institucional inventado', async () => {
    expect(service.cents('0')).toBe(0); expect(service.cents('0.01')).toBe(1); expect(service.cents('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
    const result = await service.report(admin, filters, { D1: '0', D2: '0.10' });
    expect(result.resumen[0]).toMatchObject({ tarifaCentavos: 0, importeCentavos: 0 });
    expect(result.indicadores).toMatchObject({ totalCentavos: 20, pendientesTarifa: 1, completo: false });
    await expect(service.report(admin, filters, { D1: '90071992547409.91' })).rejects.toMatchObject({ status: 400 });
});

test('exportación parcial contiene advertencia, filtros y no escribe nómina ni datos del docente', async () => {
    const result = await service.excel(admin, filters, {});
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(result.archivo, 'base64'));
    expect(book.getWorksheet('Filtros').getCell('B2').value).toContain('PARCIAL');
    expect(book.getWorksheet('Resumen docentes').getCell('D2').value).toBe('PENDIENTE');
    expect(Object.keys(db.docente)).toEqual(['findAll']);
});

test.each([{ desde: '2099-02-30' }, { hasta: '2000-01-01' }, { estado: 'cancelada' }, { periodo: 'ausente' }])('rechaza filtros inválidos: %j', async changes => {
    await expect(service.report(admin, { ...filters, ...changes })).rejects.toMatchObject({ status: 400 });
});
