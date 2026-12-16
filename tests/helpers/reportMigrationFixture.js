'use strict';

const { Sequelize } = require('sequelize');
const { createContracts } = require('../../app/migrations/migrationSchema');

// Metadatos y filas sintéticos; ninguna autenticación/conexión MySQL.
function createFixture({ classReports = false } = {}) {
    const sequelize = new Sequelize('synthetic', 'synthetic', 'synthetic', { dialect: 'mysql', logging: false });
    const db = { sequelize, sequelizeInstance: sequelize }, tables = new Map(), data = {}, mutations = [];
    for (const [key, file] of [['secciones', 'seccionesModel'], ['file', 'fileModel'], ['terna', 'ternaModel'],
        ['docente', 'docenteModel'], ['alumno', 'alumnoModel'], ['periodos', 'periodoModel'], ['comentario', 'comentarioModel']]) {
        db[key] = require(`../../app/models/${file}`)(sequelize);
    }
    require('../../app/models/cargaDocumentalModels')(db); require('../../app/models/practicaModels')(db);
    db.cargaCatalogoRevision = require('../../app/models/cargaCatalogoRevisionModel')(sequelize);
    db.cargaCatalogoPeriodo = require('../../app/models/cargaCatalogoPeriodoModel')(sequelize);
    db.informeGestionDocente = require('../../app/models/informeGestionDocenteModel')(sequelize);
    const restrict = { onDelete: 'RESTRICT', onUpdate: 'RESTRICT' };
    db.cargaCatalogoPeriodo.belongsTo(db.periodos, { foreignKey: 'id_periodo', ...restrict });
    db.cargaCatalogoPeriodo.belongsTo(db.cargaCatalogoRevision, { foreignKey: 'revision', ...restrict });
    for (const [field, target] of [['documentoId', db.cargaDocumento], ['cargaId', db.cargaReserva], ['autorId', db.docente],
        ['versionBaseId', db.cargaVersion], ['solicitudId', db.cargaEvento]]) {
        db.informeGestionDocente.belongsTo(target, { as: `${field}Relacion`, foreignKey: field, ...restrict });
    }
    if (classReports) {
        db.informeGestionClase = require('../../app/models/informeGestionClaseModel')(sequelize);
        db.informeGestionClaseEvidencia = require('../../app/models/informeGestionClaseEvidenciaModel')(sequelize);
        for (const [field, target] of [['documentoId', db.cargaDocumento], ['cargaId', db.cargaReserva], ['autorId', db.docente],
            ['versionBaseId', db.cargaVersion], ['solicitudId', db.cargaEvento]]) db.informeGestionClase.belongsTo(target, { as: `${field}Relacion`, foreignKey: field, ...restrict });
        db.informeGestionClaseEvidencia.belongsTo(db.informeGestionClase, { foreignKey: 'informeId', ...restrict });
    }
    function addTable(name, attributes) {
        const columns = Object.fromEntries(Object.entries(attributes).map(([field, attribute]) => {
            const type = attribute.type;
            return [field, { type: type.key === 'ENUM' ? `ENUM(${type.values.map(value => `'${value}'`).join(',')})` :
                type.key === 'UUID' ? 'CHAR(36)' : type.key === 'DATE' ? 'DATETIME' : type.key === 'BOOLEAN' ? 'TINYINT(1)' : type.toSql(),
                allowNull: !(attribute.primaryKey || attribute.allowNull === false), primaryKey: Boolean(attribute.primaryKey),
                autoIncrement: Boolean(attribute.autoIncrement), defaultValue: attribute.defaultValue ?? null,
                collation: type.key === 'UUID' ? 'utf8mb4_bin' : ['STRING', 'CHAR', 'TEXT'].includes(type.key) ? 'utf8mb4_general_ci' : null }];
        }));
        const primary = Object.keys(columns).filter(field => columns[field].primaryKey);
        const links = Object.entries(attributes).filter(([, attr]) => attr.references).map(([field, attr]) => ({
            field, target: attr.references.model, targetKey: attr.references.key, name: `fk_${name}_${field}`,
            targetSchema: 'synthetic', updateRule: 'RESTRICT', deleteRule: 'RESTRICT'
        }));
        tables.set(name, { name, engine: 'InnoDB', tableType: 'BASE TABLE', collation: 'utf8mb4_general_ci', columns, links,
            indexes: primary.length ? [{ name: 'PRIMARY', unique: true, fields: primary.map(attribute => ({ attribute })) }] : [] });
    }
    for (const [name, model] of Object.entries(sequelize.models)) {
        if (!['carga_catalogo_revision', 'carga_catalogo_periodo', 'informe_gestion_docente', 'informe_gestion_clase', 'informe_gestion_clase_evidencia'].includes(name)) addTable(name, model.getAttributes());
        data[name] = [];
        jest.spyOn(model, 'findAll').mockImplementation(async () => data[name].map(row => ({ ...row })));
        jest.spyOn(model, 'findByPk').mockImplementation(async id => data[name].find(row => String(row[model.primaryKeyAttribute]) === String(id)) || null);
        jest.spyOn(model, 'create').mockImplementation(async values => { data[name].push({ ...values }); mutations.push(`row:${name}`); return { ...values }; });
    }
    data.periodos.push({ id_periodo: 'I-2030', fecha_inicio: '2030-01-01', fecha_final: '2030-04-30' },
        { id_periodo: 'II-2030', fecha_inicio: '2030-05-01', fecha_final: '2030-08-31' });
    const query = {
        showAllTables: jest.fn(async () => [...tables.keys()]),
        createTable: jest.fn(async (name, attributes) => { addTable(name, attributes); mutations.push(`create:${name}`); }),
        showIndex: jest.fn(async name => tables.get(name).indexes),
        addIndex: jest.fn(async (name, fields, options) => { tables.get(name).indexes.push({ ...options, fields: fields.map(attribute => ({ attribute })) }); mutations.push(`index:${name}`); })
    };
    jest.spyOn(sequelize, 'getQueryInterface').mockReturnValue(query);
    jest.spyOn(sequelize, 'transaction').mockImplementation(async work => {
        const saved = structuredClone(data);
        try { return await work({ synthetic: true }); }
        catch (error) { Object.assign(data, saved); throw error; }
    });
    jest.spyOn(sequelize, 'query').mockImplementation(async sql => {
        if (sql.startsWith('SELECT DATABASE()')) return [{ schemaName: 'synthetic', engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_general_ci', jsonSupported: 1 }];
        if (sql.includes('information_schema.TABLES')) return [...tables.values()];
        if (sql.includes('information_schema.COLUMNS')) return [...tables.values()].flatMap(table => Object.entries(table.columns).map(([name, col]) => ({ ...col,
            tableName: table.name, name, nullable: col.allowNull ? 'YES' : 'NO', columnKey: col.primaryKey ? 'PRI' : '', extra: col.autoIncrement ? 'auto_increment' : '' })));
        if (sql.includes('information_schema.STATISTICS')) return [...tables.values()].flatMap(table => table.indexes.flatMap(index => index.fields.map((field, i) => ({
            tableName: table.name, name: index.name, nonUnique: index.unique ? 0 : 1, position: i + 1, field: field.attribute, prefixLength: null, direction: 'A', type: 'BTREE' }))));
        if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [...tables.values()].flatMap(table => table.links.map(link => ({ ...link, tableName: table.name })));
        if (sql.startsWith('SELECT 1 AS found')) return [];
        throw new Error('Consulta fuera del esquema sintético.');
    });
    return { sequelize, db, tables, data, mutations, query, contract: createContracts(sequelize).find(item => item.id === 'addCargaDocenteReports') };
}

module.exports = { createFixture };
