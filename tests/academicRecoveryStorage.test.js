'use strict';

const Sequelize = require('sequelize');
const { createAdapter } = require('../app/services/academicRecoveryStorageService');
const { run } = require('../app/scripts/recoverAcademicAssignmentFragments');
const { encodeObservation } = require('../app/services/classScheduleService');
let sequelize, structure, data, tx;
beforeEach(() => {
    tx = { LOCK: { UPDATE: 'UPDATE' } };
    structure = {
        tables: ['detalle_periodo', 'periodos', 'carrera_clase_bloque', 'clases', 'docente', 'carga_documento', 'comentario'].map(name => ({ name, engine: 'InnoDB', kind: 'BASE TABLE' })),
        columns: Object.entries({ id_detalle: 'int', docenteId: 'varchar(13)', id_ccb: 'int', id_periodo: 'varchar(10)',
            seccion: 'varchar(10)', hora_inicio: 'time', hora_final: 'time', dia_inicio: 'int', dia_final: 'int', observacion: 'text' })
            .map(([name, type]) => ({ tableName: 'detalle_periodo', name, type, nullable: name === 'id_detalle' ? 'NO' : 'YES', extra: name === 'id_detalle' ? 'auto_increment' : '' }))
            .concat([{ tableName: 'carga_documento', name: 'asignacionId', type: 'int' }]),
        indexes: [{ name: 'PRIMARY', nonUnique: 0, columnName: 'id_detalle', position: 1 }], foreignKeys: [], triggers: []
    };
    data = [1, 2].map(day => ({ id_detalle: day, dia_inicio: day, dia_final: day, id_periodo: 'SYNTH', id_ccb: 1, docenteId: 'SYNTH-T',
        seccion: '01', hora_inicio: '08:00:00', hora_final: '08:50:00', observacion: encodeObservation({ fecha_inicio: '2026-09-16',
            fecha_final: '2026-12-19', dias_semana: [1, 2], horario_especial: true, tipo_asignacion: 'ASIGNADO', campus: 'SAP', creditos: 3 }, 'SAP intacto') }));
    sequelize = { close: jest.fn(), transaction: jest.fn(async (options, callback) => callback(tx)),
        query: jest.fn(async (sql, options) => {
            if (sql.startsWith('SELECT DATABASE')) return [{ schema: 'synthetic_only' }];
            for (const [name, value] of Object.entries({ TABLES: structure.tables, COLUMNS: structure.columns, STATISTICS: structure.indexes,
                KEY_COLUMN_USAGE: structure.foreignKeys, TRIGGERS: structure.triggers })) if (sql.includes(`information_schema.${name}`)) return structuredClone(value);
            if (sql.startsWith('SELECT * FROM periodos')) return [{ id_periodo: 'SYNTH' }];
            if (sql.startsWith('SELECT * FROM detalle_periodo')) return structuredClone(data);
            if (sql.startsWith('SELECT * FROM carrera_clase_bloque')) return [{ id_ccb: 1, id_clase: 'C1', facultadId: 'INF', id_bloque: 1 }];
            if (sql.startsWith('SELECT * FROM clases')) return [{ id_clase: 'C1', creditos: 3 }];
            if (sql.startsWith('SELECT docenteId')) return [{ docenteId: 'SYNTH-T' }];
            if (sql.startsWith('SELECT `asignacionId`') || sql.startsWith('SELECT referenciaId')) return [];
            if (sql.startsWith('UPDATE')) { Object.assign(data.find(row => row.id_detalle === options.replacements.id), {
                dia_inicio: options.replacements.from, dia_final: options.replacements.to }); return [undefined, 1]; }
            if (sql.startsWith('DELETE')) { const before = data.length; data = data.filter(row => !options.replacements.ids.includes(row.id_detalle)); return before - data.length; }
            throw new Error('SQL sintético no previsto');
        }) };
});

test('adaptador real emite solamente SELECT al simular, con destino y metadatos verificables', async () => {
    const snapshot = await createAdapter(sequelize, Sequelize).read('SYNTH');
    expect(snapshot.blockers).toEqual([]); expect(snapshot.rows).toHaveLength(2); expect(snapshot.schema).toBe('synthetic_only');
    expect(sequelize.query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
});
test('transacción serializable, relecturas y dependencias bloqueadas, DML limitado a IDs y período', async () => {
    const { recover } = require('../app/services/academicRecoveryService'); const adapter = createAdapter(sequelize, Sequelize);
    const plan = await recover(adapter, { period: 'SYNTH' });
    expect(await recover(adapter, { period: 'SYNTH', apply: true, approvedPlan: plan, approvedHash: plan.planHash,
        ownerApproved: true, backupConfirmed: true, writersStopped: true })).toMatchObject({ status: 'APPLIED', finalCount: 1 });
    expect(sequelize.transaction).toHaveBeenCalledWith({ isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE }, expect.any(Function));
    const dml = sequelize.query.mock.calls.filter(([sql]) => /^(UPDATE|DELETE)/.test(sql));
    expect(dml).toHaveLength(2); expect(dml.every(([sql, options]) => sql.includes('id_periodo = :period') && options.transaction === tx)).toBe(true);
    expect(sequelize.query.mock.calls.some(([sql]) => sql.includes('comentario') && sql.endsWith('FOR UPDATE'))).toBe(true);
});
test.each([
    ['motor', () => { structure.tables[0].engine = 'MyISAM'; }],
    ['tipo', () => { structure.columns[0].type = 'bigint'; }],
    ['PK', () => { structure.indexes[0].columnName = 'docenteId'; }],
    ['índice único', () => { structure.indexes.push({ name: 'extra', nonUnique: 0, columnName: 'seccion' }); }],
    ['trigger', () => { structure.triggers.push({ name: 'no_autorizado', tableName: 'detalle_periodo' }); }],
    ['referencia externa', () => { structure.foreignKeys.push({ sourceSchema: 'other', tableName: 'referencia', targetColumn: 'id_detalle' }); }]
])('bloquea estructura incompatible: %s', async (_name, change) => {
    change(); expect((await createAdapter(sequelize, Sequelize).read('SYNTH')).blockers.length).toBeGreaterThan(0);
    expect(sequelize.query.mock.calls.some(([sql]) => /^(UPDATE|DELETE)/.test(sql))).toBe(false);
});
test('referencia lógica no prevista se inspecciona sin depender de FK', async () => {
    structure.columns.push({ tableName: 'otra_reserva', name: 'id_detalle', type: 'int' });
    structure.tables.push({ name: 'otra_reserva', engine: 'InnoDB', kind: 'BASE TABLE' });
    const baseQuery = sequelize.query.getMockImplementation();
    sequelize.query.mockImplementation(async (sql, options) => sql.startsWith('SELECT `id_detalle` AS id') ? [{ id: 1 }] : baseQuery(sql, options));
    expect((await createAdapter(sequelize, Sequelize).read('SYNTH', tx, true)).references).toContainEqual(expect.objectContaining({ table: 'otra_reserva', id: 1, count: 1 }));
});
test.each([false, true])('CLI cierra conexión y retorna código ante fallo de lectura=%s', async fail => {
    if (fail) sequelize.query.mockRejectedValueOnce(new Error('SQL privado'));
    const output = jest.fn();
    expect(await run(['--period', 'SYNTH'], () => ({ sequelize, Sequelize }), output)).toBe(fail ? 1 : 0);
    expect(sequelize.close).toHaveBeenCalledTimes(1);
    expect(output.mock.calls.flat().join('')).not.toContain('SQL privado');
});
test('fallo de cierre no se presenta como éxito', async () => {
    sequelize.close.mockRejectedValueOnce(new Error('close'));
    await expect(run(['--period', 'SYNTH'], () => ({ sequelize, Sequelize }), jest.fn())).rejects.toThrow('close');
});
