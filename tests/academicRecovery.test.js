'use strict';

const { buildPlan, recover, hash } = require('../app/services/academicRecoveryService');
const { encodeObservation } = require('../app/services/classScheduleService');
const { parseArgs, run } = require('../app/scripts/recoverAcademicAssignmentFragments');
const period = 'SYNTH';
const meta = { fecha_inicio: '2026-09-16', fecha_final: '2026-12-19', dias_semana: [1, 2, 3, 4],
    horario_especial: false, tipo_asignacion: 'ASIGNADO', campus: 'SAP', creditos: 3 };
function snapshot(sizes = [4, 1, 4, 4]) {
    let id = 340;
    const blocks = sizes.map((size, index) => ({ id_ccb: index + 1, id_clase: `C${index}`, facultadId: 'INF', id_bloque: 1 }));
    const courses = blocks.map(block => ({ id_clase: block.id_clase, creditos: 3 }));
    return { schema: 'synthetic_only', period: { id_periodo: period }, blockers: [], references: [], blocks, courses,
        teachers: [{ docenteId: 'SYNTH-T' }], structure: { synthetic: true },
        rows: sizes.flatMap((size, index) => {
            const days = size === 1 ? [5] : Array.from({ length: size }, (_, i) => i + 1);
            return days.map(day => ({ id_detalle: id++, id_periodo: period, docenteId: 'SYNTH-T', id_ccb: index + 1,
                seccion: 'S1', hora_inicio: '13:00:00', hora_final: '13:50:00', dia_inicio: day, dia_final: day,
                createdAt: '2026-09-01 10:00:00', updatedAt: '2026-09-02 10:00:00',
                observacion: encodeObservation({ ...meta, dias_semana: days, horario_especial: size === 1 }, '[SAP 2026-09-16 2026-12-19] Texto intacto áéí') }));
        }) };
}
function adapter(initial = snapshot()) {
    let state = structuredClone(initial);
    const tx = { syntheticTransaction: true };
    return {
        read: jest.fn(async () => structuredClone(state)),
        transaction: jest.fn(async callback => {
            const before = structuredClone(state);
            try { return await callback(tx); } catch (error) { state = before; throw error; }
        }),
        updateRange: jest.fn(async (value, group, transaction) => {
            expect(value).toBe(period); expect(transaction).toBe(tx);
            Object.assign(state.rows.find(row => row.id_detalle === group.retainedId), { dia_inicio: group.proposedRange.from, dia_final: group.proposedRange.to });
        }),
        retire: jest.fn(async (value, ids, transaction) => {
            expect(value).toBe(period); expect(transaction).toBe(tx);
            state.rows = state.rows.filter(row => !ids.includes(row.id_detalle));
        }),
        mutate: callback => callback(state), state: () => structuredClone(state)
    };
}
const approval = plan => ({ period, apply: true, approvedPlan: plan, approvedHash: plan.planHash,
    ownerApproved: true, backupConfirmed: true, writersStopped: true });

test('simulación predeterminada 13→4, mapa determinista, sin mutación ni pérdida del texto', async () => {
    const store = adapter(); const before = store.state();
    const plan = await recover(store, { period });
    expect(plan).toMatchObject({ initialCount: 13, groupCount: 4, expectedCount: 4, retireCount: 9, status: 'READY' });
    expect(plan.groups.map(group => group.retainedId)).toEqual([340, 344, 345, 349]);
    expect(plan.idMap['343']).toBe(340); expect(plan.idMap['348']).toBe(345);
    expect(store.transaction).not.toHaveBeenCalled(); expect(store.updateRange).not.toHaveBeenCalled();
    expect(store.state()).toEqual(before); expect(buildPlan(before, period)).toEqual(plan);
    const { planHash, ...content } = plan; expect(hash(content)).toBe(planHash);
});

test('equivalente sintético 239→62, veinte docentes y treinta y seis CCB, no replica contenido institucional', async () => {
    // 59×4 + 3×1 = 239; preserve different sections even with the same CCB.
    const input = snapshot([...Array(59).fill(4), ...Array(3).fill(1)]);
    input.rows.forEach(row => { row.seccion = `S${row.id_ccb}`; row.docenteId = `T${row.id_ccb % 20}`; row.id_ccb = row.id_ccb % 36 + 1; });
    input.blocks = Array.from({ length: 36 }, (_, i) => ({ id_ccb: i + 1, id_clase: `C${i}`, facultadId: 'INF', id_bloque: 1 }));
    input.courses = input.blocks.map(block => ({ id_clase: block.id_clase, creditos: 3 }));
    input.teachers = Array.from({ length: 20 }, (_, i) => ({ docenteId: `T${i}` }));
    const plan = buildPlan(input, period);
    expect(plan).toMatchObject({ initialCount: 239, groupCount: 62, expectedCount: 62, retireCount: 177, status: 'READY' });
    const store = adapter(input);
    expect(await recover(store, approval(plan))).toMatchObject({ finalCount: 62, retired: 177 });
});

test.each([
    ['texto diferente', s => { s.rows[1].observacion += ' Diferente'; }],
    ['metadatos ausentes', s => { s.rows[0].observacion = 'Texto sin metadatos'; }],
    ['JSON inválido', s => { s.rows[0].observacion = '[ACADEMICA:v1:bm90LWpzb24]\nSAP'; }],
    ['fecha inválida', s => { s.rows.forEach(row => { row.observacion = encodeObservation({ ...meta, fecha_final: '2026-02-30' }, 'SAP'); }); }],
    ['días repetidos', s => { s.rows[1].dia_inicio = s.rows[1].dia_final = 1; }],
    ['días discontinuos', s => { s.rows[1].dia_inicio = s.rows[1].dia_final = 6; }],
    ['fragmento ausente', s => { s.rows.splice(1, 1); }],
    ['rango parcial', s => { s.rows[0].dia_final = 2; }],
    ['atributo adicional diferente', s => { s.rows[1].nuevoAtributo = 'no perder'; }],
    ['catálogo incompatible', s => { s.courses[0].creditos = 4; }],
    ['docente ausente', s => { s.teachers = []; }],
    ['documento', s => { s.references.push({ table: 'carga_documento', id: 340, count: 1 }); }],
    ['comentario', s => { s.references.push({ table: 'comentario', id: 341, count: 1 }); }],
    ['referencia inesperada', s => { s.references.push({ table: 'otra_reserva', id: 342, count: 1 }); }],
    ['trigger o esquema', s => { s.blockers.push('Trigger no revisado'); }]
])('bloquea %s sin escrituras', async (_label, mutate) => {
    const input = snapshot(); mutate(input); const store = adapter(input);
    const plan = await recover(store, { period }); expect(plan.status).toBe('BLOCKED');
    await expect(recover(store, approval(plan))).rejects.toThrow('incompatibilidades');
    expect(store.transaction).not.toHaveBeenCalled(); expect(store.updateRange).not.toHaveBeenCalled();
});

test('aplicación sintética conserva IDs, atributos, notas, timestamps y segunda ejecución no altera filas', async () => {
    const store = adapter(); const before = store.state(); const plan = await recover(store, { period });
    expect(await recover(store, approval(plan))).toMatchObject({ status: 'APPLIED', finalCount: 4 });
    for (const row of store.state().rows) {
        const original = before.rows.find(item => item.id_detalle === row.id_detalle);
        expect({ ...row, dia_inicio: original.dia_inicio, dia_final: original.dia_final }).toEqual(original);
    }
    const second = await recover(store, { period }); expect(second.status).toBe('NO_CHANGES');
    store.updateRange.mockClear(); store.retire.mockClear();
    expect(await recover(store, approval(second))).toMatchObject({ status: 'NO_CHANGES', retired: 0 });
    expect(store.updateRange).not.toHaveBeenCalled(); expect(store.retire).not.toHaveBeenCalled();
});

test.each([false, true])('plan obsoleto detectado antes de escribir, cambio durante bloqueo=%s', async duringLock => {
    const store = adapter(); const plan = await recover(store, { period });
    const change = s => { s.rows[0].observacion += ' Cambio'; };
    if (duringLock) {
        const original = store.transaction.getMockImplementation();
        store.transaction.mockImplementation(async callback => { store.mutate(change); return original(callback); });
    } else store.mutate(change);
    await expect(recover(store, approval(plan))).rejects.toThrow('obsoleto');
    expect(store.updateRange).not.toHaveBeenCalled();
});

test('rollback con adapter transaccional sintético ante fallo intermedio', async () => {
    const store = adapter(); const before = store.state(); const plan = await recover(store, { period });
    store.retire.mockRejectedValueOnce(new Error('fallo sintético'));
    await expect(recover(store, approval(plan))).rejects.toThrow('fallo sintético');
    expect(store.state()).toEqual(before);
});

test('verificación previa al commit detecta escrituras adicionales y revierte en el simulador', async () => {
    const store = adapter(); const before = store.state(); const plan = await recover(store, { period });
    const original = store.retire.getMockImplementation();
    store.retire.mockImplementation(async (...args) => { await original(...args); store.mutate(s => { s.rows[0].observacion += 'alteración'; }); });
    await expect(recover(store, approval(plan))).rejects.toThrow('verificación'); expect(store.state()).toEqual(before);
});

test.each(['period', 'approvedHash', 'ownerApproved', 'backupConfirmed', 'writersStopped'])('aplicación incompleta: %s no consulta/escribe', async key => {
    const store = adapter(); const plan = await recover(store, { period }); store.read.mockClear();
    await expect(recover(store, { ...approval(plan), [key]: undefined })).rejects.toThrow();
    expect(store.read).not.toHaveBeenCalled(); expect(store.transaction).not.toHaveBeenCalled();
});

test('CLI independiente exige período y confirmaciones antes de cargar configuración, sin período por defecto', async () => {
    expect(parseArgs(['--period', period]).apply).toBe(false);
    const getDb = jest.fn(); const output = jest.fn();
    expect(await run([], getDb, output)).toBe(1);
    expect(await run(['--period', period, '--apply'], getDb, output)).toBe(1);
    expect(getDb).not.toHaveBeenCalled();
    expect(() => parseArgs(['--period', period, '--period', period])).toThrow();
});

test('documento nuevo durante los bloqueos invalida el plan y no reasigna referencias', async () => {
    const store = adapter(); const plan = await recover(store, { period });
    const original = store.transaction.getMockImplementation();
    store.transaction.mockImplementation(async callback => {
        store.mutate(state => state.references.push({ table: 'carga_documento', id: 341, count: 1 }));
        return original(callback);
    });
    await expect(recover(store, approval(plan))).rejects.toThrow('obsoleto');
    expect(store.updateRange).not.toHaveBeenCalled(); expect(store.retire).not.toHaveBeenCalled();
});

test('rechaza plan manipulado aunque el operador conserve la huella original', async () => {
    const store = adapter(); const plan = await recover(store, { period }); store.read.mockClear();
    const altered = { ...plan, expectedCount: 1 };
    await expect(recover(store, { ...approval(plan), approvedPlan: altered })).rejects.toThrow('alterado');
    expect(store.read).not.toHaveBeenCalled();
});

function specialZeroSnapshot(catalogCredits = null, changes = {}) {
    const input = snapshot([1]);
    input.courses[0].creditos = catalogCredits;
    input.rows[0].dia_inicio = input.rows[0].dia_final = 6;
    input.rows[0].observacion = encodeObservation({ ...meta, dias_semana: [6], horario_especial: true,
        tipo_asignacion: 'NO APLICA', creditos: 0, ...changes }, '[SAP 2026-09-16 2026-12-19] Nota especial íntegra');
    return input;
}

test('CA-A01/CA-A02: cero especial con catálogo NULL debe ser UNCHANGED', () => {
    const input = specialZeroSnapshot();
    const plan = buildPlan(input, period);
    expect(plan.groups[0]).toMatchObject({ status: 'UNCHANGED', reasons: [], retireIds: [] });
    expect(plan.status).toBe('NO_CHANGES');
});

test.each([
    ['NULL', null, 'UNCHANGED'], ['undefined', undefined, 'UNCHANGED'], ['cero numérico', 0, 'UNCHANGED'],
    ['cadena vacía', '', 'BLOCKED'], ['espacios', ' ', 'BLOCKED'], ['cadena cero', '0', 'BLOCKED'],
    ['cadena positiva', '3', 'BLOCKED'], ['positivo', 3, 'BLOCKED'], ['negativo', -1, 'BLOCKED'],
    ['NaN', NaN, 'BLOCKED'], ['Infinity', Infinity, 'BLOCKED'], ['booleano', false, 'BLOCKED'],
    ['objeto', {}, 'BLOCKED'], ['array', [], 'BLOCKED']
])('CA-A06/CA-A07: créditos de catálogo %s se distinguen sin coerción', (_label, creditos, status) => {
    const input = specialZeroSnapshot();
    input.courses[0].creditos = creditos;
    const before = structuredClone(input);
    expect(buildPlan(input, period).groups[0].status).toBe(status);
    expect(input).toEqual(before);
});

test.each([
    ['ordinaria incompatible', 4, { horario_especial: false, tipo_asignacion: 'ASIGNADO', creditos: 3 }],
    ['ordinaria sin catálogo', null, { horario_especial: false, tipo_asignacion: 'ASIGNADO', creditos: 0 }],
    ['especial sin tipo', null, { tipo_asignacion: undefined }],
    ['especial tipo ASIGNADO', null, { tipo_asignacion: 'ASIGNADO' }],
    ['especial con créditos positivos', null, { creditos: 3 }],
    ['NO APLICA por sí solo', null, { horario_especial: false }],
    ['indicador numérico', null, { horario_especial: 1 }],
    ['indicador textual', null, { horario_especial: 'true' }],
    ['tipo sin normalizar', null, { tipo_asignacion: 'no aplica' }],
    ['créditos textuales', null, { creditos: '0' }],
    ['créditos nulos', null, { creditos: null }],
    ['créditos ausentes', null, { creditos: undefined }],
    ['créditos vacíos', null, { creditos: '' }],
    ['créditos negativos', null, { creditos: -1 }],
    ['créditos fraccionarios', null, { creditos: 0.5 }],
    ['catálogo positivo contradictorio', 3, {}]
])('CA-A03/CA-A04/CA-A05/CA-A06/CA-A07: %s permanece bloqueada', (_label, catalogCredits, changes) => {
    const input = specialZeroSnapshot(catalogCredits, changes);
    expect(buildPlan(input, period).groups[0].status).toBe('BLOCKED');
});

test('CA-A08/CA-A10: especial no fragmentado íntegro, simulación sin escrituras y sin excepción a dependencias', async () => {
    const input = specialZeroSnapshot(); const before = structuredClone(input); const store = adapter(input);
    const plan = await recover(store, { period });
    expect(plan).toMatchObject({ status: 'NO_CHANGES', initialCount: 1, expectedCount: 1, retireCount: 0 });
    expect(store.state()).toEqual(before); expect(input).toEqual(before);
    expect(store.transaction).not.toHaveBeenCalled(); expect(store.updateRange).not.toHaveBeenCalled(); expect(store.retire).not.toHaveBeenCalled();
    input.references.push({ table: 'carga_documento', id: input.rows[0].id_detalle, count: 1 });
    expect(buildPlan(input, period).groups[0]).toMatchObject({ status: 'BLOCKED', reasons: ['Existen dependencias físicas o lógicas.'] });
});

test('CA-A08/CA-A09: consolidar otros grupos conserva el especial y la distinción NULL/cero en la huella', async () => {
    const input = snapshot([4, 1]);
    const special = input.rows[input.rows.length - 1];
    special.dia_inicio = special.dia_final = 6;
    special.observacion = specialZeroSnapshot().rows[0].observacion;
    input.courses[1].creditos = null;
    const untouched = structuredClone(special);
    const store = adapter(input); const plan = await recover(store, { period });
    expect(plan).toMatchObject({ eligibleCount: 1, blockedCount: 0, expectedCount: 2 });
    const explicitZero = structuredClone(input); explicitZero.courses[1].creditos = 0;
    expect(buildPlan(explicitZero, period).planHash).not.toBe(plan.planHash);
    expect(await recover(store, approval(plan))).toMatchObject({ status: 'APPLIED', finalCount: 2 });
    expect(store.state().rows.find(row => row.id_detalle === untouched.id_detalle)).toEqual(untouched);
    const second = await recover(store, { period });
    expect(second).toMatchObject({ status: 'NO_CHANGES', blockedCount: 0, retireCount: 0 });
});

test('CA-A11: 239 filas sintéticas producen 56 grupos elegibles, 6 sin cambios y ninguno bloqueado', async () => {
    // 47*4 + 9*5 + 6*1 = 239; no reproduce identidades ni contenido institucionales.
    const input = snapshot([...Array(47).fill(4), ...Array(9).fill(5), ...Array(6).fill(1)]);
    const last = input.rows[input.rows.length - 1];
    input.rows.forEach(row => {
        const originalCcb = row.id_ccb;
        row.seccion = `S${originalCcb}`; row.docenteId = `T${originalCcb % 20}`;
        row.id_ccb = row === last ? 36 : (originalCcb - 1) % 35 + 1;
    });
    input.blocks = Array.from({ length: 36 }, (_, i) => ({ id_ccb: i + 1, id_clase: `C${i}`, facultadId: 'INF', id_bloque: 1 }));
    input.courses = input.blocks.map(block => ({ id_clase: block.id_clase, creditos: block.id_ccb === 36 ? null : 3 }));
    input.teachers = Array.from({ length: 20 }, (_, i) => ({ docenteId: `T${i}` }));
    last.dia_inicio = last.dia_final = 6;
    last.observacion = specialZeroSnapshot().rows[0].observacion;
    const before = structuredClone(input); const store = adapter(input);
    const plan = await recover(store, { period });
    expect(plan).toMatchObject({ initialCount: 239, groupCount: 62, eligibleCount: 56, blockedCount: 0,
        retireCount: 177, expectedCount: 62, blockers: [], status: 'READY' });
    expect(plan.groups.filter(group => group.status === 'UNCHANGED')).toHaveLength(6);
    expect(plan.groups.find(group => group.retainedId === last.id_detalle)).toMatchObject({ status: 'UNCHANGED', retireIds: [] });
    expect(new Set(input.rows.map(row => row.docenteId)).size).toBe(20);
    expect(new Set(input.rows.map(row => row.id_ccb)).size).toBe(36);
    const { planHash, ...content } = plan; expect(hash(content)).toBe(planHash);
    expect(store.state()).toEqual(before); expect(store.transaction).not.toHaveBeenCalled(); expect(store.updateRange).not.toHaveBeenCalled(); expect(store.retire).not.toHaveBeenCalled();
});
