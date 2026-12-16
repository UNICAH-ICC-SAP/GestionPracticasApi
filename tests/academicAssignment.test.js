'use strict';

jest.mock('../app/config/db', () => ({
    Sequelize: require('sequelize'), sequelize: { transaction: jest.fn(), getQueryInterface: jest.fn() },
    facultad: { findAll: jest.fn() }, docente: { findAll: jest.fn() }, terna: { findAll: jest.fn() },
    periodos: { findOne: jest.fn(), findByPk: jest.fn(), findAll: jest.fn() }, clases: { findAll: jest.fn() },
    carrera_clase_bloque: { findAll: jest.fn() }, detalle_periodo: { findAll: jest.fn(), create: jest.fn(), bulkCreate: jest.fn(), destroy: jest.fn() }
}));
const db = require('../app/config/db');
const rules = require('../app/services/classScheduleService');
const service = require('../app/services/academicAssignmentService');
const controller = require('../app/controllers/seccionesController');
const importer = require('../app/services/cargaImportService');
const importParser = require('../app/services/cargaImportParser');
const { cases, base } = require('./helpers/academicScenarios');
const period = { id_periodo: 'P', fecha_inicio: '2026-09-07', fecha_final: '2026-12-31' };
const warnedScenarios = ['M07', 'G08', 'T13', 'E06', ...Array.from({ length: 7 }, (_, index) => `CF-0${index + 1}`)];
let rows;
let blocks;
let courses;

function configure(scenario) {
    const all = [...scenario.existing, scenario.candidate];
    blocks = [...new Map(all.map(row => [JSON.stringify([row.facultadId, row.id_bloque, row.id_clase]), row])).values()]
        .map((row, index) => ({ id_ccb: index + 1, facultadId: row.facultadId, id_bloque: row.id_bloque, id_clase: row.id_clase }));
    courses = [...new Map(all.map(row => [row.id_clase, { id_clase: row.id_clase, nombre_clase: row.nombre_clase || row.id_clase,
        creditos: row.creditos, TipoClase: 1 }])).values()];
    rows = scenario.existing.map((row, index) => ({ id_detalle: index + 1, id_periodo: 'P',
        ...row, id_ccb: blocks.find(block => block.facultadId === row.facultadId && block.id_bloque === row.id_bloque && block.id_clase === row.id_clase).id_ccb,
        observacion: rules.encodeObservation({ ...row }, 'Nota original'), save: jest.fn() }));
    return { ...scenario.candidate, id_periodo: 'P' };
}

beforeEach(() => {
    jest.resetAllMocks();
    db.sequelize.transaction.mockImplementation((options, callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
    db.sequelize.getQueryInterface.mockReturnValue({ describeTable: jest.fn().mockResolvedValue({ observacion: {} }) });
    db.facultad.findAll.mockResolvedValue([]);
    db.docente.findAll.mockResolvedValue(['A', 'B'].map(docenteId => ({ docenteId, estadoDocente: 1 })));
    db.terna.findAll.mockResolvedValue([]);
    db.periodos.findOne.mockResolvedValue(period);
    db.periodos.findByPk.mockResolvedValue(period);
    db.periodos.findAll.mockResolvedValue([period]);
    db.clases.findAll.mockImplementation(async () => courses);
    db.carrera_clase_bloque.findAll.mockImplementation(async () => blocks);
    db.detalle_periodo.findAll.mockImplementation(async () => rows);
    db.detalle_periodo.create.mockImplementation(async row => ({ ...row, id_detalle: 900 }));
});

describe.each(cases)('importación $id', scenario => {
    test('preview y confirmación reevalúan las mismas reglas', async () => {
        configure(scenario);
        const input = scenario.candidate;
        const source = { ...input, codigo: `PLAN-${input.id_clase}`,
            dias: (input.dias_semana || Array.from({ length: input.dia_final - input.dia_inicio + 1 }, (_, index) => input.dia_inicio + index))
                .map(day => ['', 'LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB'][day]).join(' '),
            creditos: String(input.creditos), horario_especial: input.horario_especial ? 'SI' : 'NO' };
        const preview = await importer.prepare([source], 'P', input.facultadId);
        if (scenario.kind) {
            expect(preview.filas[0].errores.length).toBeGreaterThan(0);
            await expect(importer.confirm([source], 'P', input.facultadId)).rejects.toMatchObject({ status: 409 });
            expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
        } else {
            expect(preview.filas[0].errores).toEqual([]);
            if (warnedScenarios.includes(scenario.id)) expect(preview.filas[0].advertencias).toContainEqual(expect.stringContaining('Coincidencia académica'));
            const result = await importer.confirm([source], 'P', input.facultadId);
            expect(result.insertados).toBe(preview.registros.length);
            if (warnedScenarios.includes(scenario.id)) expect(result.advertencias).toContainEqual(expect.stringContaining('Coincidencia académica'));
        }
    });
});

describe.each(cases)('$id', scenario => {
    test('regla temporal y académica aislada', () => {
        const next = rules.effectiveSchedule(scenario.candidate, period);
        const error = rules.scheduleError(next) ? 'DATOS_INVALIDOS' :
            rules.assignmentConflict(next, scenario.existing.map(row => rules.effectiveSchedule(row, period)))?.kind || null;
        expect(error).toBe(scenario.kind);
    });
    test('creación manual con el servicio real y persistencia controlada', async () => {
        const body = configure(scenario);
        if (scenario.kind) {
            await expect(service.saveManual(body)).rejects.toMatchObject({ kind: scenario.kind });
            expect(db.detalle_periodo.create).not.toHaveBeenCalled();
        } else {
            const result = await service.saveManual(body);
            expect(result.registros).toHaveLength(1);
            expect(result.registros[0].id_detalle).toBe(900);
            expect(result.registros[0].horario_especial).toBe(body.horario_especial);
            if (warnedScenarios.includes(scenario.id)) expect(result.warning).toContain('Coincidencia académica');
        }
    });
    test('actualización manual conserva id_detalle y aplica la misma regla', async () => {
        const original = { ...scenario.candidate, hora_inicio: '22:00', hora_final: '22:50' };
        configure({ candidate: scenario.candidate, existing: [...scenario.existing, original] });
        const target = rows[rows.length - 1];
        const body = { ...scenario.candidate, id_periodo: 'P', id_detalle: target.id_detalle };
        if (scenario.kind) {
            await expect(service.saveManual(body, true)).rejects.toMatchObject({ kind: scenario.kind });
            expect(target.save).not.toHaveBeenCalled();
        } else {
            const result = await service.saveManual(body, true);
            expect(target.save).toHaveBeenCalledTimes(1);
            expect(result.registros[0].id_detalle).toBe(target.id_detalle);
            expect(db.detalle_periodo.create).not.toHaveBeenCalled();
            if (warnedScenarios.includes(scenario.id)) expect(result.warning).toContain('Coincidencia académica');
        }
    });
});

test('actualizar por id_detalle conserva identidad, documentación y observación, sin modificar a otro docente de la misma sección', async () => {
    const body = configure({ existing: [base, { ...base, docenteId: 'B' }], candidate: base });
    const result = await service.saveManual({ ...body, id_detalle: 1 }, true);
    expect(rows[0].save).toHaveBeenCalledTimes(1);
    expect(rows[1].save).not.toHaveBeenCalled();
    expect(result.registros[0]).toMatchObject({ id_detalle: 1, id_ccb: rows[0].id_ccb, observacion: 'Nota original' });
    expect(db.detalle_periodo.create).not.toHaveBeenCalled();
});

test('edición heredada ambigua no actualiza varias imparticiones por compartir sección', async () => {
    const body = configure({ existing: [base, { ...base, docenteId: 'B' }], candidate: base });
    await expect(service.saveManual(body, true)).rejects.toMatchObject({ status: 409 });
    rows.forEach(row => expect(row.save).not.toHaveBeenCalled());
});

test('la edición vuelve a validar cambios de días, vigencia y hora contra otras asignaciones', async () => {
    const body = configure({ existing: [base, { ...base, seccion: '0901', hora_inicio: '09:00', hora_final: '09:50' }], candidate: base });
    await expect(service.saveManual({ ...body, id_detalle: 1, hora_inicio: '09:00' }, true)).rejects.toMatchObject({ kind: 'DUPLICIDAD' });
    expect(rows[0].save).not.toHaveBeenCalled();
});

test('consulta todas las vigencias y comparte bloqueos ordenados de facultad y docente', async () => {
    const body = configure({ existing: [base], candidate: { ...base, hora_inicio: '09:00', hora_final: '09:50' } });
    await service.saveManual(body);
    expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.not.objectContaining({ where: expect.anything() }));
    expect(db.facultad.findAll).toHaveBeenCalledWith(expect.objectContaining({ lock: 'UPDATE', order: [['facultadId', 'ASC']] }));
    expect(db.facultad.findAll.mock.invocationCallOrder[0]).toBeLessThan(db.docente.findAll.mock.invocationCallOrder[0]);
});

test('controlador mantiene status y envelope de éxito, y clasifica errores sin detalles internos', async () => {
    const body = configure({ existing: [], candidate: base });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.insert({ body }, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Registros creados exitosamente', registros: expect.any(Array) }));
    db.sequelize.transaction.mockRejectedValue(new Error('internal'));
    await controller.insert({ body }, res);
    expect(res.status).toHaveBeenLastCalledWith(500);
    expect(JSON.stringify(res.json.mock.calls.at(-1))).not.toContain('internal');
});

test('metadatos especiales sobreviven a observaciones y solo ocupan los días y la vigencia efectivos en defensas', () => {
    const { effectiveClass } = require('../app/services/availabilityRules');
    const row = { ...base, dia_inicio: 1, dia_final: 6, observacion: rules.encodeObservation({
        horario_especial: true, dias_semana: [1, 6], fecha_inicio: '2026-12-01', fecha_final: '2027-01-31',
        tipo_asignacion: 'NO APLICA', creditos: 0 }, 'Nota original') };
    const changed = { ...row, observacion: service.replaceObservation(row, 'Nueva nota') };
    expect(rules.scheduleMetadata(changed.observacion)).toEqual(rules.scheduleMetadata(row.observacion));
    expect(rules.publicAssignment(changed).observacion).toBe('Nueva nota');
    expect(effectiveClass(changed, period, '2026-12-07')).toBe(true);
    expect(effectiveClass(changed, period, '2026-12-08')).toBe(false);
    expect(effectiveClass(changed, period, '2027-01-02')).toBe(true);
    expect(effectiveClass(changed, period, '2027-02-01')).toBe(false);
});

test('GET conserva el array y filtros del contrato, y expone días especiales sin codificación interna en observaciones', async () => {
    configure({ existing: [{ ...base, horario_especial: true, dias_semana: [1, 4] }], candidate: base });
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
    await controller.get({ query: { id_periodo: 'P', docenteId: 'A' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith([expect.objectContaining({ id_detalle: 1, observacion: 'Nota original', dias_semana: [1, 4], horario_especial: true })]);
    expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { id_periodo: 'P', docenteId: 'A' } }));
});

test('consulta y valida asignaciones de otros períodos con vigencias concurrentes', async () => {
    const body = configure({ existing: [base], candidate: { ...base, facultadId: 'IND' } });
    rows[0].id_periodo = 'ANTERIOR';
    db.periodos.findAll.mockResolvedValue([period, { ...period, id_periodo: 'ANTERIOR' }]);
    await expect(service.saveManual(body)).rejects.toMatchObject({ kind: 'CONFLICTO_DOCENTE' });
    expect(db.detalle_periodo.create).not.toHaveBeenCalled();
});

test('ocupación general: tres asociaciones preservadas restan una sola franja, sin multiplicar minutos', () => {
    const { subtract } = require('../app/services/availabilityRules');
    const general = [base, { ...base, facultadId: 'IND', id_bloque: 2 }, { ...base, facultadId: 'LAW', id_bloque: 3 }];
    expect(general.every(row => rules.sameOffering(rules.effectiveSchedule(base), rules.effectiveSchedule(row)))).toBe(true);
    const availability = subtract([{ franja_inicio: '08:00', franja_fin: '09:40' }], general.map(row => ({ inicio: row.hora_inicio, fin: row.hora_final })));
    expect(availability).toEqual([{ inicio: '08:50', fin: '09:40' }]);
    expect(general).toHaveLength(3);
});

test('una clase común en otro campus no constituye una impartición compartida', async () => {
    const body = configure({ existing: [base], candidate: { ...base, facultadId: 'IND', campus: 'OTRO' } });
    await expect(service.saveManual(body)).rejects.toMatchObject({ kind: 'CONFLICTO_DOCENTE' });
});

test('el importador revalida entre preview y confirmación y no escribe el lote cuando el estado cambia', async () => {
    configure({ existing: [], candidate: base });
    const source = { ...base, codigo: 'PLAN-ES101', dias: 'LUN MAR MIE JUE' };
    expect((await importer.prepare([source], 'P', 'COMP')).filas[0].errores).toEqual([]);
    configure({ existing: [{ ...base, docenteId: 'A', seccion: 'OTRA' }], candidate: base });
    await expect(importer.confirm([source], 'P', 'COMP')).rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test('sin prueba de tipo no aplica RA-25, y créditos SAP incompatibles no sustituyen el catálogo', async () => {
    configure({ existing: [{ ...base, creditos: 0, horario_especial: true, tipo_asignacion: 'NO APLICA' }],
        candidate: { ...base, facultadId: 'IND', id_clase: 'MT101', creditos: 0 } });
    const source = { ...base, codigo: 'PLAN-MT101', creditos: '0', dias: 'SAB', horario_especial: 'SI',
        tipo_asignacion: '', dia_inicio: 6, dia_final: 6 };
    rows[0].dia_inicio = 6; rows[0].dia_final = 6;
    rows[0].observacion = rules.encodeObservation({ fecha_inicio: base.fecha_inicio, fecha_final: base.fecha_final,
        dias_semana: [6], horario_especial: true, creditos: 0, tipo_asignacion: 'NO APLICA' }, '');
    expect((await importer.prepare([source], 'P', 'IND')).filas[0].clasificacion).toBe('Conflicto docente');
    courses.find(row => row.id_clase === 'MT101').creditos = 3;
    expect((await importer.prepare([{ ...source, tipo_asignacion: 'NO APLICA' }], 'P', 'IND')).filas[0].errores.join(' ')).toContain('créditos SAP');
});

const importRow = row => ({ ...row, codigo: `PLAN-${row.id_clase}`, dias: 'LUN MAR MIE JUE', nombre_docente: 'Nombre SAP sintético' });

test.each(['0801A', 'OTRA'])('coincidencia con sección %s: advertencia sin impedir creación ni confirmación', async seccion => {
    const next = { ...base, id_clase: 'MT101', docenteId: 'B', seccion };
    const body = configure({ existing: [base], candidate: next });
    const result = await service.saveManual(body);
    expect(result.warning).toContain('Coincidencia académica');
    expect(result.registros).toHaveLength(1);
    const preview = await importer.prepare([importRow(next)], 'P', 'COMP');
    expect(preview.filas[0].errores).toEqual([]);
    expect(preview.filas[0].advertencias.filter(message => message.startsWith('Coincidencia académica'))).toHaveLength(1);
    expect(preview.filas[0].advertencias.join(' ')).toContain('LUN, MAR, MIE, JUE');
    expect(preview.filas[0].advertencias.join(' ')).toContain('asignación 1');
    expect(await importer.confirm([importRow(next)], 'P', 'COMP')).toMatchObject({ insertados: 1 });
});

test('una advertencia académica no oculta un conflicto docente posterior ni persiste parcialmente', async () => {
    const next = { ...base, id_clase: 'MT101' };
    const body = configure({ candidate: next, existing: [{ ...base, docenteId: 'B' }, { ...base, facultadId: 'IND' }] });
    await expect(service.saveManual(body)).rejects.toMatchObject({ kind: 'CONFLICTO_DOCENTE' });
    expect(db.detalle_periodo.create).not.toHaveBeenCalled();
    const preview = await importer.prepare([importRow(next)], 'P', 'COMP');
    expect(preview.filas[0].clasificacion).toBe('Conflicto docente');
    expect(preview.filas[0].advertencias.join(' ')).toContain('Coincidencia académica');
    await expect(importer.confirm([importRow(next)], 'P', 'COMP')).rejects.toMatchObject({ status: 409 });
    expect(db.detalle_periodo.bulkCreate).not.toHaveBeenCalled();
});

test.each([{ creditos: 1 }, { tipo_asignacion: 'ASIGNADO' }, { horario_especial: false }, { tipo_asignacion: '' }])(
    'la advertencia de bloque no amplía RA-25: %j', async changes => {
        const next = { ...base, id_clase: 'MT101', creditos: 0, horario_especial: true, tipo_asignacion: 'NO APLICA', ...changes };
        const body = configure({ candidate: next, existing: [{ ...base, creditos: 0, horario_especial: true, tipo_asignacion: 'NO APLICA' }] });
        await expect(service.saveManual(body)).rejects.toMatchObject({ kind: 'CONFLICTO_DOCENTE' });
        const preview = await importer.prepare([{ ...importRow(next), creditos: String(next.creditos), horario_especial: next.horario_especial ? 'SI' : 'NO' }], 'P', 'COMP');
        expect(preview.filas[0].clasificacion).toBe('Conflicto docente');
        expect(preview.filas[0].advertencias.join(' ')).toContain('Coincidencia académica');
    });

test('calendario desconocido de otro docente no convierte una coincidencia no verificable en error de bloque', async () => {
    const body = configure({ candidate: { ...base, id_clase: 'MT101', docenteId: 'B' },
        existing: [{ ...base, fecha_inicio: 'inválida' }] });
    expect(await service.saveManual(body)).toMatchObject({ registros: [expect.any(Object)] });
    const preview = await importer.prepare([importRow(body)], 'P', 'COMP');
    expect(preview.filas[0].errores).toEqual([]);
});

test('se conservan dos asignaciones coincidentes diferentes aunque tengan clase, sección y horas iguales', async () => {
    configure({ candidate: { ...base, id_clase: 'MT101', docenteId: 'B' }, existing: [base, { ...base }] });
    const preview = await importer.prepare([importRow({ ...base, id_clase: 'MT101', docenteId: 'B' })], 'P', 'COMP');
    const warnings = preview.filas[0].advertencias.filter(message => message.startsWith('Coincidencia académica'));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('asignación 1');
    expect(warnings[1]).toContain('asignación 2');
    expect(warnings.every(message => message.includes('LUN, MAR, MIE, JUE'))).toBe(true);
});

test('lote con coincidencia académica conserva origen, días, advertencia y confirma ambas clases', async () => {
    const next = { ...base, id_clase: 'MT101', docenteId: 'B' };
    configure({ candidate: next, existing: [] });
    blocks.push({ id_ccb: 99, facultadId: base.facultadId, id_bloque: base.id_bloque, id_clase: base.id_clase });
    courses.push({ id_clase: base.id_clase, creditos: 3, TipoClase: 1 });
    const source = [importRow(base), importRow(next)];
    const preview = await importer.prepare(source, 'P', 'COMP');
    expect(preview.filas.every(row => !row.errores.length)).toBe(true);
    expect(preview.filas[1].advertencias.filter(message => message.startsWith('Coincidencia académica'))).toEqual([
        expect.stringContaining('fila 1')
    ]);
    expect(await importer.confirm(source, 'P', 'COMP')).toMatchObject({ insertados: 2,
        advertencias: [expect.stringContaining('LUN, MAR, MIE, JUE')] });
});

test('advertencia de nombre SAP y defensa se conservan junto a la coincidencia académica', async () => {
    const next = { ...base, id_clase: 'MT101', docenteId: 'B' };
    const body = configure({ candidate: next, existing: [base] });
    db.terna.findAll.mockResolvedValue([{ ternaId: 90, defensa: { fecha: '2026-09-07', inicio: '08:00', fin: '08:50', docentes: ['B'] } }]);
    const result = await service.saveManual(body);
    expect(result.warning).toContain('Coincidencia académica');
    expect(result.warning).toContain('terna 90');
    const preview = await importer.prepare([importRow(next)], 'P', 'COMP');
    expect(preview.filas[0].advertencias.join(' ')).toMatch(/Nombre en catálogo/);
    expect(preview.filas[0].advertencias.join(' ')).toContain('Conflicto con defensa');
    expect(preview.filas[0].advertencias.join(' ')).toContain('Coincidencia académica');
});

test('clasificación efectiva especial llega a preview, persistencia y Excel sin modificar el campo de origen', async () => {
    configure({ candidate: base, existing: [] });
    const source = { ...importRow(base), horario_especial: '' };
    const inputs = [source, { ...source, dias: 'SAB' }, { ...source, hora_final: '12:00' },
        { ...source, fecha_inicio: '2026-12-01', fecha_final: '2027-01-31' }];
    const classified = [];
    for (const [index, input] of inputs.entries()) {
        const preview = await importer.prepare([input], 'P', 'COMP');
        const row = preview.filas[0];
        expect(row.horario_especial).toBe('');
        expect(row.horario_especial_efectivo).toBe(index !== 0);
        expect(preview.registros.every(record => rules.scheduleMetadata(record.observacion).horario_especial === row.horario_especial_efectivo)).toBe(true);
        classified.push(row);
        await importer.confirm(preview.filas, 'P', 'COMP');
        expect(db.detalle_periodo.bulkCreate.mock.calls.at(-1)[0].every(record =>
            rules.scheduleMetadata(record.observacion).horario_especial === row.horario_especial_efectivo)).toBe(true);
    }
    const file = await importParser.writeExcel(classified);
    const rows = await importParser.readFile('fixture.xlsx', file);
    expect(rows.map(row => row.horario_especial)).toEqual(['NO', 'SI', 'SI', 'SI']);
    expect(importParser.COLUMNS).toHaveLength(15);
});

test('confirmación recalcula la condición especial y no confía en el booleano derivado enviado por el cliente', async () => {
    configure({ candidate: base, existing: [] });
    const source = { ...importRow(base), horario_especial_efectivo: true };
    const preview = await importer.prepare([source], 'P', 'COMP');
    expect(preview.filas[0].horario_especial_efectivo).toBe(false);
    await importer.confirm([source], 'P', 'COMP');
    expect(db.detalle_periodo.bulkCreate.mock.calls[0][0].every(row => !rules.scheduleMetadata(row.observacion).horario_especial)).toBe(true);
});

describe('coordinación con driver sintético de bloqueos (no certifica MySQL)', () => {
    function controlledTransactions() {
        const tails = new Map();
        let identity = 0;
        db.sequelize.transaction.mockImplementation(async (options, callback) => {
            const transaction = { id: ++identity, LOCK: { UPDATE: 'UPDATE' }, releases: [] };
            try { return await callback(transaction); }
            finally { transaction.releases.reverse().forEach(release => release()); }
        });
        const acquire = async (kind, ids, transaction) => {
            for (const id of ids) {
                const key = `${kind}:${id}`;
                const previous = tails.get(key) || Promise.resolve();
                let release;
                tails.set(key, new Promise(done => { release = done; }));
                await previous;
                transaction.releases.push(release);
            }
        };
        db.facultad.findAll.mockImplementation(async options => { await acquire('facultad', options.where.facultadId, options.transaction); return []; });
        db.docente.findAll.mockImplementation(async options => {
            if (options.lock) await acquire('docente', options.where.docenteId, options.transaction);
            return ['A', 'B'].map(docenteId => ({ docenteId, estadoDocente: 1 }));
        });
        db.detalle_periodo.create.mockImplementation(async values => {
            const row = { ...values, id_detalle: rows.length + 1, save: jest.fn() }; rows.push(row); return row;
        });
        db.detalle_periodo.bulkCreate.mockImplementation(async values => {
            values.forEach(value => rows.push({ ...value, id_detalle: rows.length + 1 }));
        });
    }
    test.each(['docente', 'bloque', 'manual-importación', 'confirmaciones'])('revalidación concurrente: %s', async kind => {
        const second = { ...base, id_clase: 'MT101', ...(kind === 'docente' ? { facultadId: 'IND' } : { docenteId: 'B' }) };
        configure({ candidate: second, existing: [] });
        const firstBlock = { id_ccb: 99, facultadId: base.facultadId, id_bloque: base.id_bloque, id_clase: base.id_clase };
        blocks.push(firstBlock); courses.push({ id_clase: base.id_clase, creditos: 3, TipoClase: 1 });
        controlledTransactions();
        const source = { ...base, codigo: 'PLAN-ES101', dias: 'LUN MAR MIE JUE' };
        const results = await Promise.allSettled(kind === 'confirmaciones' ?
            [importer.confirm([source], 'P', 'COMP'), importer.confirm([source], 'P', 'COMP')] :
            [service.saveManual({ ...base, id_periodo: 'P' }), kind === 'manual-importación' ?
                importer.confirm([{ ...source, codigo: 'PLAN-MT101', docenteId: 'B' }], 'P', 'COMP') :
                service.saveManual({ ...second, id_periodo: 'P' })]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(kind === 'docente' ? 1 : 2);
        expect(rows).toHaveLength(kind === 'bloque' || kind === 'manual-importación' ? 2 : 1);
        if (kind === 'bloque') expect(results[1].value.warning).toContain('Coincidencia académica');
        if (kind === 'manual-importación') expect(results[1].value.advertencias).toContainEqual(expect.stringContaining('Coincidencia académica'));
        if (kind === 'confirmaciones') expect(results[1].value).toMatchObject({ insertados: 0, duplicados: 4 });
    });
});

describe('GP-UI-001 UI-08: composición real manual/importador, con persistencia simulada', () => {
    function persist() {
        db.detalle_periodo.create.mockImplementation(async values => {
            const row = { ...values, id_detalle: rows.length + 1, save: jest.fn() }; rows.push(row); return row;
        });
        db.detalle_periodo.bulkCreate.mockImplementation(async values => {
            values.forEach(value => rows.push({ ...value, id_detalle: rows.length + 1, save: jest.fn() }));
        });
    }
    const source = input => ({ ...input, codigo: `PLAN-${input.id_clase}`, dias: 'LUN MAR MIE JUE',
        creditos: String(input.creditos), horario_especial: input.horario_especial ? 'SI' : 'NO' });
    test.each(['manual-importador', 'importador-manual'])('%s conserva registros previos y admite otra franja sin disponibilidad declarada', async order => {
        const first = configure({ candidate: base, existing: [] }); persist();
        const second = { ...first, hora_inicio: '09:00', hora_final: '09:50', seccion: '0901' };
        if (order === 'manual-importador') await service.saveManual(first);
        else await importer.confirm([source(first)], 'P', base.facultadId);
        const original = JSON.stringify(rows);
        if (order === 'manual-importador') await importer.confirm([source(second)], 'P', base.facultadId);
        else await service.saveManual(second);
        expect(rows).toHaveLength(2);
        expect(JSON.stringify(rows.slice(0, 1))).toBe(original);
        expect(rows.map(row => [row.dia_inicio, row.dia_final])).toEqual([[1, 4], [1, 4]]);
        expect(rows.every(row => rules.publicAssignment(row, period).dias_semana.join(',') === '1,2,3,4')).toBe(true);
    });
    test.each(['manual-importador', 'importador-manual'])('%s rechaza nueva asignación conflictiva sin sobrescribir registros', async order => {
        const first = configure({ candidate: base, existing: [] }); persist();
        if (order === 'manual-importador') await service.saveManual(first);
        else await importer.confirm([source(first)], 'P', base.facultadId);
        const original = JSON.stringify(rows);
        if (order === 'manual-importador') await expect(importer.confirm([source({ ...first, observacion: 'Cambio no autorizado' })], 'P', base.facultadId)).rejects.toMatchObject({ status: 409 });
        else await expect(service.saveManual(first)).rejects.toMatchObject({ kind: 'DUPLICIDAD' });
        expect(JSON.stringify(rows)).toBe(original);
        expect(rows[0].save).not.toHaveBeenCalled();
    });
    test('eliminación explícita respeta período, sección e identidad física; no utiliza el último período', async () => {
        db.periodos.findOne.mockResolvedValue({ id_periodo: 'OLD' });
        db.detalle_periodo.findAll.mockResolvedValue([{ id_detalle: 42 }]);
        db.detalle_periodo.destroy.mockResolvedValue(1);
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        await controller.deleteSection({ query: { id_clase: 'C1', seccion: 'A', id_periodo: 'OLD', id_detalle: '42' } }, res);
        expect(db.periodos.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id_periodo: 'OLD' } }));
        expect(db.detalle_periodo.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { id_periodo: 'OLD', id_detalle: 42, seccion: 'A' },
            include: [expect.objectContaining({ where: { id_clase: 'C1' } })] }));
        expect(db.detalle_periodo.destroy).toHaveBeenCalledWith({ where: { id_detalle: [42], id_periodo: 'OLD', seccion: 'A' } });
        expect(res.status).toHaveBeenCalledWith(200);
    });
    test.each([{ id_periodo: 'OLD' }, { id_detalle: '42' }, { id_periodo: 'OLD', id_detalle: 'undefined' }, { id_periodo: 'OLD', id_detalle: '0' }])(
        'contexto parcial o inválido no elimina registros: %p', async query => {
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
            await controller.deleteSection({ query: { id_clase: 'C1', seccion: 'A', ...query } }, res);
            expect(res.status).toHaveBeenCalledWith(400); expect(db.detalle_periodo.destroy).not.toHaveBeenCalled();
        });
    test('la firma anterior sin contexto conserva el comportamiento público', async () => {
        db.detalle_periodo.findAll.mockResolvedValue([{ id_detalle: 1 }, { id_detalle: 2 }]);
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        await controller.deleteSection({ query: { id_clase: 'C1', seccion: 'A' } }, res);
        expect(db.periodos.findOne.mock.calls[0][0]).not.toHaveProperty('where');
        expect(db.detalle_periodo.destroy).toHaveBeenCalledWith({ where: { id_detalle: [1, 2] } });
    });
});
