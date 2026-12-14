'use strict';

const crypto = require('node:crypto');
const { validDate, scheduleMetadata, validSchedule, exceptionalOverlap } = require('./classScheduleService');

const canonical = value => JSON.stringify(value, function (key, entry) {
    return entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.fromEntries(Object.keys(entry).sort().map(name => [name, entry[name]])) : entry;
});
const hash = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const fail = message => { throw Object.assign(new Error(message), { recoverySafe: true }); };
const identity = row => canonical(['id_periodo', 'docenteId', 'id_ccb', 'seccion', 'hora_inicio', 'hora_final'].map(key => row[key]));
const attributes = row => Object.fromEntries(Object.entries(row).filter(([key]) => !['id_detalle', 'dia_inicio', 'dia_final', 'createdAt', 'updatedAt'].includes(key)));

function validatePeriod(period) {
    if (typeof period !== 'string' || !/^[A-Za-z0-9-]{1,10}$/.test(period)) fail('Se requiere un período explícito válido.');
}

function metadataError(row) {
    if (typeof row.observacion !== 'string' || !/^\[ACADEMICA:v1:[A-Za-z0-9_-]+\]\n/.test(row.observacion)) return 'Metadatos ACADEMICA:v1 ausentes o inválidos.';
    const meta = scheduleMetadata(row.observacion);
    if (![meta.fecha_inicio, meta.fecha_final].every(validDate) || meta.fecha_inicio > meta.fecha_final ||
        !Array.isArray(meta.dias_semana) || !meta.dias_semana.length ||
        meta.dias_semana.some(day => !Number.isInteger(day) || day < 1 || day > 6) ||
        canonical([...new Set(meta.dias_semana)].sort((a, b) => a - b)) !== canonical(meta.dias_semana) ||
        typeof meta.horario_especial !== 'boolean' || typeof meta.tipo_asignacion !== 'string' ||
        typeof meta.campus !== 'string' || !Number.isInteger(meta.creditos) || meta.creditos < 0) return 'Metadatos incompletos o incompatibles.';
    return null;
}

function buildPlan(snapshot, period) {
    validatePeriod(period);
    const grouped = new Map();
    const blockers = [...snapshot.blockers];
    if (!snapshot.schema) blockers.push('Esquema de destino no identificado.');
    if (!snapshot.period || snapshot.period.id_periodo !== period) blockers.push('Período inexistente.');
    if (snapshot.rows.some(row => row.id_periodo !== period)) blockers.push('El snapshot contiene otro período.');
    if (new Set(snapshot.rows.map(row => row.id_detalle)).size !== snapshot.rows.length ||
        snapshot.rows.some(row => !Number.isSafeInteger(row.id_detalle) || row.id_detalle < 1)) blockers.push('Identificadores físicos inválidos.');
    for (const row of snapshot.rows) {
        const key = identity(row);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
    }
    const groups = [...grouped.values()].map(entries => {
        const rows = entries.slice().sort((a, b) => a.id_detalle - b.id_detalle);
        const first = rows[0];
        const reasons = [];
        if (!Number.isSafeInteger(first.id_ccb) || first.id_ccb < 1 ||
            typeof first.docenteId !== 'string' || !first.docenteId.trim() || first.docenteId.length > 13 ||
            typeof first.seccion !== 'string' || !/^[A-Za-z0-9-]{1,10}$/.test(first.seccion)) reasons.push('Identidad académica física inválida.');
        const metaError = metadataError(first);
        if (metaError) reasons.push(metaError);
        if (rows.some(row => canonical(attributes(row)) !== canonical(attributes(first)))) reasons.push('Atributos o texto/metadatos diferentes.');
        if (rows.some(row => !validSchedule(row))) reasons.push('Horario físico inválido.');
        const block = snapshot.blocks.find(row => Number(row.id_ccb) === Number(first.id_ccb));
        const course = block && snapshot.courses.find(row => row.id_clase === block.id_clase);
        if (!block || !block.facultadId || block.id_bloque == null || !course ||
            !snapshot.teachers.some(row => String(row.docenteId) === String(first.docenteId))) reasons.push('Identidad curricular o docente no resuelta.');
        const meta = scheduleMetadata(first.observacion);
        // Reuse RA-25's strict qualification for this assignment, not a conflict decision.
        const specialWithoutCatalogCredits = course && (course.creditos === null || course.creditos === undefined) &&
            exceptionalOverlap(meta, meta);
        if (course && meta.creditos !== course.creditos && !specialWithoutCatalogCredits) reasons.push('Créditos incompatibles con el catálogo.');
        const days = rows.flatMap(row => Array.from({ length: Math.max(0, Math.min(6, row.dia_final) - row.dia_inicio + 1) }, (_, i) => row.dia_inicio + i)).sort((a, b) => a - b);
        if (new Set(days).size !== days.length) reasons.push('Días repetidos.');
        if (days.some((day, i) => i && day !== days[i - 1] + 1)) reasons.push('Días discontinuos.');
        if (canonical(days) !== canonical(meta.dias_semana)) reasons.push('Los días físicos no coinciden exactamente con los metadatos.');
        if (rows.length > 1 && rows.some(row => row.dia_inicio !== row.dia_final)) reasons.push('El grupo no contiene exclusivamente fragmentos diarios.');
        const ids = rows.map(row => row.id_detalle);
        const dependencies = snapshot.references.filter(ref => ids.includes(Number(ref.id)) && Number(ref.count) > 0);
        if (dependencies.length) reasons.push('Existen dependencias físicas o lógicas.');
        const status = reasons.length ? 'BLOCKED' : rows.length > 1 ? 'ELIGIBLE' : 'UNCHANGED';
        return { retainedId: first.id_detalle, ids, retireIds: status === 'ELIGIBLE' ? ids.slice(1) : [],
            previousRanges: rows.map(row => ({ id: row.id_detalle, from: row.dia_inicio, to: row.dia_final })),
            proposedRange: { from: days[0], to: days[days.length - 1] }, id_ccb: first.id_ccb,
            status, reasons, dependencies };
    }).sort((a, b) => a.retainedId - b.retainedId);
    const eligible = groups.filter(group => group.status === 'ELIGIBLE');
    const retired = eligible.reduce((sum, group) => sum + group.retireIds.length, 0);
    const plan = { schemaVersion: '1.0.0', schema: snapshot.schema, period, snapshotHash: hash(snapshot), blockers,
        initialCount: snapshot.rows.length, groupCount: groups.length, eligibleCount: eligible.length,
        blockedCount: groups.filter(group => group.status === 'BLOCKED').length,
        expectedCount: snapshot.rows.length - retired, retireCount: retired, groups,
        idMap: Object.fromEntries(eligible.flatMap(group => group.ids.map(id => [id, group.retainedId]))),
        status: blockers.length || groups.some(group => group.status === 'BLOCKED') ? 'BLOCKED' : eligible.length ? 'READY' : 'NO_CHANGES' };
    return { ...plan, planHash: hash(plan) };
}

async function recover(adapter, { period, apply = false, approvedPlan, approvedHash, ownerApproved = false, backupConfirmed = false, writersStopped = false }) {
    validatePeriod(period);
    if (!apply) return buildPlan(await adapter.read(period), period);
    if (!ownerApproved || !backupConfirmed || !writersStopped || !approvedPlan || approvedHash !== approvedPlan.planHash) fail('Aplicación requiere autorización, respaldo, escritores detenidos y plan aprobado con su huella.');
    const { planHash, ...content } = approvedPlan;
    if (hash(content) !== planHash || approvedPlan.period !== period) fail('El plan aprobado está alterado o corresponde a otro período.');
    const check = snapshot => {
        const current = buildPlan(snapshot, period);
        if (current.planHash !== planHash) fail('Plan obsoleto: debe generar y aprobar otro plan.');
        if (current.status === 'BLOCKED') fail('El plan contiene incompatibilidades.');
        return current;
    };
    check(await adapter.read(period));
    return adapter.transaction(async transaction => {
        const before = await adapter.read(period, transaction, true);
        const current = check(before);
        const expected = before.rows.filter(row => !current.groups.some(group => group.retireIds.includes(row.id_detalle)))
            .map(row => {
                const group = current.groups.find(group => group.retainedId === row.id_detalle && group.status === 'ELIGIBLE');
                return group ? { ...row, dia_inicio: group.proposedRange.from, dia_final: group.proposedRange.to } : row;
            });
        for (const group of current.groups.filter(group => group.status === 'ELIGIBLE')) {
            await adapter.updateRange(period, group, transaction);
            await adapter.retire(period, group.retireIds, transaction);
        }
        const after = await adapter.read(period, transaction, true);
        const sort = rows => rows.slice().sort((a, b) => a.id_detalle - b.id_detalle);
        if (canonical(sort(after.rows)) !== canonical(sort(expected)) ||
            canonical({ ...after, rows: [] }) !== canonical({ ...before, rows: [] })) fail('La verificación antes del commit no coincide; se cancela la transacción.');
        return { status: current.status === 'NO_CHANGES' ? 'NO_CHANGES' : 'APPLIED', period, planHash,
            initialCount: before.rows.length, finalCount: after.rows.length, retired: current.retireCount };
    });
}

module.exports = { buildPlan, recover, validatePeriod, canonical, hash };
