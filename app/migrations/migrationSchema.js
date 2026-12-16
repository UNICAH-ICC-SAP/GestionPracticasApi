'use strict';

const { QueryTypes } = require('sequelize');

const cargaLinks = [
    ['carga_documento', 'versionActualId', 'carga_version', 'versionId'],
    ['carga_documento', 'solicitudActivaId', 'carga_evento', 'eventoId'],
    ['carga_version', 'solicitudId', 'carga_evento', 'eventoId'],
    ['carga_version', 'cargaId', 'carga_reserva', 'cargaId'],
    ['carga_evento', 'versionId', 'carga_version', 'versionId'],
    ['carga_evento', 'solicitudId', 'carga_evento', 'eventoId'],
    ['carga_reserva', 'versionBaseId', 'carga_version', 'versionId'],
    ['carga_reserva', 'solicitudId', 'carga_evento', 'eventoId'],
    ['carga_reserva', 'versionConfirmadaId', 'carga_version', 'versionId']
];
const documentFields = ['fileTypeId', 'archivoId', 'version', 'autorRol'];
const documentIndex = { name: 'comentario_documento_terna', unique: false,
    fields: ['modulo', 'referenciaId', 'fileTypeId', 'createdAt', 'comentarioId'] };

function enumValues(type) {
    if (!/^ENUM\(/i.test(String(type))) return [];
    return [...String(type).matchAll(/'((?:[^']|'')*)'/g)].map(match => match[1].replaceAll("''", "'"));
}

function columnMatches(column, attribute) {
    const type = String(column.type).toUpperCase().replace(/\b(INT|INTEGER|SMALLINT)\(\d+\)/g, '$1');
    const expected = attribute.type;
    const key = expected.key;
    const compatible = key === 'INTEGER' ? type === (expected.options?.unsigned ? 'INTEGER UNSIGNED' : 'INT') ||
        type === (expected.options?.unsigned ? 'INT UNSIGNED' : 'INTEGER')
        : key === 'UUID' ? type === 'CHAR(36)' : key === 'BOOLEAN' ? /^(?:TINYINT\(1\)|BOOLEAN)$/.test(type)
            : key === 'DATEONLY' ? type === 'DATE' : key === 'DATE' ? /^DATETIME(?:\(0\))?$/.test(type)
                : key === 'DOUBLE PRECISION' ? /^(?:DOUBLE|DOUBLE PRECISION)$/.test(type)
                    : key === 'ENUM' ? enumValues(column.type).join('|') === expected.values.join('|')
                    : type === expected.toSql().toUpperCase();
    return compatible && column.allowNull === !(attribute.primaryKey || attribute.allowNull === false) &&
        Boolean(column.primaryKey) === Boolean(attribute.primaryKey) &&
        Boolean(column.autoIncrement) === Boolean(attribute.autoIncrement);
}

function indexMatches(index, expected) {
    return Boolean(index.unique) === Boolean(expected.unique) && index.fields.length === expected.fields.length &&
        index.fields.every((field, position) => field.attribute === expected.fields[position] &&
            field.length == null && (!field.order || field.order === 'ASC')) &&
        (!index.type || index.type === 'BTREE');
}

function createContracts(sequelize) {
    const model = table => {
        const found = Object.values(sequelize.models).find(item => item.tableName === table);
        if (!found) throw new Error(`Modelo no registrado: ${table}.`);
        return found;
    };
    const legacy = (name, changes) => {
        const source = model(name), attributes = source.getAttributes();
        const fields = [...source.primaryKeyAttributes, ...changes];
        return { name, attributes: Object.fromEntries(fields.map(field => [field, attributes[field]])), changes, additions: changes,
            indexes: [], links: [], required: true };
    };
    const complete = name => {
        const source = model(name), attributes = source.getAttributes();
        const links = Object.entries(attributes).filter(([, attribute]) => attribute.references).map(([field, attribute]) => ({
            field, target: attribute.references.model, key: attribute.references.key, repairable: false
        }));
        for (const [table, field, target, key] of cargaLinks.filter(([table]) => table === name)) {
            links.push({ field, target, key, name: `fk_${table}_${field}`, repairable: true });
        }
        return { name, attributes, changes: Object.keys(attributes), additions: [], indexes: source.options.indexes,
            links, required: false };
    };
    const comments = complete('comentario');
    comments.required = true;
    comments.changes = ['modulo', ...documentFields];
    comments.additions = documentFields;
    comments.indexes = [documentIndex];
    const contracts = [
        { id: 'addSeccionesObservacion', tables: [legacy('detalle_periodo', ['observacion'])] },
        { id: 'addDocumentWorkflow', tables: [legacy('archivo', ['revision']), legacy('terna', ['defensa'])] },
        { id: 'addCargaDocumental', tables: ['carga_documento', 'carga_evento', 'carga_reserva', 'carga_version'].map(complete) },
        { id: 'addPracticaLifecycle', tables: ['practica', 'defensa_solicitud', 'correo_evento'].map(complete) },
        { id: 'addDocumentObservations', tables: [comments] }
    ];
    // Los registros aislados heredados conservan sus contratos; el registro de producción incluye los tres modelos B01.
    if (sequelize.models.informe_gestion_docente || sequelize.models.carga_catalogo_revision || sequelize.models.carga_catalogo_periodo) {
        contracts.push({ id: 'addCargaDocenteReports', tables: ['carga_catalogo_revision', 'carga_catalogo_periodo', 'informe_gestion_docente'].map(complete) });
    }
    if (sequelize.models.informe_gestion_clase || sequelize.models.informe_gestion_clase_evidencia) {
        contracts.push({ id: 'addCargaClaseReports', tables: ['informe_gestion_clase', 'informe_gestion_clase_evidencia'].map(complete) });
    }
    return contracts;
}

async function readSchema(sequelize) {
    const select = sql => sequelize.query(sql, { type: QueryTypes.SELECT, logging: false });
    const [destination] = await select("SELECT DATABASE() AS schemaName, VERSION() AS serverVersion, JSON_VALID('[]') AS jsonSupported, " +
        '@@default_storage_engine AS engine, @@character_set_database AS charset, @@collation_database AS collation');
    if (!destination?.schemaName || destination.schemaName !== sequelize.getDatabaseName()) {
        throw new Error('El esquema seleccionado no coincide con el esquema configurado.');
    }
    if (Number(destination.jsonSupported) !== 1) throw new Error('El servidor no acredita soporte JSON.');
    const tables = await select('SELECT TABLE_NAME AS name, ENGINE AS engine, TABLE_COLLATION AS collation, ' +
        'TABLE_TYPE AS tableType FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
    const columns = await select('SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, COLUMN_TYPE AS type, ' +
        'IS_NULLABLE AS nullable, COLUMN_KEY AS columnKey, EXTRA AS extra, COLLATION_NAME AS collation, ' +
        'COLUMN_DEFAULT AS defaultValue FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()');
    const indexes = await select('SELECT TABLE_NAME AS tableName, INDEX_NAME AS name, NON_UNIQUE AS nonUnique, ' +
        'SEQ_IN_INDEX AS position, COLUMN_NAME AS field, SUB_PART AS prefixLength, COLLATION AS direction, ' +
        'INDEX_TYPE AS type FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() ORDER BY SEQ_IN_INDEX');
    const links = await select('SELECT k.TABLE_NAME AS tableName, k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS field, ' +
        'k.REFERENCED_TABLE_NAME AS target, k.REFERENCED_COLUMN_NAME AS targetKey, ' +
        'k.REFERENCED_TABLE_SCHEMA AS targetSchema, r.DELETE_RULE AS deleteRule, r.UPDATE_RULE AS updateRule ' +
        'FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ' +
        'ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME ' +
        'WHERE k.CONSTRAINT_SCHEMA = DATABASE()');
    const result = { destination, tables: new Map() };
    for (const table of tables) result.tables.set(table.name, { ...table, columns: {}, indexes: [], links: [] });
    for (const column of columns) {
        const table = result.tables.get(column.tableName);
        if (table) table.columns[column.name] = { ...column, allowNull: column.nullable === 'YES',
            primaryKey: column.columnKey === 'PRI', autoIncrement: /auto_increment/i.test(column.extra || '') };
    }
    for (const row of indexes) {
        const table = result.tables.get(row.tableName);
        if (!table) continue;
        let index = table.indexes.find(item => item.name === row.name);
        if (!index) { index = { name: row.name, unique: Number(row.nonUnique) === 0, type: row.type, fields: [] }; table.indexes.push(index); }
        index.fields.push({ attribute: row.field, length: row.prefixLength, order: row.direction === 'D' ? 'DESC' : 'ASC' });
    }
    for (const link of links) result.tables.get(link.tableName)?.links.push(link);
    return result;
}

const quote = name => '`' + name.replaceAll('`', '``') + '`';
const restrict = rule => ['RESTRICT', 'NO ACTION'].includes(rule);

async function inspectMigration(sequelize, contract, snapshot, plannedTables = new Set()) {
    const pending = [], issues = [];
    let applied = 0;
    const fail = message => issues.push(message);
    const exists = async sql => (await sequelize.query(sql, { type: QueryTypes.SELECT, logging: false })).length > 0;
    for (const table of contract.tables) {
        const actual = snapshot.tables.get(table.name);
        if (!actual) {
            if (table.required) fail(`Falta la tabla heredada ${table.name}.`);
            else pending.push(`Crear ${table.name}.`);
            if (!table.required && snapshot.destination.engine.toUpperCase() !== 'INNODB') fail('La creación requiere InnoDB como motor predeterminado.');
        } else {
            if (actual.tableType !== 'BASE TABLE' || actual.engine?.toUpperCase() !== 'INNODB') fail(`Motor o tipo incompatible en ${table.name}.`);
            const expectedPrimary = Object.keys(table.attributes).filter(field => table.attributes[field].primaryKey).sort();
            const actualPrimary = Object.keys(actual.columns).filter(field => actual.columns[field].primaryKey).sort();
            if (expectedPrimary.join('|') !== actualPrimary.join('|')) fail(`Clave primaria incompatible en ${table.name}.`);
            for (const [field, attribute] of Object.entries(table.attributes)) {
                const column = actual.columns[field];
                if (!column) {
                    pending.push(`Falta ${table.name}.${field}.`);
                    if (!table.required || !table.additions.includes(field)) fail(`Tabla parcial: falta ${table.name}.${field}; requiere revisión manual.`);
                    continue;
                }
                if (contract.id === 'addDocumentObservations' && field === 'modulo') {
                    const values = enumValues(column.type);
                    if (!['TERNA', 'CARGA_ASIGNADA'].every(value => values.includes(value)) || column.allowNull || column.primaryKey) fail('ENUM o nulabilidad incompatible en comentario.modulo.');
                    else if (!values.includes('DOCUMENTO_TERNA')) pending.push('Ampliar comentario.modulo con DOCUMENTO_TERNA.');
                    else applied++;
                } else {
                    if (!columnMatches(column, attribute)) fail(`Tipo, nulabilidad o clave incompatible en ${table.name}.${field}.`);
                    if (attribute.defaultValue !== undefined && String(column.defaultValue) !== String(typeof attribute.defaultValue === 'boolean' ? Number(attribute.defaultValue) : attribute.defaultValue)) {
                        fail(`Valor predeterminado incompatible en ${table.name}.${field}.`);
                    }
                    if (table.changes.includes(field)) applied++;
                }
            }
            for (const expected of table.indexes) {
                const index = actual.indexes.find(item => item.name === expected.name);
                if (index && !indexMatches(index, expected)) fail(`Índice incompatible: ${table.name}.${expected.name}.`);
                else if (index) applied++;
                else {
                    pending.push(`Crear índice ${table.name}.${expected.name}.`);
                    if (expected.unique && expected.fields.every(field => actual.columns[field]) && await exists(
                        `SELECT 1 AS found FROM ${quote(table.name)} WHERE ${expected.fields.map(field => `${quote(field)} IS NOT NULL`).join(' AND ')} ` +
                        `GROUP BY ${expected.fields.map(quote).join(', ')} HAVING COUNT(*) > 1 LIMIT 1`)) fail(`Duplicados impiden el índice ${table.name}.${expected.name}.`);
                }
            }
        }
        for (const link of table.links) {
            const target = snapshot.tables.get(link.target);
            const targetAttribute = Object.values(sequelize.models).find(model => model.tableName === link.target)?.getAttributes()[link.key];
            const planned = plannedTables.has(link.target) || contract.tables.some(item => item.name === link.target && !item.required);
            if (!target && !planned) { fail(`Falta la dependencia física ${link.target}.${link.key}.`); continue; }
            if (target) {
                const column = target.columns[link.key];
                if (target.engine?.toUpperCase() !== 'INNODB' || !column || !targetAttribute || !columnMatches(column, targetAttribute) ||
                    Object.values(target.columns).filter(item => item.primaryKey).length !== 1) fail(`Clave física incompatible: ${link.target}.${link.key}.`);
            }
            const childAttribute = table.attributes[link.field];
            const childColumn = actual?.columns[link.field];
            const childCollation = childColumn?.collation || (childAttribute.type.key === 'UUID' ? `${snapshot.destination.charset}_bin` : snapshot.destination.collation);
            const targetCollation = target?.columns[link.key]?.collation || (targetAttribute?.type.key === 'UUID' ? `${snapshot.destination.charset}_bin` : snapshot.destination.collation);
            if (['STRING', 'UUID'].includes(childAttribute.type.key) && childCollation !== targetCollation) fail(`Colaciones incompatibles: ${table.name}.${link.field} y ${link.target}.${link.key}.`);
            if (!actual) continue;
            const matches = actual.links.filter(item => item.field === link.field || (link.name && item.name === link.name));
            const existing = matches[0];
            if (existing) {
                if (matches.length !== 1 || (link.name && existing.name !== link.name) || existing.field !== link.field || existing.target !== link.target ||
                    existing.targetKey !== link.key || existing.targetSchema !== snapshot.destination.schemaName ||
                    actual.links.filter(item => item.name === existing.name).length !== 1 || !restrict(existing.deleteRule) || !restrict(existing.updateRule)) fail(`Relación incompatible: ${table.name}.${link.field}.`);
                else applied++;
            } else {
                pending.push(`Falta relación ${table.name}.${link.field}.`);
                if (!link.repairable) fail(`Relación heredada de tabla parcial ausente: ${table.name}.${link.field}; requiere revisión manual.`);
                if (link.name && [...snapshot.tables.values()].some(item => item.links.some(reference => reference.name === link.name))) fail(`Nombre de relación ocupado: ${link.name}.`);
                if (childColumn && (!target || target.columns[link.key]) &&
                    (!['STRING', 'UUID'].includes(childAttribute.type.key) || childCollation === targetCollation)) {
                    const orphan = target ? `SELECT 1 AS found FROM ${quote(table.name)} c LEFT JOIN ${quote(link.target)} p ON c.${quote(link.field)} = p.${quote(link.key)} ` +
                        `WHERE c.${quote(link.field)} IS NOT NULL AND p.${quote(link.key)} IS NULL LIMIT 1`
                        : `SELECT 1 AS found FROM ${quote(table.name)} WHERE ${quote(link.field)} IS NOT NULL LIMIT 1`;
                    if (await exists(orphan)) fail(`Referencias sin destino impiden relacionar ${table.name}.${link.field}.`);
                }
            }
        }
    }
    return { id: contract.id, status: issues.length ? 'INCOMPATIBLE' : pending.length ? (applied ? 'PARTIAL' : 'PENDING') : 'COMPLETE', pending, issues };
}

module.exports = { cargaLinks, documentFields, documentIndex, enumValues, columnMatches, indexMatches,
    createContracts, readSchema, inspectMigration };
