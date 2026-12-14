'use strict';

const db = require('../config/db');
const { DAYS, COLUMNS, normalize } = require('./cargaImportParser');
const { overlaps, effectiveSchedule, assignmentConflict, sameOffering, exceptionalOverlap, commonClassDate,
    encodeObservation, scheduleError, dateOnly, academicCoincidences, academicWarnings } = require('./classScheduleService');
const { lockResources, assignmentSnapshot, transactionOptions } = require('./academicAssignmentService');
const { effectiveClass } = require('./availabilityRules');

function validDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function exactRetry(a, b) {
    return ['id_periodo', 'id_ccb', 'docenteId', 'seccion', 'fecha_inicio', 'fecha_final', 'campus'].every(key => String(a[key]) === String(b[key])) &&
        a.dias_semana.join(',') === b.dias_semana.join(',') &&
        a.hora_inicio.slice(0, 5) === b.hora_inicio.slice(0, 5) && a.hora_final.slice(0, 5) === b.hora_final.slice(0, 5);
}

// Validation uses daily segments; persistence retains academic ranges. Never
// combine different source rows or curricular associations, or bridge a gap.
function academicRanges(segments) {
    const ranges = [];
    for (const segment of segments.slice().sort((a, b) => a.id_ccb - b.id_ccb || a.dia_inicio - b.dia_inicio)) {
        const previous = ranges[ranges.length - 1];
        if (previous && previous.id_ccb === segment.id_ccb && previous.dia_final + 1 === segment.dia_inicio) {
            previous.dia_final = segment.dia_final;
            previous.dias_semana.push(...segment.dias_semana);
        } else ranges.push({ ...segment, dias_semana: [...segment.dias_semana] });
    }
    return ranges;
}

function importedSpecial(row, course, period, days) {
    const ordinaryDays = course.creditos === 3 ? [1, 2, 3, 4] : course.creditos === 4 ? [1, 2, 3, 4, 5] : null;
    const duration = (Date.parse(`2000-01-01T${row.hora_final}:00Z`) - Date.parse(`2000-01-01T${row.hora_inicio}:00Z`)) / 60000;
    // Credits/type alone never prove a special assignment. The actual distribution,
    // validity or an explicit source classification must provide independent evidence.
    return ['SI', '1', 'TRUE'].includes(normalize(row.horario_especial)) || days.includes(6) ||
        duration > ([2, 3].includes(Number(course.TipoClase)) ? 110 : 50) ||
        [2, 3].includes(Number(course.TipoClase)) ||
        (ordinaryDays ? days.join(',') !== ordinaryDays.join(',') : false) ||
        row.fecha_inicio !== dateOnly(period.fecha_inicio) || row.fecha_final !== dateOnly(period.fecha_final);
}

async function prepare(rows, id_periodo, facultadId, transaction) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 3000 ||
        typeof id_periodo !== 'string' || typeof facultadId !== 'string' || !facultadId) {
        throw { status: 400, message: 'Selecciona período, carrera y entre 1 y 3000 clases.' };
    }
    const period = await db.periodos.findByPk(id_periodo, { transaction });
    if (!period) throw { status: 400, message: 'El período seleccionado no existe.' };
    const columns = await db.sequelize.getQueryInterface().describeTable('detalle_periodo', { transaction });
    const hasObservation = Boolean(columns.observacion);
    if (transaction && !hasObservation) {
        throw { status: 503, message: 'La base de datos necesita actualizarse antes de importar. Ejecuta npm run migrate:secciones en el entorno de la API.' };
    }
    const destinations = await db.carrera_clase_bloque.findAll({ ...(facultadId === '*' ? {} : { where: { facultadId } }), transaction });
    const blocks = destinations.filter(block => facultadId === '*' || String(block.facultadId) === facultadId);
    const teachers = transaction ? await lockResources(blocks, rows.map(row => String(row?.docenteId ?? '').trim()), transaction) :
        await db.docente.findAll({ attributes: ['docenteId', 'nombre', 'estadoDocente'], transaction });
    const snapshot = await assignmentSnapshot(transaction, hasObservation);
    const scheduled = await db.terna.findAll({ attributes: ['ternaId', 'defensa'], transaction });
    const teacherMap = new Map(teachers.map(teacher => [String(teacher.docenteId), teacher]));
    const courseMap = snapshot.courses;
    const records = snapshot.assignments.flatMap(record => scheduleError(record) ? [record] : record.dias_semana.map(day => ({
        ...record, dia_inicio: day, dia_final: day, dias_semana: [day],
        retryObservation: record.dias_semana.length > 1 ? record.observacion : undefined
    })));
    const pending = [];
    const validationPending = [];
    const output = [];
    let duplicates = 0;
    let omitted = 0;

    for (const [index, source] of rows.entries()) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
            throw { status: 400, message: 'El contenido de las filas no es válido.' };
        }
        const row = Object.fromEntries(COLUMNS.map(key => [key, String(source[key] ?? '').trim()]));
        const code = normalize(row.codigo).split('-').pop();
        const matching = blocks.filter(block => normalize(block.id_clase) === code &&
            (facultadId === '*' || String(block.facultadId) === facultadId));
        if (facultadId !== '*' && !matching.length) {
            omitted++;
            continue;
        }
        const errors = [];
        const warnings = [];
        const coincidences = [];
        let classification = 'Válida';
        if (!hasObservation) warnings.push('Falta actualizar la base de datos para confirmar la importación. Puedes revisar y descargar el Excel; las cargas existentes se comparan usando las fechas del período.');
        const teacher = teacherMap.get(row.docenteId);
        const course = courseMap.get(code);
        const days = normalize(row.dias).split(/[\s,;]+/).filter(Boolean);
        if (Object.values(row).some(value => value.length > 1000)) errors.push('Una celda supera los 1000 caracteres.');
        if (!teacher || Number(teacher.estadoDocente) !== 1) errors.push('Docente inexistente o inactivo.');
        if (teacher && row.nombre_docente && normalize(row.nombre_docente) !== normalize(teacher.nombre)) {
            warnings.push(`Nombre en catálogo: ${teacher.nombre}. Se utiliza el identificador ${row.docenteId}.`);
        }
        if (!course || !matching.length) errors.push(facultadId === '*'
            ? 'Asignatura sin bloque en ninguna carrera del catálogo.'
            : 'Asignatura sin bloque en la carrera seleccionada.');
        if (matching.length > 1) warnings.push(`Se crearán horarios en ${matching.length} bloques de las carreras de destino.`);
        if (course && row.nombre_clase && normalize(row.nombre_clase) !== normalize(course.nombre_clase)) {
            warnings.push(`Asignatura en catálogo: ${course.nombre_clase}.`);
        }
        if (!/^[A-Za-z0-9-]{1,10}$/.test(row.seccion)) errors.push('Sección requerida, máximo 10 caracteres.');
        if (![row.hora_inicio, row.hora_final].every(time => /^([01]\d|2[0-3]):[0-5]\d$/.test(time)) ||
            row.hora_inicio >= row.hora_final) errors.push('El horario no es válido. Usa HH:mm y hora final posterior.');
        if (!days.length || days.some(day => !DAYS.includes(day))) errors.push('Días válidos: LUN MAR MIE JUE VIE SAB DOM.');
        if (days.includes('DOM')) errors.push('Los calendarios actuales no admiten domingo.');
        if (![row.fecha_inicio, row.fecha_final].every(validDate) || row.fecha_inicio > row.fecha_final) {
            errors.push('Las fechas deben ser válidas y la fecha final no puede ser anterior a la inicial.');
        }
        if (row.creditos && (!/^\d+$/.test(row.creditos) || (course?.creditos != null && Number(row.creditos) !== Number(course.creditos)))) {
            errors.push('Los créditos SAP no coinciden con el catálogo o no son válidos. Revisa la identidad académica.');
        }
        const effectiveDays = [...new Set(days.map(day => DAYS.indexOf(day) + 1))].sort((a, b) => a - b);
        const validDistribution = course && !scheduleError(effectiveSchedule({ ...row, dias_semana: effectiveDays,
            dia_inicio: Math.min(...effectiveDays), dia_final: Math.max(...effectiveDays) }, period));
        const special = validDistribution ? importedSpecial(row, course, period, effectiveDays) : undefined;
        if (!errors.length) {
            const generated = [];
            const metadata = { fecha_inicio: row.fecha_inicio, fecha_final: row.fecha_final, dias_semana: effectiveDays,
                horario_especial: special,
                tipo_asignacion: normalize(row.tipo_asignacion), campus: row.campus,
                creditos: row.creditos ? Number(row.creditos) : course.creditos };
            for (const block of matching) {
                for (const day of new Set(days)) {
                    const stored = {
                        id_periodo, id_ccb: block.id_ccb, docenteId: row.docenteId, seccion: row.seccion,
                        hora_inicio: row.hora_inicio, hora_final: row.hora_final,
                        dia_inicio: DAYS.indexOf(day) + 1, dia_final: DAYS.indexOf(day) + 1,
                        observacion: encodeObservation(metadata,
                            `[SAP ${row.fecha_inicio} ${row.fecha_final}] Campus: ${row.campus || 'Sin indicar'}. ${row.observacion}`)
                    };
                    const record = { ...effectiveSchedule(stored, period), origen_fila: index + 1, id_clase: block.id_clase,
                        facultadId: block.facultadId, id_bloque: block.id_bloque };
                    scheduled.forEach(terna => {
                        const defense = terna.defensa;
                        if (defense && Array.isArray(defense.docentes) && defense.docentes.map(String).includes(row.docenteId) &&
                            effectiveClass(record, period, defense.fecha) && overlaps(record.hora_inicio, record.hora_final, defense.inicio, defense.fin)) {
                            const warning = `Conflicto con defensa de terna ${terna.ternaId} el ${defense.fecha} ${defense.inicio}–${defense.fin}. Se conservan carga y defensa; requiere resolución administrativa.`;
                            if (!warnings.includes(warning)) warnings.push(warning);
                        }
                    });
                    const others = [...records, ...validationPending, ...generated];
                    coincidences.push(...academicCoincidences(record, others));
                    if (others.some(candidate => exactRetry(candidate, record) &&
                        (candidate.retryObservation === undefined || candidate.retryObservation === record.observacion))) {
                        duplicates++;
                        if (!errors.length) classification = 'Duplicidad';
                        continue;
                    }
                    const unresolved = others.find(candidate => candidate.docenteId === record.docenteId && scheduleError(candidate));
                    const conflict = unresolved ? { kind: 'IDENTIDAD_NO_RESUELTA', message: 'Una asignación existente tiene vigencia u horario no verificable.' } :
                        assignmentConflict(record, others);
                    if (conflict) {
                        if (!errors.length) classification = { CONFLICTO_DOCENTE: 'Conflicto docente',
                            DUPLICIDAD: 'Duplicidad', IDENTIDAD_NO_RESUELTA: 'Identidad académica no resuelta' }[conflict.kind];
                        errors.push(`${conflict.message} (${day} ${row.hora_inicio})`);
                    } else if (!errors.length && others.some(candidate => candidate.facultadId !== record.facultadId && sameOffering(record, candidate))) {
                        classification = 'Válida como impartición general';
                    } else if (!errors.length && others.some(candidate => candidate.docenteId === record.docenteId && commonClassDate(record, candidate) &&
                        overlaps(record.hora_inicio, record.hora_final, candidate.hora_inicio, candidate.hora_final) && exceptionalOverlap(record, candidate))) {
                        classification = 'Válida mediante excepción RA-25';
                    }
                    generated.push(record);
                }
            }
            if (!errors.length) {
                validationPending.push(...generated);
                pending.push(...academicRanges(generated));
            }
        }
        warnings.push(...academicWarnings(coincidences));
        if (errors.length && classification === 'Válida') classification = !course || !matching.length ? 'Identidad académica no resuelta' : 'Datos estructuralmente inválidos';
        output.push({ ...row, ...(special === undefined ? {} : { horario_especial_efectivo: special }),
            fila: index + 1, clasificacion: classification, errores: [...new Set(errors)], advertencias: warnings,
            destinos: [...new Set(matching.map(block => `${block.facultadId} · Bloque ${block.id_bloque}`))] });
    }
    return { filas: output, registros: pending, duplicados: duplicates, omitidas: omitted };
}

async function confirm(rows, id_periodo, facultadId) {
    return db.sequelize.transaction(transactionOptions(), async transaction => {
        const result = await prepare(rows, id_periodo, facultadId, transaction);
        if (!result.filas.length) {
            throw { status: 400, message: 'No se encontraron clases de la carrera seleccionada para importar.' };
        }
        if (result.filas.some(row => row.errores.length)) {
            throw { status: 409, message: 'La carga contiene errores. Actualiza la vista previa antes de importar.', filas: result.filas };
        }
        if (result.registros.length) {
            await db.detalle_periodo.bulkCreate(result.registros, { transaction, validate: true, fields: [
                'id_periodo', 'id_ccb', 'docenteId', 'seccion', 'hora_inicio', 'hora_final', 'dia_inicio', 'dia_final', 'observacion'
            ] });
        }
        const advertencias = [...new Set(result.filas.flatMap(row => row.advertencias.filter(message =>
            message.startsWith('Conflicto con defensa') || message.startsWith('Coincidencia académica'))))];
        return { insertados: result.registros.length, duplicados: result.duplicados, ...(advertencias.length ? { advertencias } : {}) };
    });
}

module.exports = { prepare, confirm };
