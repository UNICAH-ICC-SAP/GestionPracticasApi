'use strict';

jest.mock('../app/config/db', () => {
    const model = () => ({ findByPk: jest.fn(), findOne: jest.fn(), findAll: jest.fn(), create: jest.fn() });
    return { Sequelize: require('sequelize'), terna: model(), practica: model(), defensaSolicitud: model(),
        docente: model(), detalleTerna: model(), file: model(), periodos: model(), horario_disponibilidad: model(),
        detalle_periodo: model(), sequelizeInstance: { transaction: jest.fn() } };
});
jest.mock('../app/services/accessService', () => ({ canAccessStudent: jest.fn().mockResolvedValue(true) }));
jest.mock('../app/services/practicaMailService', () => ({ queue: jest.fn() }));
const db = require('../app/config/db');
const mail = require('../app/services/practicaMailService');
const access = require('../app/services/accessService');
const practice = require('../app/services/practicaService');
const defense = require('../app/services/defensaService');
const workflow = require('../app/services/documentWorkflowService');
const dashboard = require('../app/services/dashboardService');
const student = { userId: 'SYNTH-STUDENT', roleId: 3 }, admin = { userId: 'SYNTH-ADMIN', roleId: 1 };
const members = ['D1', 'D2', 'D3'].map((userId, index) => ({ userId, roleId: 2, rol: ['tecnico', 'estilo', 'coordina'][index] }));
const now = new Date('2099-01-03T18:00:00Z');
const body = { ternaId: 1, fecha: '2099-01-05', inicio: '08:00', fin: '08:50', modalidad: 'ORDINARIA' };
let ternas, practices, requests, files, classes;
const plain = row => Object.fromEntries(Object.entries(row).filter(([, value]) => typeof value !== 'function'));
function record(values) {
    const row = { ...values };
    row.update = jest.fn(async changes => { Object.assign(row, changes); return row; });
    row.reload = jest.fn(async () => row);
    row.get = () => plain(row);
    return row;
}
function matches(row, where = {}) {
    return Reflect.ownKeys(where).every(key => {
        const value = where[key];
        if (key === db.Sequelize.Op.or) return value.some(option => matches(row, option));
        if (Array.isArray(value)) return value.map(String).includes(String(row[key]));
        if (value && typeof value === 'object' && !(value instanceof Date)) return Reflect.ownKeys(value).every(op => {
            if (op === db.Sequelize.Op.in) return value[op].map(String).includes(String(row[key]));
            if (op === db.Sequelize.Op.gt) return row[key] > value[op];
            if (op === db.Sequelize.Op.lte) return row[key] <= value[op];
            return false;
        });
        return String(row[key]) === String(value);
    });
}
function attach(model, rows, primary) {
    model.findByPk.mockImplementation(async id => rows.find(row => String(row[primary]) === String(id)) || null);
    model.findAll.mockImplementation(async (options = {}) => {
        let result = rows.filter(row => matches(row, options.where));
        if (options.order) result = [...result].sort((a, b) => options.order[0][1] === 'DESC' ? b[primary] - a[primary] : a[primary] - b[primary]);
        return options.limit ? result.slice(0, options.limit) : result;
    });
    model.create.mockImplementation(async values => { const row = record(values); rows.push(row); return row; });
}
beforeEach(() => {
    jest.resetAllMocks(); access.canAccessStudent.mockResolvedValue(true); mail.queue.mockResolvedValue(undefined);
    ternas = [record({ ternaId: 1, alumnoId: student.userId, idEstadoTerna: 3, defensa: null })];
    practices = [record({ ternaId: 1, fecha_inicio: '2098-09-01', fecha_final: '2099-01-01', estado: 'SUPERVISADA',
        supervisorDocenteId: 'D3', supervisadaEn: new Date('2098-12-20T16:00:00Z'), historial: [] })];
    requests = []; classes = [];
    files = [1, 2, 3, 4, 5, 6, 7, 8].map(fileTypeId => record({ archivoId: fileTypeId, fileTypeId, userId: student.userId,
        status: 'UPLOADED', fileStatus: 'DELIVERED', revision: fileTypeId === 6 ? { etapa: 'defensa', historial: [] } : { historial: [] } }));
    attach(db.terna, ternas, 'ternaId'); attach(db.practica, practices, 'ternaId'); attach(db.defensaSolicitud, requests, 'solicitudId');
    attach(db.file, files, 'archivoId');
    db.file.findOne.mockImplementation(async ({ where }) => files.find(row => matches(row, where)) || null);
    db.detalleTerna.findAll.mockImplementation(async ({ where }) => members.map(person => ({ ternaId: Number(where.ternaId), docenteId: person.userId, rol: person.rol })));
    db.detalleTerna.findOne.mockImplementation(async ({ where }) => members.find(person => person.userId === where.docenteId && person.rol === where.rol) || null);
    db.docente.findAll.mockResolvedValue(members.map(person => ({ docenteId: person.userId, nombre: `Docente ${person.rol}` })));
    db.periodos.findAll.mockResolvedValue([{ id_periodo: 'SYNTH', fecha_inicio: '2099-01-01', fecha_final: '2099-04-30' }]);
    db.detalle_periodo.findAll.mockImplementation(async () => classes);
    db.horario_disponibilidad.findAll.mockResolvedValue(members.map(person => ({ docenteId: person.userId, disponible: 1, franja_inicio: '08:00', franja_fin: '12:00' })));
    // Cola transaccional sintética: reproduce el orden y rollback del servicio, no locks físicos MySQL.
    let tail = Promise.resolve();
    db.sequelizeInstance.transaction.mockImplementation(async (options, callback) => {
        const run = typeof options === 'function' ? options : callback;
        let release; const previous = tail; tail = new Promise(resolve => { release = resolve; }); await previous;
        const collections = [ternas, practices, requests, files];
        const snapshot = collections.map(rows => rows.map(row => ({ row, value: structuredClone(plain(row)) })));
        try { return await run({ LOCK: { UPDATE: 'UPDATE' } }); }
        catch (error) { snapshot.forEach((items, index) => { collections[index].splice(0, Infinity, ...items.map(item => {
            Object.keys(plain(item.row)).forEach(key => delete item.row[key]); Object.assign(item.row, item.value); return item.row;
        })); }); throw error; }
        finally { release(); }
    });
});

async function requested(proposal = body) { const result = await defense.request(student, proposal, now); return requests.find(row => row.solicitudId === result.solicitudId); }
async function scheduled() { const row = await requested(); for (const member of members) await defense.respond(member, { solicitudId: row.solicitudId, aceptar: true }, now); return row; }

test('student request reserves without projecting; exactly three individual accepts schedule atomically', async () => {
    const row = await requested(); expect(row.venceEn).toEqual(new Date('2099-01-05T14:00:00Z'));
    expect(ternas[0].defensa).toBeNull(); expect(row.confirmaciones).toEqual([]);
    for (const [index, member] of members.entries()) {
        await defense.respond(member, { solicitudId: row.solicitudId, aceptar: true }, now);
        expect(row.confirmaciones).toHaveLength(index + 1);
        expect(Boolean(ternas[0].defensa)).toBe(index === 2);
    }
    expect(row.estado).toBe('PROGRAMADA'); expect(ternas[0].defensa.solicitudId).toBe(row.solicitudId);
    expect(db.docente.findAll).toHaveBeenCalledWith(expect.objectContaining({ order: [['docenteId', 'ASC']], lock: 'UPDATE' }));
});
test.each([admin, members[2]])('only the student can initiate: $userId', async user => {
    await expect(defense.request(user, body, now)).rejects.toMatchObject({ status: 403 }); expect(requests).toHaveLength(0);
});
test('legacy direct scheduling cannot bypass the three confirmations', async () => {
    await expect(defense.schedule(members[2], body)).rejects.toMatchObject({ status: 409 });
    expect(ternas[0].defensa).toBeNull();
});
test.each([1, 7, 8, 6])('missing approval of type %i prevents request and transport side effects', async type => {
    files.find(row => row.fileTypeId === type).fileStatus = 'PENDING';
    await expect(requested()).rejects.toMatchObject({ status: 409 }); expect(requests).toHaveLength(0);
});
test('practice must be finalized and supervised; a finished date alone is insufficient', async () => {
    practices[0].supervisadaEn = null; practices[0].supervisorDocenteId = null;
    await expect(requested()).rejects.toMatchObject({ status: 409 });
});
test('48-hour reservation is capped by the proposed start', async () => {
    const row = await requested({ ...body, fecha: '2099-01-04' });
    expect(row.venceEn).toEqual(new Date('2099-01-04T14:00:00Z'));
    requests.splice(0);
    const distant = await requested({ ...body, fecha: '2099-01-08' });
    expect(distant.venceEn).toEqual(new Date(now.getTime() + 48 * 3600000));
});
test('rejection releases the reservation; accepting its alternative creates a new identity with no inherited accepts', async () => {
    const first = await requested(); await defense.respond(members[0], { solicitudId: first.solicitudId, aceptar: true }, now);
    const alternative = { fecha: body.fecha, inicio: '10:00', fin: '10:50' };
    await defense.respond(members[1], { solicitudId: first.solicitudId, aceptar: false, comentario: 'Cambiar hora.', alternativa: alternative }, now);
    expect(first).toMatchObject({ estado: 'RECHAZADA', activaTernaId: null });
    const second = await requested({ ...body, ...alternative, alternativaDe: first.solicitudId });
    expect(second.solicitudId).not.toBe(first.solicitudId); expect(second.confirmaciones).toEqual([]);
    expect(first.confirmaciones).toHaveLength(1); expect(second.historial[0].alternativaDe).toBe(first.solicitudId);
});
test('expiry is enforced in an endpoint before the next worker tick and remains committed', async () => {
    const row = await requested();
    await expect(defense.respond(members[0], { solicitudId: row.solicitudId, aceptar: true }, new Date(row.venceEn))).rejects.toMatchObject({ status: 409 });
    expect(row).toMatchObject({ estado: 'VENCIDA', activaTernaId: null });
    await requested({ ...body, fecha: '2099-01-06' }); expect(requests).toHaveLength(2);
});
test('simulated simultaneous requests leave one active reservation and no duplicate projection', async () => {
    const results = await Promise.allSettled([requested(), requested()]);
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    expect(requests).toHaveLength(1); expect(ternas[0].defensa).toBeNull();
});
test('simulated simultaneous final confirmations schedule and notify once', async () => {
    const row = await requested();
    await Promise.all(members.map(member => defense.respond(member, { solicitudId: row.solicitudId, aceptar: true }, now)));
    expect(row.confirmaciones).toHaveLength(3);
    expect(mail.queue.mock.calls.filter(call => call[1] === 'PROGRAMADA')).toHaveLength(1);
});
test('ordinary and exceptional proposals never overlap effective classes or another provisional reservation', async () => {
    const day = new Date(body.fecha).getUTCDay() || 7;
    classes.push({ docenteId: 'D1', id_periodo: 'SYNTH', dia_inicio: day, dia_final: day, hora_inicio: '08:00', hora_final: '09:00' });
    await expect(requested()).rejects.toMatchObject({ status: 409 });
    db.horario_disponibilidad.findAll.mockResolvedValue([]);
    await expect(requested({ ...body, modalidad: 'EXCEPCIONAL' })).rejects.toMatchObject({ status: 409 });
    classes.splice(0); await requested({ ...body, modalidad: 'EXCEPCIONAL' });
    ternas.push(record({ ...plain(ternas[0]), ternaId: 2 })); practices.push(record({ ...plain(practices[0]), ternaId: 2 }));
    await expect(requested({ ...body, ternaId: 2, modalidad: 'EXCEPCIONAL' })).rejects.toMatchObject({ status: 409 });
});
test('exceptional mode is unavailable while a common ordinary interval exists', async () => {
    await expect(requested({ ...body, modalidad: 'EXCEPCIONAL' })).rejects.toMatchObject({ status: 409 });
    db.horario_disponibilidad.findAll.mockResolvedValue([]);
    const row = await requested({ ...body, modalidad: 'EXCEPCIONAL' });
    for (const member of members) await defense.respond(member, { solicitudId: row.solicitudId, aceptar: true }, now);
    expect(row.estado).toBe('PROGRAMADA');
});
test('a common interval starting outside the ten-minute grid is never mistaken for missing availability', async () => {
    db.horario_disponibilidad.findAll.mockResolvedValue(members.map(person => ({ docenteId: person.userId, disponible: 1, franja_inicio: '08:05', franja_fin: '08:55' })));
    expect(await defense.slots(student, 1, body.fecha, 50, now)).toContainEqual({ inicio: '08:05', fin: '08:55' });
    await expect(requested({ ...body, inicio: '08:05', fin: '08:55', modalidad: 'EXCEPCIONAL' })).rejects.toMatchObject({ status: 409 });
});
test('reopened requirements conserve projection and reservation, expose warnings and block realization until corrected', async () => {
    const row = await scheduled(), projected = structuredClone(ternas[0].defensa);
    files[0].fileStatus = 'CHANGE_REQUESTED';
    const read = await defense.read(student, 1, now); expect(read.solicitudes[0].advertencias.length).toBeGreaterThan(0);
    const later = new Date('2099-01-05T15:00:00Z');
    await expect(defense.realize(members[2], { ternaId: 1 }, later)).rejects.toMatchObject({ status: 409 });
    expect(ternas[0].defensa).toEqual(projected); expect(row.realizacion).toBeNull();
    files[0].fileStatus = 'DELIVERED'; await defense.realize(members[2], { ternaId: 1 }, later);
    expect(row.realizacion.usuario).toBe('D3');
});
test.each([
    [[true, true, true], [true, true, true], 'DISTINCION'],
    [[true, true, true], [true, false, true], 'UNANIMIDAD'],
    [[true, false, true], [false, false, false], 'APROBADO'],
    [[false, false, true], [false, false, false], 'REPROBADO'],
])('individual evaluations %j classify and preserve the scheduled payment projection', async (votes, honors, expected) => {
    const row = await scheduled(); const later = new Date('2099-01-05T15:00:00Z');
    await expect(defense.realize(members[0], { ternaId: 1 }, later)).rejects.toMatchObject({ status: 403 });
    await expect(defense.realize(members[2], { ternaId: 1 }, now)).rejects.toMatchObject({ status: 409 });
    await defense.realize(members[2], { ternaId: 1 }, later);
    for (const [index, member] of members.entries()) await defense.evaluate(member, { solicitudId: row.solicitudId, aprobado: votes[index], distincion: honors[index] }, later);
    await expect(defense.recordResult(members[0], { solicitudId: row.solicitudId, resultado: expected }, later)).rejects.toMatchObject({ status: 403 });
    await expect(defense.recordResult(members[2], { solicitudId: row.solicitudId, resultado: 'INVALIDO' }, later)).rejects.toMatchObject({ status: 400 });
    await defense.recordResult(members[2], { solicitudId: row.solicitudId, resultado: expected }, later);
    expect(row.resultado).toMatchObject({ clasificacion: expected, autorizacionPendiente: expected === 'REPROBADO' });
    expect(row.evaluaciones).toHaveLength(3); expect(ternas[0].defensa.solicitudId).toBe(row.solicitudId);
    expect(ternas[0].idEstadoTerna).toBe(5);
    await expect(defense.request(student, { ...body, fecha: '2099-01-06' }, later)).rejects.toMatchObject({ status: 409 });
});
test('a missing individual evaluation prevents closing; a rejected vote cannot grant distinction', async () => {
    const row = await scheduled(), later = new Date('2099-01-05T15:00:00Z');
    await defense.realize(members[2], { ternaId: 1 }, later);
    await expect(defense.evaluate(members[0], { solicitudId: row.solicitudId, aprobado: false, distincion: true }, later)).rejects.toMatchObject({ status: 400 });
    await defense.evaluate(members[0], { solicitudId: row.solicitudId, aprobado: true, distincion: false }, later);
    await defense.evaluate(members[0], { solicitudId: row.solicitudId, aprobado: true, distincion: false }, later);
    expect(row.evaluaciones).toHaveLength(1);
    await expect(defense.evaluate(members[0], { solicitudId: row.solicitudId, aprobado: false, distincion: false }, later)).rejects.toMatchObject({ status: 409 });
    await expect(defense.recordResult(members[2], { solicitudId: row.solicitudId, resultado: 'APROBADO' }, later)).rejects.toMatchObject({ status: 409 });
});
test('no silent projection divergence and no unauthorized actor can realize or vote', async () => {
    const row = await scheduled(); ternas[0].defensa.inicio = '09:00';
    await expect(defense.realize(members[2], { ternaId: 1 }, new Date('2099-01-05T17:00:00Z'))).rejects.toMatchObject({ status: 409 });
    expect((await defense.read(admin, 1, now)).solicitudes[0].proyeccionConsistente).toBe(false);
    await expect(defense.evaluate(admin, { solicitudId: row.solicitudId, aprobado: true, distincion: false }, now)).rejects.toMatchObject({ status: 400 });
});
test('cancellation of a legacy future defense regularizes only the known schedule and never fabricates accepts', async () => {
    ternas[0].defensa = { fecha: body.fecha, inicio: body.inicio, fin: body.fin, docentes: members.map(person => person.userId) }; ternas[0].idEstadoTerna = 4;
    await defense.cancel(members[2], 1, now);
    expect(requests[0]).toMatchObject({ modalidad: 'HEREDADA', estado: 'CANCELADA', confirmaciones: [], activaTernaId: null });
    expect(ternas[0].defensa).toBeNull();
});
test('missing practice has no invented dates or supervision and requires explicit administrative configuration', async () => {
    practices.splice(0); const read = await practice.read(student, 1, now); expect(read.practica).toBeNull();
    await expect(practice.configure(student, 1, { fecha_inicio: '2099-01-01', fecha_final: '2099-04-01', iniciada: false }, now)).rejects.toMatchObject({ status: 403 });
    await expect(practice.configure(admin, 1, { fecha_inicio: '2099-04-01', fecha_final: '2099-05-01', iniciada: true }, now)).rejects.toMatchObject({ status: 400 });
    const result = await practice.configure(admin, 1, { fecha_inicio: '2099-04-01', fecha_final: '2099-05-01', iniciada: false }, now);
    expect(result.practica.estado).toBe('PENDIENTE_DE_INICIO'); expect(result.practica.supervisadaEn).toBeNull();
});
test('worker transitions are idempotent; ended unsupervised practice remains started and later supervision finishes it', async () => {
    practices[0].estado = 'PENDIENTE_DE_INICIO'; practices[0].supervisadaEn = null; practices[0].supervisorDocenteId = null;
    await practice.processBatch(now); await practice.processBatch(now); expect(practices[0].estado).toBe('INICIADA');
    expect(practices[0].historial.filter(entry => entry.accion === 'transicion')).toHaveLength(1);
    await expect(practice.supervise(members[0], 1, {}, now)).rejects.toMatchObject({ status: 403 });
    await practice.supervise(members[2], 1, { observacion: 'Supervisión efectuada.' }, now);
    await practice.supervise(members[2], 1, { observacion: 'No reemplazar historial.' }, now);
    expect(practices[0]).toMatchObject({ estado: 'FINALIZADA', supervisorDocenteId: 'D3', observacion: 'Supervisión efectuada.' });
    expect(practices[0].historial.filter(entry => entry.accion === 'supervision')).toHaveLength(1);
});
test('monograph upload capability uses the exact fourteen civil-day boundary and permits late delivery', async () => {
    const realClock = new Date('2099-05-01T06:00:00Z'); jest.useFakeTimers().setSystemTime(realClock);
    try {
        practices[0].fecha_final = '2099-05-16';
        await expect(workflow.uploadAccess(student, student.userId, 6, null)).rejects.toMatchObject({ status: 409 });
        practices[0].fecha_final = '2099-05-15'; await expect(workflow.uploadAccess(student, student.userId, 6, null)).resolves.toBeUndefined();
        practices[0].fecha_final = '2099-04-01'; await expect(workflow.uploadAccess(student, student.userId, 6, null)).resolves.toBeUndefined();
        practices.splice(0); await expect(workflow.uploadAccess(student, student.userId, 6, null)).rejects.toMatchObject({ status: 409 });
    } finally { jest.useRealTimers(); }
});
test('student dashboard exposes actual supervision and pending confirmations; completed result clears pending work', async () => {
    const row = await requested();
    const initial = await dashboard.getResumenAlumno(student, now);
    expect(initial.alumno.supervision).toEqual({ realizada: true, fecha: practices[0].supervisadaEn });
    expect(initial.ciclos[0].defensa).toMatchObject({ estado: 'SOLICITADA', confirmaciones: 0 });
    row.estado = 'PENDIENTE_DE_EVALUACION'; row.resultado = { clasificacion: 'APROBADO' };
    expect((await dashboard.getResumenAlumno(student, now)).ciclos[0].defensa.estado).toBe('APROBADO');
});
