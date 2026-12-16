'use strict';

const { createFixture } = require('./helpers/reportMigrationFixture');
const { execute } = require('../app/migrations/runMigrations');
let fixture;
const options = { only: 'addCargaClaseReports', log: () => {} };
const run = mode => execute(fixture.sequelize, mode, options);
beforeEach(() => { fixture = createFixture({ classReports: true }); });
afterEach(async () => { await fixture.sequelize.close(); jest.restoreAllMocks(); });
test('crea exclusivamente dos tablas aditivas; check es lectura, verify completo e idempotencia', async () => {
    expect((await run('check')).code).toBe(0); expect(fixture.mutations).toEqual([]);
    expect((await run('verify')).code).toBe(1);
    expect((await run('migrate')).code).toBe(0);
    expect(fixture.mutations.filter(value => value.startsWith('create:'))).toEqual(['create:informe_gestion_clase', 'create:informe_gestion_clase_evidencia']);
    const previous = fixture.mutations.length; expect((await run('migrate')).code).toBe(0); expect(fixture.mutations).toHaveLength(previous);
    expect((await run('verify')).code).toBe(0);
    fixture.tables.get('informe_gestion_clase').columns.puntaje.type = 'double';
    expect((await run('verify')).code).toBe(0); // Nombre físico MySQL equivalente a DOUBLE PRECISION.
    const fields = fixture.db.informeGestionClase.getAttributes();
    expect(fields.puntaje.type.toSql()).toBe('DOUBLE PRECISION'); expect(fields.presupuesto.type.key).toBe('TEXT'); expect(fields.observacionesInforme.allowNull).toBe(true);
    expect(fields.investigacion.allowNull).toBe(false); expect(fields.cargaId.references.model).toBe('carga_reserva');
    expect(fixture.data.carga_catalogo_revision).toEqual([]); // B02 no establece ni altera T.
});
test.each(['column', 'index', 'fk', 'missing'])('incompatibilidad %s detiene sin escrituras', async kind => {
    await run('migrate'); const table = fixture.tables.get('informe_gestion_clase_evidencia');
    if (kind === 'column') table.columns.sha256.type = 'VARCHAR(5)';
    if (kind === 'index') table.indexes.find(item => item.name !== 'PRIMARY').unique = false;
    if (kind === 'fk') table.links[0].deleteRule = 'CASCADE';
    if (kind === 'missing') delete table.columns.informeId;
    const count = fixture.mutations.length; expect((await run('migrate')).code).toBe(1); expect(fixture.mutations).toHaveLength(count);
});
test('fallo parcial conserva lo aplicado y permite reanudar sin duplicar', async () => {
    const original = fixture.query.createTable.getMockImplementation();
    fixture.query.createTable.mockImplementationOnce(original).mockRejectedValueOnce(new Error('synthetic partial DDL'));
    expect((await run('migrate')).code).toBe(1); expect(fixture.tables.has('informe_gestion_clase')).toBe(true);
    expect((await run('migrate')).code).toBe(0);
    expect(fixture.mutations.filter(item => item === 'create:informe_gestion_clase')).toHaveLength(1);
});
