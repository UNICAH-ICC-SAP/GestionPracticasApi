'use strict';
const { Sequelize, DataTypes } = require('sequelize');
const register = require('../app/models/practicaModels');
const migrate = require('../app/migrations/addPracticaLifecycle');
let sequelize, db;
beforeEach(() => {
    sequelize = new Sequelize('synthetic', 'synthetic', 'synthetic', { dialect: 'mysql', logging: false });
    const legacy = (name, primary, type) => sequelize.define(name, { [primary]: { type, primaryKey: true } }, { tableName: name, timestamps: false });
    db = { sequelizeInstance: sequelize, terna: legacy('terna', 'ternaId', DataTypes.INTEGER),
        docente: legacy('docente', 'docenteId', DataTypes.STRING(13)), alumno: legacy('alumno', 'alumnoId', DataTypes.STRING(13)) };
    register(db);
});
afterEach(() => sequelize.close());
test('real Sequelize metadata provides compatible IDs, restrictive foreign keys and nullable unique active slots', () => {
    expect(db.practica.primaryKeyAttribute).toBe('ternaId'); expect(db.defensaSolicitud.primaryKeyAttribute).toBe('solicitudId');
    expect(db.defensaSolicitud.getAttributes().alumnoId.type.toSql()).toBe('VARCHAR(13)');
    expect(db.defensaSolicitud.getAttributes().activaTernaId).toMatchObject({ allowNull: true, references: { model: 'terna', key: 'ternaId' }, onDelete: 'RESTRICT' });
    expect(db.defensaSolicitud.options.indexes).toContainEqual(expect.objectContaining({ unique: true, fields: ['activaTernaId'] }));
    expect(db.correoEvento.options.indexes).toContainEqual(expect.objectContaining({ unique: true, fields: ['clave'] }));
    expect(db.practica.getAttributes().historial.defaultValue).toBeUndefined();
});
function syntheticQuery() {
    const schemas = new Map(['terna', 'docente', 'alumno'].map(name => [name, { [`${name}Id`]: { type: name === 'terna' ? 'INT' : 'VARCHAR(13)', primaryKey: true } }]));
    const indexes = new Map(), refs = new Map();
    const type = attribute => ({ UUID: 'CHAR(36)', DATE: 'DATETIME', DATEONLY: 'DATE', INTEGER: 'INT' }[attribute.type.key] || attribute.type.toSql());
    const query = {
        queryGenerator: sequelize.getQueryInterface().queryGenerator,
        describeTable: jest.fn(async name => schemas.get(name)), showAllTables: jest.fn(async () => [...schemas.keys()]),
        createTable: jest.fn(async (name, attributes) => {
            schemas.set(name, Object.fromEntries(Object.entries(attributes).map(([key, attribute]) => [key, { type: type(attribute), primaryKey: Boolean(attribute.primaryKey) }])));
            refs.set(name, Object.entries(attributes).filter(([, attribute]) => attribute.references).map(([key, attribute]) => ({ columnName: key,
                referencedTableName: attribute.references.model, referencedColumnName: attribute.references.key })));
        }),
        getForeignKeyReferencesForTable: jest.fn(async name => refs.get(name) || []),
        showIndex: jest.fn(async name => indexes.get(name) || []),
        addIndex: jest.fn(async (name, fields, options) => { indexes.set(name, [...(indexes.get(name) || []), { name: options.name, unique: Boolean(options.unique), fields: fields.map(attribute => ({ attribute })) }]); }),
    };
    jest.spyOn(sequelize, 'getQueryInterface').mockReturnValue(query);
    return { query, schemas, refs, indexes };
}
test('manual migration creates only new tables in order and repeated execution does not issue further DDL', async () => {
    const sql = jest.spyOn(sequelize, 'query');
    const { query } = syntheticQuery(); await migrate(sequelize);
    expect(query.createTable.mock.calls.map(call => call[0])).toEqual(['practica', 'defensa_solicitud', 'correo_evento']);
    const counts = [query.createTable.mock.calls.length, query.addIndex.mock.calls.length];
    await migrate(sequelize); expect([query.createTable.mock.calls.length, query.addIndex.mock.calls.length]).toEqual(counts);
    expect(sql).not.toHaveBeenCalled();
});
test('partial tables or incompatible legacy IDs stop for manual review without destructive changes', async () => {
    const { query, schemas } = syntheticQuery(); schemas.set('practica', { ternaId: { type: 'INT', primaryKey: true } });
    await expect(migrate(sequelize)).rejects.toThrow('incompleta'); expect(query.createTable).not.toHaveBeenCalled();
    schemas.get('terna').ternaId.type = 'BIGINT'; await expect(migrate(sequelize)).rejects.toThrow('incompatible');
});
test('existing malformed indexes and missing foreign keys are not silently accepted', async () => {
    const { indexes, refs } = syntheticQuery(); await migrate(sequelize);
    indexes.get('defensa_solicitud')[0].unique = false; await expect(migrate(sequelize)).rejects.toThrow('Índice incompatible');
    indexes.get('defensa_solicitud')[0].unique = true; refs.set('defensa_solicitud', []);
    await expect(migrate(sequelize)).rejects.toThrow('Falta la relación');
});
