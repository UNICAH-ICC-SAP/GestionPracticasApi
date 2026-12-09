'use strict';

const db = require('../config/db');
const { effectiveSchedule, scheduleError, assignmentConflict, sameOffering, encodeObservation,
    scheduleMetadata, observationText, publicAssignment, minutes, dateOnly, academicCoincidences, academicWarnings } = require('./classScheduleService');
const { academicDefenseWarning } = require('./availabilityService');

const plain = row => row.get ? row.get({ plain: true }) : row;
const fail = (message, status = 400, extra = {}) => { throw { status, message, ...extra }; };

// Manual writes and import confirmation acquire the same existing parent rows in
// the same order. READ COMMITTED reads the state committed before lock acquisition.
async function lockResources(blocks, teacherIds, transaction) {
    await db.facultad.findAll({ attributes: ['facultadId'],
        where: { facultadId: [...new Set(blocks.map(row => String(row.facultadId)))].sort() },
        order: [['facultadId', 'ASC']], transaction, lock: transaction.LOCK.UPDATE });
    return db.docente.findAll({ attributes: ['docenteId', 'nombre', 'estadoDocente'],
        where: { docenteId: [...new Set(teacherIds.map(String))].sort() },
        order: [['docenteId', 'ASC']], transaction, lock: transaction.LOCK.UPDATE });
}

async function assignmentSnapshot(transaction, hasObservation = true) {
    const attributes = ['id_detalle', 'id_periodo', 'id_ccb', 'docenteId', 'seccion', 'dia_inicio', 'dia_final', 'hora_inicio', 'hora_final'];
    if (hasObservation) attributes.push('observacion');
    const [rows, periods, blocks, courses] = await Promise.all([
        db.detalle_periodo.findAll({ attributes, transaction }),
        db.periodos.findAll({ attributes: ['id_periodo', 'fecha_inicio', 'fecha_final'], transaction }),
        db.carrera_clase_bloque.findAll({ transaction }),
        db.clases.findAll({ attributes: ['id_clase', 'nombre_clase', 'creditos', 'TipoClase'], transaction })
    ]);
    const periodMap = new Map(periods.map(row => [String(row.id_periodo), row]));
    const blockMap = new Map(blocks.map(row => [String(row.id_ccb), plain(row)]));
    const courseMap = new Map(courses.map(row => [String(row.id_clase).toUpperCase(), plain(row)]));
    const assignments = rows.map(instance => {
        const row = plain(instance);
        const block = blockMap.get(String(row.id_ccb));
        const course = courseMap.get(String(block?.id_clase).toUpperCase());
        return { ...effectiveSchedule({ ...row, ...block, creditos: course?.creditos }, periodMap.get(String(row.id_periodo))),
            id_detalle: row.id_detalle, instance };
    });
    // Legacy SAP stores one row per weekday. Recognize the effective distribution
    // without merging rows or changing their documentary identity.
    const distributions = new Map();
    const keyFor = row => JSON.stringify([row.id_ccb, row.id_periodo, row.docenteId, row.seccion,
        row.hora_inicio, row.hora_final, row.fecha_inicio, row.fecha_final, row.campus]);
    assignments.forEach(row => distributions.set(keyFor(row),
        [...new Set([...(distributions.get(keyFor(row)) || []), ...row.dias_semana])].sort((a, b) => a - b)));
    assignments.forEach(row => { row.dias_imparticion = distributions.get(keyFor(row)); });
    return { assignments, blocks: blocks.map(plain), courses: courseMap, periodMap };
}

function assertAssignments(candidates, existing) {
    const accepted = [];
    const coincidences = [];
    for (const candidate of candidates) {
        const invalid = scheduleError(candidate);
        if (invalid) fail(invalid, 400, { kind: 'DATOS_INVALIDOS' });
        // Unknown existing metadata must not silently authorize an overlapping write.
        const unresolved = existing.find(row => String(row.docenteId) === String(candidate.docenteId) && scheduleError(row));
        if (unresolved) fail('Una asignación existente del docente tiene vigencia u horario no verificable.', 409,
            { kind: 'IDENTIDAD_NO_RESUELTA', id_detalle: unresolved.id_detalle });
        const others = [...existing, ...accepted];
        coincidences.push(...academicCoincidences(candidate, others));
        const conflict = assignmentConflict(candidate, others);
        if (conflict) fail(conflict.message, 400, conflict);
        accepted.push(candidate);
    }
    return academicWarnings(coincidences);
}

function transactionOptions() {
    return { isolationLevel: db.Sequelize.Transaction.ISOLATION_LEVELS.READ_COMMITTED };
}

async function saveManual(body, updating = false) {
    if (!body || Array.isArray(body) || typeof body !== 'object' || typeof body.id_clase !== 'string' || !body.id_clase ||
        typeof body.docenteId !== 'string' || !body.docenteId ||
        ['id_ccb', 'id_detalle', 'id_bloque'].some(key => body[key] !== undefined && (!Number.isInteger(body[key]) || body[key] < 1)) ||
        ['facultadId', 'id_periodo', 'tipo_asignacion', 'campus', 'observacion'].some(key => body[key] != null && typeof body[key] !== 'string')) {
        fail('Datos de asignación inválidos.', 400, { kind: 'DATOS_INVALIDOS' });
    }
    return db.sequelize.transaction(transactionOptions(), async transaction => {
        const period = await db.periodos.findOne({
            ...(body.id_periodo ? { where: { id_periodo: body.id_periodo } } : { order: [['fecha_final', 'DESC']], limit: 1 }), transaction
        });
        if (!period) fail('No se encontró el período seleccionado.');
        const catalog = await db.carrera_clase_bloque.findAll({ where: { id_clase: body.id_clase }, transaction });
        const blocks = catalog.map(plain).filter(row => String(row.id_clase) === String(body.id_clase) &&
            (!body.facultadId || String(row.facultadId) === String(body.facultadId)) &&
            (body.id_ccb == null || String(row.id_ccb) === String(body.id_ccb)) &&
            (body.id_bloque == null || String(row.id_bloque) === String(body.id_bloque)));
        if (!body.id_clase || !blocks.length) fail('Identidad académica no resuelta en el pensum seleccionado.', 400, { kind: 'IDENTIDAD_NO_RESUELTA' });
        // Updates also lock the former teacher. The row is re-read after acquiring locks.
        const before = updating ? (await db.detalle_periodo.findAll({ where: {
            id_periodo: period.id_periodo, ...(body.id_detalle != null ? { id_detalle: body.id_detalle } : { seccion: body.seccion })
        }, transaction })).map(row => ({ id_detalle: row.id_detalle, docenteId: row.docenteId })) : [];
        const teachers = await lockResources(blocks, [body.docenteId, ...before.map(row => row.docenteId)], transaction);
        if (!teachers.some(row => String(row.docenteId) === String(body.docenteId) && Number(row.estadoDocente) === 1)) fail('Docente inexistente o inactivo.');
        const snapshot = await assignmentSnapshot(transaction);
        if (updating && before.some(old => snapshot.assignments.some(row => row.id_detalle === old.id_detalle &&
            String(row.docenteId) !== String(old.docenteId)))) fail('La asignación cambió durante la actualización. Vuelve a consultar.', 409);
        const course = snapshot.courses.get(String(body.id_clase).toUpperCase());
        if (!course) fail('Clase no encontrada.');
        let targets = [];
        if (updating) {
            targets = snapshot.assignments.filter(row => String(row.id_periodo) === String(period.id_periodo) &&
                String(row.id_clase) === String(body.id_clase) && blocks.some(block => String(block.id_ccb) === String(row.id_ccb)) &&
                (body.id_detalle != null ? String(row.id_detalle) === String(body.id_detalle) : row.seccion === body.seccion));
            if (!targets.length) fail('No se encontraron registros para actualizar.', 404);
            if (targets.some(row => !sameOffering(row, targets[0]))) fail('La sección identifica imparticiones diferentes. Selecciona la asignación mediante id_detalle.', 409);
        }
        const special = body.horario_especial === undefined ? targets[0]?.horario_especial === true :
            body.horario_especial === true || body.horario_especial === 1;
        if (![undefined, true, false, 0, 1].includes(body.horario_especial)) fail('Indicador de horario especial inválido.');
        const duration = [1, 4].includes(Number(course.TipoClase)) ? 50 : [2, 3].includes(Number(course.TipoClase)) ? 110 : 0;
        const end = minutes(body.hora_inicio) + duration;
        const endTime = special ? body.hora_final : `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
        const previous = targets[0];
        const days = special ? body.dias_semana ??
            (body.dia_inicio === undefined && body.dia_final === undefined ? targets[0]?.dias_semana : undefined) : undefined;
        if (days !== undefined && (!Array.isArray(days) || !days.length || days.some(day => !Number.isInteger(day) || day < 1 || day > 6))) fail('La distribución especial de días no es válida.');
        const dates = special ? { fecha_inicio: body.fecha_inicio ?? previous?.fecha_inicio ?? dateOnly(period.fecha_inicio),
            fecha_final: body.fecha_final ?? previous?.fecha_final ?? dateOnly(period.fecha_final) } : {};
        const section = body.seccion || `${body.hora_inicio?.slice(0, 2)}${String(snapshot.assignments.filter(row =>
            row.id_clase === body.id_clase && row.id_periodo === period.id_periodo &&
            row.hora_inicio?.slice(0, 2) === body.hora_inicio?.slice(0, 2)).reduce((max, row) =>
                Math.max(max, Number.parseInt(row.seccion.slice(2), 10) || 0), 0) + 1).padStart(2, '0')}`;
        if (!/^[A-Za-z0-9-]{1,10}$/.test(section)) fail('Sección requerida, máximo 10 caracteres.');
        const base = effectiveSchedule({ id_periodo: period.id_periodo, docenteId: body.docenteId, seccion: section,
            dia_inicio: days ? Math.min(...days) : Number(body.dia_inicio), dia_final: days ? Math.max(...days) : Number(body.dia_final),
            hora_inicio: body.hora_inicio, hora_final: endTime, horario_especial: special, dias_semana: days,
            ...dates, creditos: course.creditos, campus: body.campus ?? previous?.campus ?? '',
            tipo_asignacion: body.tipo_asignacion ?? previous?.tipo_asignacion ?? '' }, period);
        if (base.campus.length > 100 || base.tipo_asignacion.length > 40) fail('Campus o tipo de asignación inválido.');
        const candidates = (updating ? targets : blocks).map(row => ({ ...base,
            ...snapshot.blocks.find(block => String(block.id_ccb) === String(row.id_ccb)), id_detalle: updating ? row.id_detalle : undefined }));
        const warnings = assertAssignments(candidates, snapshot.assignments.filter(row => !targets.some(target => target.id_detalle === row.id_detalle)));
        const metadata = { horario_especial: special, dias_semana: base.dias_semana, fecha_inicio: base.fecha_inicio,
            fecha_final: base.fecha_final, tipo_asignacion: base.tipo_asignacion, creditos: base.creditos, campus: base.campus };
        const defenseWarning = await academicDefenseWarning(candidates.map(row => ({ ...row,
            observacion: encodeObservation(metadata, '') })), period, transaction);
        const warning = [...warnings, ...(defenseWarning ? [defenseWarning] : [])].join(' ');
        const records = [];
        for (const candidate of candidates) {
            const target = targets.find(row => row.id_detalle === candidate.id_detalle);
            const values = { id_periodo: period.id_periodo, id_ccb: candidate.id_ccb, docenteId: base.docenteId, seccion: section,
                dia_inicio: base.dia_inicio, dia_final: base.dia_final, hora_inicio: base.hora_inicio, hora_final: base.hora_final,
                observacion: encodeObservation(metadata, body.observacion === undefined ? target?.observacion : body.observacion) };
            if (target) {
                Object.assign(target.instance, values);
                await target.instance.save({ transaction });
                records.push(publicAssignment(target.instance, period));
            } else records.push(publicAssignment(await db.detalle_periodo.create(values, { transaction }), period));
        }
        return { message: updating ? 'Registros actualizados exitosamente' : 'Registros creados exitosamente',
            registros: records, ...(warning ? { warning } : {}) };
    });
}

function replaceObservation(row, text) {
    return Object.keys(scheduleMetadata(row.observacion)).length ? encodeObservation(scheduleMetadata(row.observacion), observationText(text)) : text || null;
}

module.exports = { lockResources, assignmentSnapshot, assertAssignments, transactionOptions, saveManual, replaceObservation };
