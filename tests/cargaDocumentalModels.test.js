'use strict';

const { Sequelize, DataTypes } = require('sequelize');
const register = require('../app/models/cargaDocumentalModels');
const migrate = require('../app/migrations/addCargaDocumental');
let sequelize, db;

beforeEach(() => {
    sequelize = new Sequelize('synthetic', 'synthetic', 'synthetic', { dialect: 'mysql', logging: false });
    const define = (name, key, type) => sequelize.define(name, { [key]: { type, primaryKey: true } }, { tableName: name, timestamps: false });
    db = { sequelize,
        secciones: define('detalle_periodo', 'id_detalle', DataTypes.INTEGER),
        docente: define('docente', 'docenteId', DataTypes.STRING(13)),
        periodos: define('periodos', 'id_periodo', DataTypes.STRING(10)) };
    register(db);
});
afterEach(async () => { await sequelize.close(); });

test('modelos reales conservan identidad, unicidad, asociaciones y generación histórica', () => {
    expect(db.cargaDocumento.options.indexes).toContainEqual(expect.objectContaining({ unique: true, fields: ['asignacionId', 'tipo'] }));
    expect(db.cargaVersion.options.indexes).toContainEqual(expect.objectContaining({ unique: true, fields: ['cargaId'] }));
    expect(db.cargaDocumento.getAttributes().asignacionId.references).toMatchObject({ model: 'detalle_periodo', key: 'id_detalle' });
    expect(db.cargaDocumento.getAttributes().asignacionId.onDelete).toBe('RESTRICT');
    expect(db.cargaVersion.getAttributes()).toHaveProperty('generacion');
    expect(Object.keys(sequelize.models).filter(name => name.startsWith('carga_'))).toHaveLength(4);
    expect(Object.keys(db.cargaDocumento.getAttributes())).not.toContain('ternaId');
});

test('DDL MySQL se genera sin conexiones ni sincronización', () => {
    const generator = sequelize.getQueryInterface().queryGenerator;
    for (const model of [db.cargaDocumento, db.cargaEvento, db.cargaReserva, db.cargaVersion]) {
        const columns = generator.attributesToSQL(model.getAttributes(), { table: model.tableName });
        const sql = generator.createTableQuery(model.tableName, columns);
        expect(sql).toContain('CREATE TABLE');
        expect(sql).toContain(model.tableName);
        expect(model.options.timestamps).toBe(false);
    }
});

test('migración preparada crea solo cuatro tablas nuevas y enlaces restrictivos; nunca altera tablas heredadas', async () => {
    const query = { showAllTables: jest.fn(async () => []), createTable: jest.fn(), showIndex: jest.fn(async () => []),
        addIndex: jest.fn(), getForeignKeyReferencesForTable: jest.fn(async () => []), addConstraint: jest.fn() };
    jest.spyOn(sequelize, 'getQueryInterface').mockReturnValue(query);
    await migrate(sequelize);
    expect(query.createTable.mock.calls.map(([table]) => table)).toEqual(['carga_documento', 'carga_evento', 'carga_reserva', 'carga_version']);
    expect(query.addConstraint).toHaveBeenCalledTimes(9);
    expect(query.addConstraint.mock.calls.every(([, options]) => options.onDelete === 'RESTRICT' && options.onUpdate === 'RESTRICT')).toBe(true);
});

test('reintento de migración reconoce tablas, índices y enlaces existentes; no elimina datos', async () => {
    const names = ['carga_documento', 'carga_evento', 'carga_reserva', 'carga_version'];
    const query = { showAllTables: async () => names,
        describeTable: async name => sequelize.models[name].getAttributes(), createTable: jest.fn(),
        showIndex: async name => sequelize.models[name].options.indexes, addIndex: jest.fn(),
        getForeignKeyReferencesForTable: async table => ['versionActualId', 'solicitudActivaId', 'solicitudId', 'cargaId', 'versionId', 'versionBaseId', 'versionConfirmadaId']
            .map(field => ({ constraintName: `fk_${table}_${field}` })), addConstraint: jest.fn() };
    jest.spyOn(sequelize, 'getQueryInterface').mockReturnValue(query);
    await migrate(sequelize);
    expect(query.createTable).not.toHaveBeenCalled(); expect(query.addIndex).not.toHaveBeenCalled();
    expect(query.addConstraint).not.toHaveBeenCalled();
});
