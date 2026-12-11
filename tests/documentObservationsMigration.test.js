'use strict';

const { Sequelize } = require('sequelize');
const migrate = require('../app/migrations/addDocumentObservations');

test('additive migration preserves historical modules and is repeatable with a synthetic query interface', async () => {
    const columns = { modulo: { type: "ENUM('TERNA','CARGA_ASIGNADA')", allowNull: false } }, indexes = [];
    const query = {
        describeTable: jest.fn(async () => columns),
        changeColumn: jest.fn(async (table, field, definition) => { columns[field] = { allowNull: false,
            type: `ENUM(${definition.type.values.map(value => `'${value}'`).join(',')})` }; }),
        addColumn: jest.fn(async (table, field, definition) => { columns[field] = { ...definition,
            type: (typeof definition.type === 'function' ? definition.type() : definition.type).toSql() }; }),
        showIndex: jest.fn(async () => indexes), addIndex: jest.fn(async (table, fields, options) => {
            indexes.push({ name: options.name, unique: false, fields: fields.map(attribute => ({ attribute })) });
        })
    };
    await migrate({ getQueryInterface: () => query }); await migrate({ getQueryInterface: () => query });
    expect(query.changeColumn).toHaveBeenCalledTimes(1); expect(query.addColumn).toHaveBeenCalledTimes(4); expect(query.addIndex).toHaveBeenCalledTimes(1);
    expect(columns.modulo.type).toContain("'TERNA','CARGA_ASIGNADA','DOCUMENTO_TERNA'");
    for (const field of ['fileTypeId', 'archivoId', 'version', 'autorRol']) expect(columns[field].allowNull).toBe(true);
});

test('un índice documental incompatible detiene la migración antes de modificar el ENUM o las columnas', async () => {
    const query = { describeTable: async () => ({ modulo: { type: "ENUM('TERNA','CARGA_ASIGNADA')", allowNull: false } }),
        showIndex: async () => [{ name: 'comentario_documento_terna', unique: true, fields: [] }],
        changeColumn: jest.fn(), addColumn: jest.fn(), addIndex: jest.fn() };
    await expect(migrate({ getQueryInterface: () => query })).rejects.toThrow('Índice incompatible');
    expect(query.changeColumn).not.toHaveBeenCalled(); expect(query.addColumn).not.toHaveBeenCalled();
});

test('unexpected existing enum fails before modifying the schema', async () => {
    const query = { describeTable: async () => ({ modulo: { type: 'TEXT' } }), changeColumn: jest.fn() };
    await expect(migrate({ getQueryInterface: () => query })).rejects.toThrow('ENUM'); expect(query.changeColumn).not.toHaveBeenCalled();
});

describe('real model validation without connecting to a database', () => {
    const sequelize = new Sequelize('synthetic', 'synthetic', 'synthetic', { dialect: 'mysql', logging: false });
    const model = require('../app/models/comentarioModel')(sequelize);
    const base = { referenciaId: 10, userId: 'SYNTH-USER', mensaje: 'Mensaje.' };
    afterAll(() => sequelize.close());
    test.each(['TERNA', 'CARGA_ASIGNADA'])('historical module %s needs no invented document fields', async modulo => {
        await expect(model.build({ ...base, modulo }).validate()).resolves.toBeDefined();
    });
    test('new module requires its document type and historical role but no file', async () => {
        await expect(model.build({ ...base, modulo: 'DOCUMENTO_TERNA' }).validate()).rejects.toThrow();
        await expect(model.build({ ...base, modulo: 'DOCUMENTO_TERNA', fileTypeId: 7, autorRol: 3 }).validate()).resolves.toBeDefined();
        await expect(model.build({ ...base, modulo: 'DOCUMENTO_TERNA', fileTypeId: 7, autorRol: 3, version: 'invalid-without-file' }).validate()).rejects.toThrow();
    });
    test.each(['documento_terna', 'DOCUMENTO_TERNA ', 'DÓCUMENTO_TERNA'])('noncanonical module %s cannot bypass document validation through a legacy producer', async modulo => {
        await expect(model.build({ ...base, modulo }).validate()).rejects.toThrow();
    });
    test('default readers cannot retrieve document conversations even if a caller supplies the new module', async () => {
        const query = jest.spyOn(sequelize, 'query').mockResolvedValue([]);
        try {
            await model.findAll({ where: { modulo: 'DOCUMENTO_TERNA', referenciaId: 10 }, raw: true });
            const sql = query.mock.calls[0][0];
            expect(sql).toContain("`modulo` != 'DOCUMENTO_TERNA'");
            expect(sql).toContain("`modulo` = 'DOCUMENTO_TERNA'");
            query.mockClear();
            await model.scope('documental').findAll({ where: { referenciaId: 10 }, raw: true });
            expect(query.mock.calls[0][0]).not.toContain("`modulo` != 'DOCUMENTO_TERNA'");
        } finally { query.mockRestore(); }
    });
});
