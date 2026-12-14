'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'),
    terna: { findAll: jest.fn() },
    facultad: { findAll: jest.fn() },
    periodos: { findByPk: jest.fn(), findAll: jest.fn() },
    docente: { findAll: jest.fn() },
    clases: { findAll: jest.fn() },
    carrera_clase_bloque: { findAll: jest.fn() },
    detalle_periodo: { findAll: jest.fn(), bulkCreate: jest.fn() },
    horario_disponibilidad: { findAll: jest.fn() },
    sequelize: { transaction: jest.fn(), getQueryInterface: jest.fn() }
}));

const db = require('../app/config/db');
const parser = require('../app/services/cargaImportParser');
const service = require('../app/services/cargaImportService');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { execFileSync } = require('node:child_process');
const controller = require('../app/controllers/cargaImportController');

const row = {
    docenteId: '9599', nombre_docente: 'Ariel', codigo: 'INF1-IF101', nombre_clase: 'Informática I',
    seccion: '0801A', fecha_inicio: '2026-09-16', fecha_final: '2026-12-19',
    hora_inicio: '08:00', hora_final: '08:50', dias: 'LUN MIE', campus: 'SAP', observacion: 'NO'
};

const otherCareerRow = {
    ...row, docenteId: '000', nombre_docente: 'Otro docente', codigo: 'IND1-IN102', nombre_clase: 'Procesos industriales'
};

function mockCareerCatalog() {
    db.clases.findAll.mockResolvedValue([
        { id_clase: 'IF101', nombre_clase: row.nombre_clase },
        { id_clase: 'IN102', nombre_clase: otherCareerRow.nombre_clase }
    ]);
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IN102', facultadId: 'IND', id_bloque: 2 },
        { id_ccb: 3, id_clase: 'IF101', facultadId: 'IND', id_bloque: 3 }
    ]);
}

async function pdfFile(rows) {
    const doc = new PDFDocument();
    const chunks = [];
    const result = new Promise((resolve, reject) => {
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks).toString('base64')));
        doc.on('error', reject);
    });
    rows.forEach((item, index) => doc.text([
        `#${index + 1} - ${item.docenteId} : ${item.nombre_docente}`,
        `${item.codigo} - ${item.nombre_clase}`,
        `Sección: ${item.seccion}`,
        `Fechas: ${item.fecha_inicio} - ${item.fecha_final}`,
        `Hora: ${item.hora_inicio} - ${item.hora_final}`,
        `Días: ${item.dias}`,
        `Campus: ${item.campus}`,
        `Observación: ${item.observacion}`
    ].join('\n')));
    doc.end();
    return result;
}

beforeEach(() => {
    jest.resetAllMocks();
    db.terna.findAll.mockResolvedValue([]);
    db.facultad.findAll.mockResolvedValue([]);
    db.periodos.findAll.mockResolvedValue([{ id_periodo: 'III-2026', fecha_inicio: '2026-09-01', fecha_final: '2026-12-31' }]);
    db.periodos.findByPk.mockResolvedValue({ fecha_inicio: '2026-09-01', fecha_final: '2026-12-31' });
    db.docente.findAll.mockResolvedValue([{ docenteId: '9599', nombre: 'Ariel', estadoDocente: 1 }]);
    db.clases.findAll.mockResolvedValue([{ id_clase: 'IF101', nombre_clase: 'Informática I' }]);
    db.carrera_clase_bloque.findAll.mockResolvedValue([{ id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 }]);
    db.detalle_periodo.findAll.mockResolvedValue([]);
    db.horario_disponibilidad.findAll.mockResolvedValue([1, 2, 3, 4, 5, 6].map(dia => ({
        docenteId: '9599', dia, franja_inicio: '00:00:00', franja_fin: '23:59:00', tipo: 'clase', disponible: 1, fecha: null
    })));
    db.sequelize.getQueryInterface.mockReturnValue({ describeTable: jest.fn().mockResolvedValue({ observacion: {} }) });
    db.sequelize.transaction.mockImplementation(async (options, callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
});

test('preview works on legacy schemas without selecting the missing observation column', async () => {
    db.sequelize.getQueryInterface.mockReturnValue({ describeTable: jest.fn().mockResolvedValue({ id_detalle: {} }) });
    const result = await service.prepare([row], 'III-2026', 'INF');
    const query = db.detalle_periodo.findAll.mock.calls[0][0];
    expect(query.attributes).not.toContain('observacion');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.filas[0].advertencias.join(' ')).toContain('Falta actualizar la base de datos');
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('confirmation reports the missing migration before attempting an insert', async () => {
    db.sequelize.getQueryInterface.mockReturnValue({ describeTable: jest.fn().mockResolvedValue({ id_detalle: {} }) });
    await expect(service.confirm([row], 'III-2026', 'INF')).rejects.toMatchObject({
        status: 503, message: expect.stringContaining('npm run migrate:secciones')
    });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('all careers expands shared subjects and preserves destinations without false teacher conflicts', async () => {
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IF101', facultadId: 'IND', id_bloque: 2 }
    ]);
    const preview = await service.prepare([row], 'III-2026', '*');
    expect(db.carrera_clase_bloque.findAll.mock.calls[0][0]).not.toHaveProperty('where');
    expect(preview.filas[0].errores).toEqual([]);
    expect(preview.filas[0].destinos).toEqual(['INF · Bloque 1', 'IND · Bloque 2']);
    expect(preview.registros).toHaveLength(4);
    const result = await service.confirm([row], 'III-2026', '*');
    expect(result.insertados).toBe(4);
    db.detalle_periodo.findAll.mockResolvedValue(preview.registros);
    expect(await service.confirm([row], 'III-2026', '*')).toEqual({ insertados: 0, duplicados: 4 });
});

test('all careers still rejects simultaneous assignments of one teacher to different subjects', async () => {
    db.clases.findAll.mockResolvedValue([{ id_clase: 'IF101' }, { id_clase: 'IN102' }]);
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IN102', facultadId: 'IND', id_bloque: 2 }
    ]);
    await expect(service.confirm([row, { ...row, codigo: 'IND1-IN102' }], 'III-2026', '*'))
        .rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('all careers reports subjects that have no destination in the catalog', async () => {
    db.carrera_clase_bloque.findAll.mockResolvedValue([]);
    const result = await service.prepare([row], 'III-2026', '*');
    expect(result.filas[0].errores).toContain('Asignatura sin bloque en ninguna carrera del catálogo.');
    expect(result.registros).toEqual([]);
});

const eveningRow = { ...row, seccion: '1702', dias: 'LUN MAR MIE JUE', hora_inicio: '17:00', hora_final: '17:50' };
const manualAssignment = {
    id_periodo: 'III-2026', id_ccb: 1, docenteId: '5722', seccion: '1701', dia_inicio: 1, dia_final: 4,
    hora_inicio: '17:00:00', hora_final: '17:50:00'
};

test('like manual assignment, another teacher may teach a parallel section of the same class', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([manualAssignment]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.registros).toHaveLength(1);
    expect(result.registros.map(record => [record.dia_inicio, record.dia_final])).toEqual([[1, 4]]);
    expect(await service.confirm([eveningRow], 'III-2026', 'INF')).toEqual({ insertados: 1, duplicados: 0 });
});

test('parallel sections of the same class in the file do not conflict when their teachers differ', async () => {
    db.docente.findAll.mockResolvedValue([
        { docenteId: '9599', nombre: 'Ariel', estadoDocente: 1 },
        { docenteId: '5722', nombre: 'Otro docente', estadoDocente: 1 }
    ]);
    db.horario_disponibilidad.findAll.mockResolvedValue(['9599', '5722'].flatMap(docenteId =>
        [1, 2, 3, 4].map(dia => ({ docenteId, dia, franja_inicio: '17:00', franja_fin: '17:50', tipo: 'clase', disponible: 1, fecha: null }))));
    const result = await service.confirm([
        eveningRow, { ...eveningRow, docenteId: '5722', nombre_docente: 'Otro docente', seccion: '1703' }
    ], 'III-2026', 'INF');
    expect(result.insertados).toBe(2);
});

test('a teacher assigned to another section remains a real conflict on each overlapping day', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([{ ...manualAssignment, docenteId: '9599' }]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.registros).toEqual([]);
    expect(result.filas[0].errores).toHaveLength(4);
    for (const day of ['LUN', 'MAR', 'MIE', 'JUE']) {
        expect(result.filas[0].errores).toContainEqual(expect.stringContaining('(' + day + ' 17:00)'));
        expect(result.filas[0].clasificacion).toBe('Duplicidad');
    }
    await expect(service.confirm([eveningRow], 'III-2026', 'INF')).rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('two simultaneous file sections cannot reuse the same teacher', async () => {
    const result = await service.prepare([eveningRow, { ...eveningRow, seccion: '1703' }], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.filas[1].errores).toHaveLength(4);
    expect(result.filas[1].errores.every(error => /Duplicidad|se superpone|Conflicto en el bloque/.test(error))).toBe(true);
    expect(result.registros).toHaveLength(1);
});

test('otra clase del mismo bloque con docente diferente permite persistir con advertencia académica', async () => {
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IF102', facultadId: 'INF', id_bloque: 1 }
    ]);
    db.detalle_periodo.findAll.mockResolvedValue([{ ...manualAssignment, id_ccb: 2 }]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.filas[0].clasificacion).toBe('Válida');
    expect(result.filas[0].advertencias).toContainEqual(expect.stringContaining('IF102, sección 1701'));
    expect(result.registros).toHaveLength(1);
    const confirmed = await service.confirm([eveningRow], 'III-2026', 'INF');
    expect(confirmed).toMatchObject({ insertados: 1, advertencias: [expect.stringContaining('Coincidencia académica')] });
});

test.each([
    { teacher: '9599', end: '17:00:00', conflict: false },
    { teacher: '9599', end: '16:59:00', conflict: false },
    { teacher: '5722', end: '17:00:00', conflict: false }
])('manual teacher/block boundary rule: teacher $teacher ending at $end', async ({ teacher, end, conflict }) => {
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IF102', facultadId: 'INF', id_bloque: 1 }
    ]);
    db.detalle_periodo.findAll.mockResolvedValue([{
        ...manualAssignment, id_ccb: 2, docenteId: teacher, hora_inicio: '16:10:00', hora_final: end
    }]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.filas[0].errores.length > 0).toBe(conflict);
    expect(result.registros).toHaveLength(conflict ? 0 : 1);
});

test('a busy teacher in another career and block still conflicts', async () => {
    mockCareerCatalog();
    db.detalle_periodo.findAll.mockResolvedValue([{ ...manualAssignment, id_ccb: 2, docenteId: '9599' }]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.filas[0].errores.every(error => /Duplicidad|se superpone|Conflicto en el bloque/.test(error))).toBe(true);
    expect(result.registros).toEqual([]);
});

test('overlapping hours on unassigned days do not conflict with a manual day range', async () => {
    db.detalle_periodo.findAll.mockResolvedValue([{ ...manualAssignment, docenteId: '9599', dia_inicio: 5, dia_final: 6 }]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.registros).toHaveLength(1);
});

test('academic load can be imported without declared availability', async () => {
    db.horario_disponibilidad.findAll.mockResolvedValue([]);
    const result = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.registros.length).toBeGreaterThan(0);
    expect(db.horario_disponibilidad.findAll).not.toHaveBeenCalled();
    expect(await service.confirm([eveningRow], 'III-2026', 'INF')).toEqual({ insertados: 1, duplicados: 0 });
});

test('importar preserva reservas y declaraciones; advierte del cruce y bloquea mediante la asignación real', async () => {
    const defense = { fecha: '2026-09-21', inicio: '17:00', fin: '17:50', docentes: ['9599'] };
    db.terna.findAll.mockResolvedValue([{ ternaId: 700, defensa: defense }]);
    const preview = await service.prepare([eveningRow], 'III-2026', 'INF');
    expect(preview.filas[0].errores).toEqual([]);
    expect(preview.filas[0].advertencias.join(' ')).toContain('Conflicto con defensa de terna 700');
    expect(await service.confirm([eveningRow], 'III-2026', 'INF')).toMatchObject({ insertados: 1, duplicados: 0,
        advertencias: [expect.stringContaining('Conflicto con defensa de terna 700')] });
    const inserted = db.detalle_periodo.bulkCreate.mock.calls[0][0];
    const { effectiveClass } = require('../app/services/availabilityRules');
    expect(inserted.some(record => effectiveClass(record, null, defense.fecha))).toBe(true);
    expect(inserted.every(record => record.id_detalle === undefined)).toBe(true);
    expect(defense).toEqual({ fecha: '2026-09-21', inicio: '17:00', fin: '17:50', docentes: ['9599'] });
    expect(db.horario_disponibilidad.findAll).not.toHaveBeenCalled();
    expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({ lock: 'UPDATE', order: [['docenteId', 'ASC']] }));
});

test('partial availability does not restrict academic assignments', async () => {
    db.horario_disponibilidad.findAll.mockResolvedValue([
        { docenteId: '9599', dia: 1, franja_inicio: '17:00:00', franja_fin: '17:30:00', tipo: 'clase', disponible: 1, fecha: null }
    ]);
    const result = await service.prepare([{ ...eveningRow, dias: 'LUN' }], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.registros.length).toBeGreaterThan(0);
    expect(db.horario_disponibilidad.findAll).not.toHaveBeenCalled();
});

test.each([1, 2])('a teacher may teach multiple classes in block %s when their times do not overlap', async block => {
    db.clases.findAll.mockResolvedValue([{ id_clase: 'IF101' }, { id_clase: 'IF102' }]);
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IF102', facultadId: 'INF', id_bloque: block }
    ]);
    const result = await service.confirm([eveningRow, {
        ...eveningRow, codigo: 'INF1-IF102', seccion: '1751', hora_inicio: '17:50', hora_final: '18:40'
    }], 'III-2026', 'INF');
    expect(result.insertados).toBe(2);
});

test.each([1, 2])('a teacher cannot teach overlapping classes even when the second class belongs to block %s', async block => {
    db.clases.findAll.mockResolvedValue([{ id_clase: 'IF101' }, { id_clase: 'IF102' }]);
    db.carrera_clase_bloque.findAll.mockResolvedValue([
        { id_ccb: 1, id_clase: 'IF101', facultadId: 'INF', id_bloque: 1 },
        { id_ccb: 2, id_clase: 'IF102', facultadId: 'INF', id_bloque: block }
    ]);
    const result = await service.prepare([eveningRow, {
        ...eveningRow, codigo: 'INF1-IF102', seccion: '1731', hora_inicio: '17:30', hora_final: '18:20'
    }], 'III-2026', 'INF');
    expect(result.filas[1].errores.every(error => /Duplicidad|se superpone|Conflicto en el bloque/.test(error))).toBe(true);
    expect(result.filas[1].errores).toHaveLength(4);
    await expect(service.confirm([eveningRow, {
        ...eveningRow, codigo: 'INF1-IF102', seccion: '1731', hora_inicio: '17:30', hora_final: '18:20'
    }], 'III-2026', 'INF')).rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test.each([
    { tipo: 'clase', disponible: 0, fecha: null },
    { tipo: 'defensa', disponible: 1, fecha: null },
    { tipo: 'clase', disponible: 1, fecha: '2026-09-21' }
])('academic assignments are independent of declared slot type: %j', async fields => {
    db.horario_disponibilidad.findAll.mockResolvedValue([{
        docenteId: '9599', dia: 1, franja_inicio: '17:00', franja_fin: '17:50', ...fields
    }]);
    const result = await service.prepare([{ ...eveningRow, dias: 'LUN' }], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.registros.length).toBeGreaterThan(0);
    expect(db.horario_disponibilidad.findAll).not.toHaveBeenCalled();
});

test('the preview only validates and displays classes belonging to the selected career', async () => {
    mockCareerCatalog();
    const result = await service.prepare([otherCareerRow, row], 'III-2026', 'INF');
    expect(db.carrera_clase_bloque.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { facultadId: 'INF' } }));
    expect(result.omitidas).toBe(1);
    expect(result.filas).toHaveLength(1);
    expect(result.filas[0]).toMatchObject({ fila: 2, codigo: row.codigo, errores: [], destinos: ['INF · Bloque 1'] });
    expect(result.registros).toHaveLength(2);
    expect(result.registros.every(record => record.id_ccb === 1)).toBe(true);
});

test('confirmation filters foreign rows again even if the client forges their destinations', async () => {
    mockCareerCatalog();
    const result = await service.confirm([row, { ...otherCareerRow, destinos: ['INF · Bloque 1'], errores: [] }], 'III-2026', 'INF');
    expect(result).toEqual({ insertados: 2, duplicados: 0 });
    const [inserted] = db.detalle_periodo.bulkCreate.mock.calls[0];
    expect(inserted.every(record => record.id_ccb === 1 && record.docenteId === row.docenteId)).toBe(true);
});

test('shared classes only generate schedules in the selected career blocks', async () => {
    mockCareerCatalog();
    const result = await service.prepare([row], 'III-2026', 'IND');
    expect(result.omitidas).toBe(0);
    expect(result.filas[0]).toMatchObject({ errores: [], destinos: ['IND · Bloque 3'] });
    expect(result.registros).toHaveLength(2);
    expect(result.registros.every(record => record.id_ccb === 3)).toBe(true);
});

test('an unrelated file returns an empty preview and cannot confirm an import', async () => {
    mockCareerCatalog();
    const result = await service.prepare([otherCareerRow], 'III-2026', 'INF');
    expect(result).toMatchObject({ filas: [], registros: [], duplicados: 0, omitidas: 1 });
    await expect(service.confirm([otherCareerRow], 'III-2026', 'INF')).rejects.toMatchObject({
        status: 400, message: expect.stringContaining('No se encontraron clases')
    });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test.each(['pdf', 'xlsx'])('the %s file only contributes classes from the selected career to the preview', async extension => {
    mockCareerCatalog();
    const rows = [otherCareerRow, row];
    const archivo = extension === 'pdf' ? await pdfFile(rows) : await parser.writeExcel(rows);
    // PDF.js importa su worker dinámicamente; Node lo ejecuta fuera de la VM CommonJS de Jest.
    const parsed = extension === 'pdf' ? JSON.parse(execFileSync(process.execPath, ['-e', `
        (async () => {
            const { readFile } = require(process.argv[1]);
            const archivo = require('node:fs').readFileSync(0, 'utf8');
            process.stdout.write(JSON.stringify(await readFile('carga.pdf', archivo)));
        })().catch(error => { process.stderr.write(error.message); process.exitCode = 1; });
    `, require.resolve('../app/services/cargaImportParser')], { input: archivo, encoding: 'utf8' }))
        : await parser.readFile('carga.xlsx', archivo);
    const result = await service.prepare(parsed, 'III-2026', 'INF');
    expect(result.filas).toEqual([expect.objectContaining({ codigo: row.codigo, errores: [], destinos: ['INF · Bloque 1'] })]);
    expect(result.registros).toHaveLength(2);
    expect(result.omitidas).toBe(1);
});

test('the preview endpoint returns only filtered classes and the omitted count', async () => {
    mockCareerCatalog();
    const archivo = await parser.writeExcel([otherCareerRow, row]);
    const req = { body: { nombre: 'carga.xlsx', archivo, id_periodo: 'III-2026', facultadId: 'INF' } };
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    await controller.preview(req, res);
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({
        filas: [expect.objectContaining({ codigo: row.codigo, errores: [], destinos: ['INF · Bloque 1'] })],
        registros: 2, omitidas: 1
    }));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('parses SAP assignments across page headers and preserves nonconsecutive days', () => {
    const rows = parser.parseSapText(`#1 - 9599 : Ariel
Creditos: 3 Clases: 1
INF1-IF101 - Informática I
5/10/26, 4:31 p.m.UNICAH - Universidad Católica de Honduras
https://registro.cp.unicah.net/pages/alistadocentes.php?ver=123
Sección: 0801AEstado: Confirmado
Fechas: 2026-09-16 - 2026-12-19Campus: SAP
Hora: 08:00 - 08:50Creditos: 3
Tipo de asignación: ASIGNADODias: LUN - MIE - - -
Observación: NO`);
    expect(rows).toEqual([{ ...row, creditos: '3', tipo_asignacion: 'ASIGNADO' }]);
});

test('Excel round trip preserves teacher codes, accented names, section suffixes and dates', async () => {
    const file = await parser.writeExcel([row]);
    const rows = await parser.readFile('carga.xlsx', file);
    expect(rows).toEqual([{ ...row, creditos: '', tipo_asignacion: '', horario_especial: '' }]);
});

test('reads native Excel dates and times without shifting sparse columns', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Carga');
    sheet.addRow(parser.COLUMNS);
    const values = { ...row, nombre_docente: '', campus: '', observacion: '', creditos: '', tipo_asignacion: '', horario_especial: '' };
    sheet.addRow(parser.COLUMNS.map(key => values[key]));
    sheet.getCell('F2').value = new Date('2026-09-16T00:00:00Z');
    sheet.getCell('G2').value = new Date('2026-12-19T00:00:00Z');
    sheet.getCell('H2').value = 8 / 24;
    sheet.getCell('H2').numFmt = 'hh:mm';
    sheet.getCell('I2').value = new Date('1899-12-30T08:50:00Z');
    sheet.getCell('I2').numFmt = 'hh:mm';
    const file = Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');
    expect(await parser.readFile('carga.xlsx', file)).toEqual([values]);
});

test('does not treat spreadsheet formula text as executable Excel on export', async () => {
    const file = await parser.writeExcel([{ ...row, nombre_docente: '=HYPERLINK("https://example.test")' }]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(file, 'base64'));
    expect(workbook.worksheets[0].getCell('B2').type).toBe(ExcelJS.ValueType.String);
});

test('a failed bulk insert rejects confirmation and uses the managed transaction', async () => {
    db.detalle_periodo.bulkCreate.mockRejectedValue(new Error('Insert failed'));
    await expect(service.confirm([row], 'III-2026', 'INF')).rejects.toThrow('Insert failed');
    expect(db.sequelize.transaction).toHaveBeenCalledWith({
        isolationLevel: db.Sequelize.Transaction.ISOLATION_LEVELS.READ_COMMITTED
    }, expect.any(Function));
    expect(db.detalle_periodo.bulkCreate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({
        transaction: expect.objectContaining({ LOCK: { UPDATE: 'UPDATE' } })
    }));
});

test('rejects unsupported and malformed files', async () => {
    await expect(parser.readFile('carga.exe', Buffer.from('not a pdf').toString('base64'))).rejects.toThrow('Selecciona');
    await expect(parser.readFile('carga.pdf', '%%%')).rejects.toThrow('válido');
});

test('generates only the listed weekdays and keeps source dates and campus', async () => {
    const result = await service.prepare([row], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual([]);
    expect(result.registros.map(record => record.dia_inicio)).toEqual([1, 3]);
    expect(result.registros[0].observacion).toContain('[SAP 2026-09-16 2026-12-19] Campus: SAP');
});

test('rechaza docentes inexistentes y conserva la vigencia SAP aunque atraviese el per?odo', async () => {
    const result = await service.prepare([{ ...row, docenteId: '000', fecha_final: '2027-01-01' }], 'III-2026', 'INF');
    expect(result.filas[0].errores).toEqual(['Docente inexistente o inactivo.']);
    expect(result.registros).toEqual([]);
});

test('reimporting an identical schedule is idempotent', async () => {
    const first = await service.prepare([row], 'III-2026', 'INF');
    db.detalle_periodo.findAll.mockResolvedValue(first.registros);
    const second = await service.confirm([row], 'III-2026', 'INF');
    expect(second).toEqual({ insertados: 0, duplicados: 2 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('a conflict cancels the entire confirmation before any bulk insert', async () => {
    await expect(service.confirm([row, { ...row, seccion: '0802' }], 'III-2026', 'INF')).rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('overlapping times in separate date ranges do not conflict', async () => {
    const first = { ...row, fecha_final: '2026-10-01' };
    const second = { ...row, fecha_inicio: '2026-10-02', seccion: '0802' };
    const result = await service.confirm([first, second], 'III-2026', 'INF');
    expect(result.insertados).toBe(4);
    expect(db.detalle_periodo.bulkCreate).toHaveBeenCalledTimes(1);
});

test('a missing target period cannot be silently replaced with the latest one', async () => {
    db.periodos.findByPk.mockResolvedValue(null);
    await expect(service.confirm([row], 'III-2026', 'INF')).rejects.toMatchObject({ status: 400 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});
