'use strict';

// Independent DML recovery adapter. Does not load configuration, sync or runners.
function createAdapter(sequelize, Sequelize) {
    const select = (sql, replacements = {}, transaction) => sequelize.query(sql, { replacements, transaction, type: Sequelize.QueryTypes.SELECT });
    const quote = value => '`' + String(value).replace(/`/g, '``') + '`';
    async function read(period, transaction, lock = false) {
        const [{ schema }] = await select('SELECT DATABASE() AS `schema`', {}, transaction);
        if (!schema) throw new Error('No se seleccionó un esquema.');
        const tables = await select('SELECT TABLE_NAME AS name, ENGINE AS engine, TABLE_TYPE AS kind FROM information_schema.TABLES WHERE TABLE_SCHEMA = :schema ORDER BY TABLE_NAME', { schema }, transaction);
        const columns = await select('SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = :schema ORDER BY TABLE_NAME, ORDINAL_POSITION', { schema }, transaction);
        const indexes = await select('SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique, COLUMN_NAME AS columnName, SEQ_IN_INDEX AS position FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = :schema AND TABLE_NAME = \'detalle_periodo\' ORDER BY INDEX_NAME, SEQ_IN_INDEX', { schema }, transaction);
        const foreignKeys = await select('SELECT TABLE_SCHEMA AS sourceSchema, TABLE_NAME AS tableName, COLUMN_NAME AS columnName, CONSTRAINT_NAME AS name, REFERENCED_COLUMN_NAME AS targetColumn FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_SCHEMA = :schema AND REFERENCED_TABLE_NAME = \'detalle_periodo\' ORDER BY TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION', { schema }, transaction);
        const triggers = await select('SELECT TRIGGER_SCHEMA AS schemaName, TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS tableName, ACTION_STATEMENT AS statement FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = :schema ORDER BY TRIGGER_NAME', { schema }, transaction);
        const blockers = [];
        const required = ['detalle_periodo', 'periodos', 'carrera_clase_bloque', 'clases', 'docente', 'carga_documento', 'comentario'];
        for (const name of required) {
            const table = tables.find(table => table.name === name);
            if (!table || table.kind !== 'BASE TABLE' || table.engine?.toUpperCase() !== 'INNODB') blockers.push(`Tabla ${name} ausente o no transaccional InnoDB.`);
        }
        const expected = { id_detalle: /^int(?:\(\d+\))?$/i, docenteId: /^varchar\(13\)$/i, id_ccb: /^int(?:\(\d+\))?$/i,
            id_periodo: /^varchar\(10\)$/i, seccion: /^varchar\(10\)$/i, hora_inicio: /^time(?:\(0\))?$/i,
            hora_final: /^time(?:\(0\))?$/i, dia_inicio: /^int(?:\(\d+\))?$/i, dia_final: /^int(?:\(\d+\))?$/i, observacion: /^text$/i };
        for (const [name, type] of Object.entries(expected)) {
            const column = columns.find(column => column.tableName === 'detalle_periodo' && column.name === name);
            if (!column || !type.test(column.type) || (name === 'id_detalle' && (column.nullable !== 'NO' || !column.extra.includes('auto_increment')))) blockers.push(`Columna detalle_periodo.${name} incompatible.`);
        }
        const primary = indexes.filter(index => index.name === 'PRIMARY');
        if (primary.length !== 1 || primary[0].columnName !== 'id_detalle') blockers.push('Clave primaria incompatible.');
        if (indexes.some(index => index.name !== 'PRIMARY' && Number(index.nonUnique) === 0)) blockers.push('Índice único adicional: requiere revisión antes de consolidar rangos.');
        const dependencies = [{ sourceSchema: schema, tableName: 'carga_documento', columnName: 'asignacionId' }];
        for (const ref of foreignKeys) {
            if (ref.sourceSchema !== schema || ref.targetColumn !== 'id_detalle') blockers.push('Referencia física fuera del esquema o a una columna no prevista.');
            else if (!dependencies.some(item => item.tableName === ref.tableName && item.columnName === ref.columnName)) dependencies.push(ref);
        }
        // Detect potential logical references even if the physical FK was never created.
        for (const column of columns.filter(column => column.tableName !== 'detalle_periodo' && /^(id_detalle|asignacionId)$/i.test(column.name))) {
            if (!dependencies.some(ref => ref.tableName === column.tableName && ref.columnName === column.name)) dependencies.push({ sourceSchema: schema, tableName: column.tableName, columnName: column.name });
        }
        const touched = ['detalle_periodo', 'comentario', ...dependencies.map(ref => ref.tableName)];
        if (triggers.some(trigger => touched.includes(trigger.tableName))) blockers.push('Triggers en tablas involucradas: revisión expresa requerida.');
        for (const ref of dependencies) {
            const table = tables.find(table => table.name === ref.tableName);
            if (!table || table.engine?.toUpperCase() !== 'INNODB') blockers.push(`Dependencia ${ref.tableName} no transaccional.`);
            if (!columns.some(column => column.tableName === ref.tableName && column.name === ref.columnName)) blockers.push(`Referencia ${ref.tableName}.${ref.columnName} ausente.`);
        }
        // Incompatible structure must be reported without attempting DML or unsafe reads.
        if (blockers.length) return { schema, period: null, rows: [], blocks: [], courses: [], teachers: [], references: [], blockers,
            structure: { tables, columns, indexes, foreignKeys, triggers } };
        const locking = lock ? ' FOR UPDATE' : '';
        const periods = await select(`SELECT * FROM periodos WHERE id_periodo = :period${locking}`, { period }, transaction);
        const rows = await select(`SELECT * FROM detalle_periodo WHERE id_periodo = :period ORDER BY id_detalle${locking}`, { period }, transaction);
        const ids = rows.map(row => row.id_detalle);
        const blocks = ids.length ? await select(`SELECT * FROM carrera_clase_bloque WHERE id_ccb IN (:ids) ORDER BY id_ccb${locking}`, { ids: [...new Set(rows.map(row => row.id_ccb))] }, transaction) : [];
        const courses = blocks.length ? await select(`SELECT * FROM clases WHERE id_clase IN (:ids) ORDER BY id_clase${locking}`, { ids: [...new Set(blocks.map(row => row.id_clase))] }, transaction) : [];
        const teachers = ids.length ? await select(`SELECT docenteId FROM docente WHERE docenteId IN (:ids) ORDER BY docenteId${locking}`, { ids: [...new Set(rows.map(row => row.docenteId))] }, transaction) : [];
        const references = [];
        if (ids.length) {
            for (const ref of dependencies) {
                const hits = await select(`SELECT ${quote(ref.columnName)} AS id FROM ${quote(ref.tableName)} WHERE ${quote(ref.columnName)} IN (:ids) ORDER BY ${quote(ref.columnName)}${locking}`, { ids }, transaction);
                const counts = new Map();
                hits.forEach(hit => counts.set(Number(hit.id), (counts.get(Number(hit.id)) || 0) + 1));
                counts.forEach((count, id) => references.push({ table: ref.tableName, column: ref.columnName, id, count, kind: 'physical-or-detected' }));
            }
            const comments = await select(`SELECT referenciaId AS id FROM comentario WHERE modulo = 'CARGA_ASIGNADA' AND referenciaId IN (:ids) ORDER BY referenciaId${locking}`, { ids }, transaction);
            const counts = new Map();
            comments.forEach(hit => counts.set(Number(hit.id), (counts.get(Number(hit.id)) || 0) + 1));
            counts.forEach((count, id) => references.push({ table: 'comentario', column: 'referenciaId', id, count, kind: 'CARGA_ASIGNADA' }));
        }
        return { schema, period: periods[0] || null, rows, blocks, courses, teachers, references, blockers,
            structure: { tables, columns, indexes, foreignKeys, triggers } };
    }
    return { read,
        transaction: callback => sequelize.transaction({ isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE }, callback),
        async updateRange(period, group, transaction) {
            const [, affected] = await sequelize.query('UPDATE detalle_periodo SET dia_inicio = :from, dia_final = :to WHERE id_periodo = :period AND id_detalle = :id', {
                replacements: { period, id: group.retainedId, ...group.proposedRange }, transaction, type: Sequelize.QueryTypes.UPDATE
            });
            if (Number(affected) !== 1) throw new Error('Actualización inesperada de la asignación conservada.');
        },
        async retire(period, ids, transaction) {
            const affected = await sequelize.query('DELETE FROM detalle_periodo WHERE id_periodo = :period AND id_detalle IN (:ids)', {
                replacements: { period, ids }, transaction, type: Sequelize.QueryTypes.BULKDELETE
            });
            if (Number(affected) !== ids.length) throw new Error('Retirada inesperada de fragmentos.');
        }
    };
}

module.exports = { createAdapter };
