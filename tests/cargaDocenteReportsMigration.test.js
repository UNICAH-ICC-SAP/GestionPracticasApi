'use strict';

const { createFixture } = require('./helpers/reportMigrationFixture');
const { execute, runCommand } = require('../app/migrations/runMigrations');
let fixture;
const options = { only: 'addCargaDocenteReports', incorporacionEn: '2030-05-01T06:00:00Z', log: () => {} };
beforeEach(() => { fixture = createFixture(); });
afterEach(async () => { await fixture.sequelize.close(); jest.restoreAllMocks(); });
const run = (mode, extra = {}) => execute(fixture.sequelize, mode, { ...options, ...extra });

test('check es lectura y exige T explícito antes del primer DDL', async () => {
    expect((await run('check')).code).toBe(0);
    expect(fixture.mutations).toEqual([]);
    expect((await run('migrate', { incorporacionEn: undefined })).code).toBe(1);
    expect(fixture.mutations).toEqual([]);
});
test('crea tres tablas y decisiones históricas/aplicables; la segunda ejecución es idempotente', async () => {
    expect((await run('migrate')).code).toBe(0);
    expect(fixture.data.carga_catalogo_periodo.map(row => row.revision)).toEqual([1, 2]);
    const count = fixture.mutations.length;
    expect((await run('migrate', { incorporacionEn: undefined })).code).toBe(0);
    expect(fixture.mutations).toHaveLength(count);
    expect((await run('verify', { incorporacionEn: undefined })).code).toBe(0);
    expect(fixture.contract.tables.map(table => table.name)).toHaveLength(3);
    const report = fixture.db.informeGestionDocente.getAttributes();
    expect(report.totalAlumnos.type.toSql()).toBe('INTEGER UNSIGNED');
    expect(report.cargaId.references.model).toBe('carga_reserva');
});
test('un corte persistido no cambia y las fechas editadas no reclasifican períodos', async () => {
    await run('migrate');
    fixture.data.periodos[0].fecha_final = '2030-12-31';
    expect((await run('verify')).code).toBe(0);
    const count = fixture.mutations.length;
    expect((await run('migrate', { incorporacionEn: '2031-01-01T00:00:00Z' })).code).toBe(1);
    expect(fixture.mutations).toHaveLength(count);
});
test('fallo DDL parcial se detecta y se reanuda sin duplicar tablas', async () => {
    const original = fixture.query.createTable.getMockImplementation();
    fixture.query.createTable.mockImplementationOnce(original).mockRejectedValueOnce(new Error('synthetic DDL failure'));
    expect((await run('migrate')).code).toBe(1);
    expect(fixture.tables.has('carga_catalogo_revision')).toBe(true);
    expect(fixture.data.carga_catalogo_revision).toHaveLength(0);
    expect((await run('migrate')).code).toBe(0);
    expect(fixture.mutations.filter(item => item === 'create:carga_catalogo_revision')).toHaveLength(1);
});
test.each(['column', 'index', 'relation'])('detiene incompatibilidad %s sin reparaciones destructivas', async kind => {
    await run('migrate');
    const table = fixture.tables.get('informe_gestion_docente');
    if (kind === 'column') table.columns.totalAlumnos.type = 'VARCHAR(20)';
    if (kind === 'index') table.indexes.find(index => index.unique && index.name !== 'PRIMARY').fields = [{ attribute: 'informeId' }];
    if (kind === 'relation') table.links.find(link => link.field === 'cargaId').target = 'carga_version';
    const count = fixture.mutations.length;
    expect((await run('migrate')).code).toBe(1);
    expect(fixture.mutations).toHaveLength(count);
});
test('columnas faltantes de una tabla parcial requieren revisión, sin autocompletar datos', async () => {
    await run('migrate'); delete fixture.tables.get('informe_gestion_docente').columns.aprobados;
    expect((await run('migrate')).code).toBe(1);
});
test('una revisión 2 sin corte no puede verificarse como completa ni corregirse por sobrescritura', async () => {
    await run('migrate'); fixture.data.carga_catalogo_revision[1].incorporacionEn = null;
    const count = fixture.mutations.length;
    expect((await run('verify')).code).toBe(1);
    expect((await run('migrate')).code).toBe(1);
    expect(fixture.mutations).toHaveLength(count);
});
test('cero períodos conserva T; fechas inválidas no reciben decisiones arbitrarias', async () => {
    fixture.data.periodos.length = 0;
    expect((await run('migrate')).code).toBe(0);
    expect(fixture.data.carga_catalogo_revision[1].incorporacionEn.toISOString()).toBe('2030-05-01T06:00:00.000Z');
    fixture.data.periodos.push({ id_periodo: 'ERROR', fecha_inicio: null, fecha_final: null });
    expect((await run('check')).code).toBe(1);
});
test('runCommand cierra conexión simulada y retorna código de fallo', async () => {
    const close = jest.spyOn(fixture.sequelize, 'close');
    expect(await runCommand('verify', { ...options, connect: () => fixture.sequelize })).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
});
