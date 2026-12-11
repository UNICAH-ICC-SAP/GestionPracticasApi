'use strict';

const { Sequelize } = require('sequelize');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createContracts } = require('../app/migrations/migrationSchema');
const { execute, runCommand } = require('../app/migrations/runMigrations');

let sequelize, query, tables, mutations, log, conflicts;
const destination = { schemaName: 'synthetic', engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_general_ci', jsonSupported: 1 };

function native(attribute) {
    const dataType = typeof attribute.type === 'function' ? attribute.type() : attribute.type;
    const key = dataType.key;
    const type = key === 'ENUM' ? `ENUM(${dataType.values.map(value => `'${value}'`).join(',')})`
        : { INTEGER: 'INT', DATEONLY: 'DATE', DATE: 'DATETIME', UUID: 'CHAR(36)', BOOLEAN: 'TINYINT(1)' }[key] || dataType.toSql();
    return { type, allowNull: !(attribute.primaryKey || attribute.allowNull === false), primaryKey: Boolean(attribute.primaryKey),
        autoIncrement: Boolean(attribute.autoIncrement), defaultValue: typeof attribute.defaultValue === 'boolean' ? Number(attribute.defaultValue) : attribute.defaultValue ?? null,
        collation: key === 'UUID' ? 'utf8mb4_bin' : ['STRING', 'ENUM', 'TEXT'].includes(key) ? destination.collation : null };
}

function addTable(name, attributes) {
    const columns = Object.fromEntries(Object.entries(attributes).map(([field, attribute]) => [field, native(attribute)]));
    const links = Object.entries(attributes).filter(([, attribute]) => attribute.references).map(([field, attribute]) => ({
        tableName: name, name: `${name}_ibfk_${field}`, field, target: attribute.references.model, targetKey: attribute.references.key,
        targetSchema: destination.schemaName, deleteRule: 'RESTRICT', updateRule: 'RESTRICT'
    }));
    const primary = Object.keys(columns).filter(field => columns[field].primaryKey);
    tables.set(name, { name, tableType: 'BASE TABLE', engine: 'InnoDB', collation: destination.collation, columns, links,
        indexes: primary.length ? [{ name: 'PRIMARY', unique: true, type: 'BTREE', fields: primary.map(attribute => ({ attribute })) }] : [] });
}

beforeEach(() => {
    sequelize = new Sequelize('synthetic', 'synthetic', 'synthetic', { dialect: 'mysql', logging: false });
    const db = { sequelize, sequelizeInstance: sequelize };
    for (const [key, file] of [['secciones', 'seccionesModel'], ['file', 'fileModel'], ['terna', 'ternaModel'],
        ['docente', 'docenteModel'], ['alumno', 'alumnoModel'], ['periodos', 'periodoModel'], ['comentario', 'comentarioModel']]) {
        db[key] = require(`../app/models/${file}`)(sequelize);
    }
    require('../app/models/cargaDocumentalModels')(db); require('../app/models/practicaModels')(db);
    tables = new Map(); mutations = []; conflicts = []; log = jest.fn();
    for (const name of ['detalle_periodo', 'archivo', 'terna', 'docente', 'alumno', 'periodos', 'comentario']) {
        addTable(name, sequelize.models[name].getAttributes());
    }
    delete tables.get('detalle_periodo').columns.observacion;
    delete tables.get('archivo').columns.revision; delete tables.get('terna').columns.defensa;
    for (const field of ['fileTypeId', 'archivoId', 'version', 'autorRol']) delete tables.get('comentario').columns[field];
    tables.get('comentario').columns.modulo.type = "ENUM('TERNA','CARGA_ASIGNADA')";
    query = {
        queryGenerator: sequelize.getQueryInterface().queryGenerator,
        showAllTables: jest.fn(async () => [...tables.keys()]),
        describeTable: jest.fn(async name => tables.get(name).columns),
        showIndex: jest.fn(async name => tables.get(name).indexes),
        getForeignKeyReferencesForTable: jest.fn(async name => tables.get(name).links.map(link => ({
            constraintName: link.name, columnName: link.field, referencedTableName: link.target, referencedColumnName: link.targetKey
        }))),
        createTable: jest.fn(async (name, attributes) => { mutations.push(`create:${name}`); addTable(name, attributes); }),
        addColumn: jest.fn(async (name, field, attribute) => { mutations.push(`column:${name}.${field}`); tables.get(name).columns[field] = native(attribute); }),
        changeColumn: jest.fn(async (name, field, attribute) => { mutations.push(`change:${name}.${field}`); tables.get(name).columns[field] = native(attribute); }),
        addIndex: jest.fn(async (name, fields, options) => {
            mutations.push(`index:${name}.${options.name}`);
            tables.get(name).indexes.push({ ...options, fields: fields.map(attribute => ({ attribute })) });
        }),
        addConstraint: jest.fn(async (name, options) => {
            mutations.push(`link:${name}.${options.fields[0]}`);
            tables.get(name).links.push({ tableName: name, name: options.name, field: options.fields[0], target: options.references.table,
                targetKey: options.references.field, targetSchema: destination.schemaName, deleteRule: options.onDelete, updateRule: options.onUpdate });
        })
    };
    jest.spyOn(sequelize, 'getQueryInterface').mockReturnValue(query);
    jest.spyOn(sequelize, 'close');
    jest.spyOn(sequelize, 'query').mockImplementation(async sql => {
        if (sql.startsWith('SELECT DATABASE()')) return [{ ...destination }];
        if (sql.includes('information_schema.TABLES')) return [...tables.values()];
        if (sql.includes('information_schema.COLUMNS')) return [...tables.values()].flatMap(table => Object.entries(table.columns).map(([name, column]) => ({
            ...column, tableName: table.name, name, nullable: column.allowNull ? 'YES' : 'NO', columnKey: column.primaryKey ? 'PRI' : '', extra: column.autoIncrement ? 'auto_increment' : ''
        })));
        if (sql.includes('information_schema.STATISTICS')) return [...tables.values()].flatMap(table => table.indexes.flatMap(index => index.fields.map((field, position) => ({
            tableName: table.name, name: index.name, nonUnique: index.unique ? 0 : 1, position: position + 1,
            field: field.attribute, prefixLength: field.length ?? null, direction: field.order === 'DESC' ? 'D' : 'A', type: index.type || 'BTREE'
        }))));
        if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [...tables.values()].flatMap(table => table.links);
        if (sql.startsWith('SELECT 1 AS found')) return conflicts.some(pattern => sql.includes(pattern)) ? [{ found: 1 }] : [];
        throw new Error('Consulta inesperada en el arnés simulado.');
    });
});

afterEach(async () => {
    if (!sequelize.close.mock?.calls.length) await sequelize.close();
    jest.restoreAllMocks();
});

test('check informa las cinco migraciones pendientes sin DDL y verify retorna error hasta completar', async () => {
    const result = await execute(sequelize, 'check', { log });
    expect(result.schema).toBe('synthetic'); expect(result.code).toBe(0);
    expect(result.results).toHaveLength(5); expect(result.results.every(item => item.status === 'PENDING')).toBe(true);
    expect((await execute(sequelize, 'verify', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('la migración de práctica conserva su función pública con tipos MySQL simulados', async () => {
    await require('../app/migrations/addPracticaLifecycle')(sequelize);
    expect(query.createTable).toHaveBeenCalledTimes(3);
});

test('aplica los cinco scripts reales en orden, verifica y una segunda ejecución no duplica DDL', async () => {
    const result = await execute(sequelize, 'migrate', { log });
    expect(result.results.flatMap(item => item.issues)).toEqual([]);
    expect(log.mock.calls.filter(([message]) => message.includes('FAILED'))).toEqual([]);
    expect(result.code).toBe(0);
    expect(mutations[0]).toBe('column:detalle_periodo.observacion');
    expect(mutations.indexOf('column:terna.defensa')).toBeLessThan(mutations.indexOf('create:carga_documento'));
    expect(mutations.indexOf('create:carga_version')).toBeLessThan(mutations.indexOf('create:practica'));
    expect(mutations.indexOf('create:correo_evento')).toBeLessThan(mutations.indexOf('change:comentario.modulo'));
    expect(mutations.indexOf('column:comentario.autorRol')).toBeLessThan(mutations.indexOf('index:comentario.comentario_documento_terna'));
    const applied = [...mutations];
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(0);
    expect((await execute(sequelize, 'verify', { log })).code).toBe(0); expect(mutations).toEqual(applied);
    expect(log).toHaveBeenCalledWith('addDocumentObservations: SKIPPED');
});

test('reconoce una aplicación parcial compatible de INC-07 y completa solo sus elementos pendientes', async () => {
    tables.get('comentario').columns.fileTypeId = native(sequelize.models.comentario.getAttributes().fileTypeId);
    const check = await execute(sequelize, 'check', { log });
    expect(check.results[4].status).toBe('PARTIAL');
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(0);
    expect(mutations).not.toContain('column:comentario.fileTypeId');
});

test.each([
    ['tipo', column => { column.type = 'BIGINT'; }],
    ['nulabilidad', column => { column.allowNull = false; }],
    ['clave', column => { column.primaryKey = true; }],
    ['signo', column => { column.type = 'INT UNSIGNED'; }]
])('la incompatibilidad de %s en la última migración impide todo DDL', async (label, change) => {
    const column = native(sequelize.models.comentario.getAttributes().fileTypeId); change(column);
    tables.get('comentario').columns.fileTypeId = column;
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test.each(['unique', 'orden', 'prefijo', 'dirección'])('rechaza índice documental incompatible: %s', async variant => {
    const expected = createContracts(sequelize)[4].tables[0].indexes[0];
    const index = { ...expected, fields: expected.fields.map(attribute => ({ attribute })) };
    if (variant === 'unique') index.unique = true;
    if (variant === 'orden') index.fields.reverse();
    if (variant === 'prefijo') index.fields[0].length = 3;
    if (variant === 'dirección') index.fields[0].order = 'DESC';
    tables.get('comentario').indexes.push(index);
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('un ENUM inesperado se reporta sin perder ni transformar módulos históricos', async () => {
    tables.get('comentario').columns.modulo.type = "ENUM('TERNA')";
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('la ausencia de una columna histórica de comentario bloquea todo el lote', async () => {
    delete tables.get('comentario').columns.modulo;
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('la ampliación del ENUM conserva también valores históricos adicionales sin reordenarlos', async () => {
    tables.get('comentario').columns.modulo.type = "ENUM('TERNA','CARGA_ASIGNADA','HISTORICO')";
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(0);
    expect(tables.get('comentario').columns.modulo.type).toBe("ENUM('TERNA','CARGA_ASIGNADA','HISTORICO','DOCUMENTO_TERNA')");
    expect(sequelize.query.mock.calls.every(([sql]) => sql.startsWith('SELECT '))).toBe(true);
});

test('verify es de solo lectura incluso cuando encuentra incompatibilidades', async () => {
    tables.get('archivo').columns.revision = { type: 'TEXT', allowNull: true };
    expect((await execute(sequelize, 'verify', { log })).code).toBe(1); expect(mutations).toEqual([]);
    expect(sequelize.query.mock.calls.every(([sql]) => sql.startsWith('SELECT '))).toBe(true);
});

test('un motor no compatible impide crear las tablas relacionadas', async () => {
    tables.get('docente').engine = 'MyISAM';
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('si el DDL no produce el esquema esperado, falla la verificación y no continúa', async () => {
    query.addColumn.mockImplementationOnce(async () => {});
    const result = await execute(sequelize, 'migrate', { log });
    expect(result.code).toBe(1); expect(result.results[0].pending).toContain('Falta detalle_periodo.observacion.');
    expect(query.createTable).not.toHaveBeenCalled(); expect(query.addColumn).toHaveBeenCalledTimes(1);
});

test('una tabla nueva parcialmente creada no recibe reconstrucciones ni columnas obligatorias automáticas', async () => {
    addTable('practica', { ternaId: sequelize.models.practica.getAttributes().ternaId });
    const check = await execute(sequelize, 'check', { log });
    expect(check.results[3].issues.join(' ')).toContain('Tabla parcial');
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('tras fallar el DDL se detiene y check permite identificar/reanudar los elementos aplicados', async () => {
    query.addColumn.mockImplementationOnce(async (name, field, attribute) => {
        mutations.push(`column:${name}.${field}`); tables.get(name).columns[field] = native(attribute);
        throw new Error('Fallo después de aplicar DDL.');
    });
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1);
    expect(query.createTable).not.toHaveBeenCalled(); expect(query.changeColumn).not.toHaveBeenCalled();
    expect((await execute(sequelize, 'check', { log })).results[0].status).toBe('COMPLETE');
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(0);
    expect(mutations.filter(item => item === 'column:detalle_periodo.observacion')).toHaveLength(1);
});

test('detecta relaciones faltantes de una tabla parcial y reglas incompatibles sin desactivar restricciones', async () => {
    await execute(sequelize, 'migrate', { log }); mutations.length = 0;
    tables.get('defensa_solicitud').links[0].deleteRule = 'CASCADE';
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1);
    tables.get('defensa_solicitud').links = [];
    expect((await execute(sequelize, 'check', { log })).results[3].issues.join(' ')).toContain('ausente');
    expect(mutations).toEqual([]);
});

test('completa un enlace circular faltante sin duplicar tablas o índices', async () => {
    await execute(sequelize, 'migrate', { log }); mutations.length = 0;
    const table = tables.get('carga_documento'); table.links = table.links.filter(link => link.field !== 'versionActualId');
    expect((await execute(sequelize, 'check', { log })).results[2].status).toBe('PARTIAL');
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(0);
    expect(mutations).toEqual(['link:carga_documento.versionActualId']);
});

test('detecta duplicados antes de crear índices únicos y no imprime valores de registros', async () => {
    await execute(sequelize, 'migrate', { log }); mutations.length = 0;
    tables.get('correo_evento').indexes = tables.get('correo_evento').indexes.filter(index => index.name !== 'correo_evento_clave_unica');
    conflicts.push('GROUP BY `clave`');
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('detecta referencias huérfanas antes de añadir enlaces pendientes', async () => {
    await execute(sequelize, 'migrate', { log }); mutations.length = 0;
    tables.get('carga_documento').links = tables.get('carga_documento').links.filter(link => link.field !== 'versionActualId');
    conflicts.push('LEFT JOIN `carga_version`');
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1); expect(mutations).toEqual([]);
});

test('valida dependencia física, colación y esquema de destino antes de cualquier DDL', async () => {
    tables.get('docente').columns.docenteId.collation = 'latin1_swedish_ci';
    expect((await execute(sequelize, 'migrate', { log })).code).toBe(1);
    tables.delete('docente'); expect((await execute(sequelize, 'migrate', { log })).code).toBe(1);
    sequelize.getDatabaseName = () => 'otro_esquema';
    await expect(execute(sequelize, 'migrate', { log })).rejects.toThrow('no coincide'); expect(mutations).toEqual([]);
});

test.each(['check', 'migrate', 'verify'])('%s cierra la conexión y devuelve el código correspondiente', async mode => {
    const code = await runCommand(mode, { connect: () => sequelize, log });
    expect(code).toBe(mode === 'verify' ? 1 : 0); expect(sequelize.close).toHaveBeenCalledTimes(1);
});

test('cierra la conexión si falla la lectura de metadatos y omite errores que contienen secretos', async () => {
    sequelize.query.mockRejectedValueOnce(new Error('credencial-sintetica-no-publicar'));
    expect(await runCommand('check', { connect: () => sequelize, log })).toBe(1);
    expect(sequelize.close).toHaveBeenCalledTimes(1); expect(JSON.stringify(log.mock.calls)).not.toContain('credencial-sintetica');
});

test('un fallo de migración también cierra la conexión y devuelve código 1', async () => {
    query.addColumn.mockRejectedValueOnce(new Error('fallo DDL simulado'));
    expect(await runCommand('migrate', { connect: () => sequelize, log })).toBe(1);
    expect(sequelize.close).toHaveBeenCalledTimes(1); expect(query.createTable).not.toHaveBeenCalled();
});

test('sin soporte JSON no se admite DDL ni se carga el arranque del API', async () => {
    sequelize.query.mockResolvedValueOnce([{ ...destination, jsonSupported: 0 }]);
    await expect(execute(sequelize, 'migrate', { log })).rejects.toThrow('soporte JSON'); expect(mutations).toEqual([]);
});

test('el fallo de cierre produce código distinto de cero', async () => {
    sequelize.close.mockRejectedValueOnce(new Error('fallo sintético'));
    expect(await runCommand('check', { connect: () => sequelize, log })).toBe(1);
    await sequelize.close();
});

test('un modo inválido no carga configuración y el ejecutable termina con código 1', async () => {
    const connect = jest.fn(); expect(await runCommand('incorrecto', { connect, log })).toBe(1);
    expect(connect).not.toHaveBeenCalled();
    const child = spawnSync(process.execPath, [path.join(__dirname, '../app/migrations/runMigrations.js'), 'incorrecto'], { encoding: 'utf8' });
    expect(child.status).toBe(1); expect(child.stdout).toContain('Modo inválido');
});

test('un error de configuración no se publica y produce salida distinta de cero', async () => {
    const connect = jest.fn(() => { throw new Error('dato-sintetico-reservado'); });
    expect(await runCommand('check', { connect, log })).toBe(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('dato-sintetico-reservado'); expect(mutations).toEqual([]);
});

test.each(['addSeccionesObservacion', 'addDocumentWorkflow', 'addCargaDocumental', 'addPracticaLifecycle', 'addDocumentObservations'])(
'el script individual %s conserva su export y delega su CLI sin cargar el arranque', async id => {
    const filename = path.join(__dirname, `../app/migrations/${id}.js`), entry = { exports: {} };
    const run = jest.fn(async () => 0), childProcess = {};
    const localRequire = name => name === './runMigrations' ? { runCommand: run }
        : name === './migrationSchema' ? require('../app/migrations/migrationSchema')
            : name === 'sequelize' ? require('sequelize') : (() => { throw new Error('Importación no autorizada.'); })();
    localRequire.main = entry;
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: localRequire, module: entry, process: childProcess });
    await Promise.resolve(); expect(typeof entry.exports).toBe('function');
    expect(run).toHaveBeenCalledWith('migrate', { only: id }); expect(childProcess.exitCode).toBe(0);
});
