'use strict';

jest.mock('../app/config/db', () => require('./helpers/cargaDocumentalFixture').createDatabase());
jest.mock('../app/services/cargaDocumentalStorageService', () => ({
    objectName: jest.fn((assignment, type, id) => `synthetic/${assignment}/${type}/${id}.pdf`),
    signedUpload: jest.fn(), verify: jest.fn(), signedDownload: jest.fn()
}));
const db = require('../app/config/db');
const storage = require('../app/services/cargaDocumentalStorageService');
const service = require('../app/services/cargaDocumentalService');
const rules = require('../app/services/cargaDocumentalRules');
const teacher = { userId: 'D100', roleId: 2 }, admin = { userId: 'A100', roleId: 1 };
const file = { nombre: 'ejemplo.pdf', mime: 'application/pdf', tamano: 1024 };
const type = 'GESTION_CLASE';

beforeEach(() => {
    jest.clearAllMocks(); db.reset();
    jest.useFakeTimers({ now: new Date('2026-01-15T16:00:00Z') });
    storage.signedUpload.mockResolvedValue({ uploadUrl: 'https://storage.example.invalid/upload', headers: { 'Content-Type': 'application/pdf', 'x-goog-if-generation-match': '0' } });
    storage.verify.mockResolvedValue({ generacion: '100', checksum: 'synthetic-checksum' });
    storage.signedDownload.mockResolvedValue('https://storage.example.invalid/download');
});
afterEach(() => jest.useRealTimers());

async function send(tipo = type, now, options = {}) {
    const doc = (await service.get(teacher, 101)).documentos.find(row => row.tipo === tipo);
    const receipt = await service.reserve(teacher, 101, tipo, { archivo: file,
        versionBaseId: doc.versionActual?.versionId || null, solicitudId: doc.solicitudActiva?.eventoId || null, ...options }, now);
    return service.confirm(teacher, 101, tipo, { cargaId: receipt.cargaId }, now);
}
const current = result => result.documentos.find(doc => doc.tipo === type);

test('cinco tipos por asignación, sin crear entregas ni relaciones de terna', async () => {
    const result = await service.get(teacher, 101);
    expect(result.documentos.map(doc => doc.tipo)).toEqual(rules.DOCUMENT_TYPES.map(doc => doc.tipo));
    expect(result.indicadores).toEqual({ entregados: 0, aprobados: 0, correcciones: 0, tardios: 0, total: 5 });
    expect(db.rows.cargaDocumento).toHaveLength(0);
    expect(result.asignacion).toMatchObject({ asignacionId: 101, periodo: 'I-2026', docenteId: 'D100' });
});

test.each([{ userId: 'D200', roleId: 2 }, { userId: 'S100', roleId: 3 }])('rechaza acceso ajeno o de alumno: $userId', async actor => {
    await expect(service.get(actor, 101)).rejects.toMatchObject({ status: 403 });
    await expect(service.reserve(actor, 101, type, { archivo: file })).rejects.toMatchObject({ status: 403 });
    expect(db.rows.cargaReserva).toHaveLength(0);
});

test('administrador consulta, pero no carga ni confirma por el docente', async () => {
    expect((await service.get(admin, 101)).documentos.every(doc => !doc.puedeEntregar)).toBe(true);
    await expect(service.reserve(admin, 101, type, { archivo: file })).rejects.toMatchObject({ status: 403 });
    await expect(service.confirm(admin, 101, type, { cargaId: '00000000-0000-4000-8000-000000000001' })).rejects.toMatchObject({ status: 403 });
});

test('reserva y transferencia no alteran entrega; únicamente la confirmación verificada crea versión', async () => {
    const reservation = await service.reserve(teacher, 101, type, { archivo: file });
    expect(current(await service.get(teacher, 101)).estado).toBe('PENDIENTE');
    expect(db.rows.cargaVersion).toHaveLength(0);
    const result = await service.confirm(teacher, 101, type, { cargaId: reservation.cargaId });
    expect(current(result)).toMatchObject({ estado: 'ENTREGADO', versionActual: { numero: 1, autorId: 'D100' } });
    expect(storage.verify).toHaveBeenCalledTimes(1);
    expect(db.secciones.findByPk.mock.calls.every(([, options]) => options.lock === 'UPDATE' && options.transaction)).toBe(true);
});

test('confirmaciones duplicadas son idempotentes y conservan primera fecha', async () => {
    const receipt = await service.reserve(teacher, 101, type, { archivo: file });
    const first = current(await service.confirm(teacher, 101, type, { cargaId: receipt.cargaId }));
    await service.confirm(teacher, 101, type, { cargaId: receipt.cargaId }, new Date('2026-02-01T12:00:00Z'));
    expect(db.rows.cargaVersion).toHaveLength(1);
    expect(current(await service.get(teacher, 101)).primeraEntrega).toEqual(first.primeraEntrega);
    expect(db.rows.cargaEvento.filter(event => event.tipo === 'ENTREGA')).toHaveLength(1);
});

test('dos reservas concurrentes sobre la misma base no crean dos versiones vigentes', async () => {
    const reservations = await Promise.all([service.reserve(teacher, 101, type, { archivo: file }), service.reserve(teacher, 101, type, { archivo: file })]);
    const results = await Promise.allSettled(reservations.map(receipt => service.confirm(teacher, 101, type, { cargaId: receipt.cargaId })));
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(result => result.status === 'rejected').reason.status).toBe(409);
    expect(db.rows.cargaVersion).toHaveLength(1);
});

test('error al verificar o al escribir no sustituye documento aprobado ni sus fechas', async () => {
    let result = await send();
    await service.review(admin, 101, type, { accion: 'APROBAR', versionId: current(result).versionActual.versionId });
    result = await service.get(teacher, 101);
    const before = current(result);
    const receipt = await service.reserve(teacher, 101, type, { archivo: file, versionBaseId: before.versionActual.versionId });
    storage.verify.mockRejectedValueOnce(Object.assign(new Error('Archivo incompleto'), { status: 400 }));
    await expect(service.confirm(teacher, 101, type, { cargaId: receipt.cargaId })).rejects.toMatchObject({ status: 400 });
    expect(current(await service.get(teacher, 101))).toEqual(before);
    db.cargaVersion.create.mockRejectedValueOnce(new Error('synthetic SQL failure'));
    await expect(service.confirm(teacher, 101, type, { cargaId: receipt.cargaId })).rejects.toThrow('synthetic SQL failure');
    expect(current(await service.get(teacher, 101))).toEqual(before);
});

test('fallo al registrar el evento final rechaza la transacción completa y conserva aprobación e historial', async () => {
    const initial = current(await send());
    await service.review(admin, 101, type, { accion: 'APROBAR', versionId: initial.versionActual.versionId });
    const before = current(await service.get(teacher, 101));
    const receipt = await service.reserve(teacher, 101, type, { archivo: file, versionBaseId: before.versionActual.versionId });
    db.cargaEvento.create.mockRejectedValueOnce(new Error('synthetic audit failure'));
    await expect(service.confirm(teacher, 101, type, { cargaId: receipt.cargaId })).rejects.toThrow('synthetic audit failure');
    expect(current(await service.get(teacher, 101))).toEqual(before);
    expect(db.rows.cargaVersion).toHaveLength(1);
    expect(db.rows.cargaReserva.find(row => row.cargaId === receipt.cargaId).versionConfirmadaId).toBeNull();
    // Todas las escrituras se propagan a la transacción administrada real del servicio.
    expect(db.cargaVersion.create.mock.calls.every(([, options]) => options.transaction?.LOCK.UPDATE === 'UPDATE')).toBe(true);
    expect(db.cargaEvento.create.mock.calls.every(([, options]) => options.transaction?.LOCK.UPDATE === 'UPDATE')).toBe(true);
});

test('observaciones antes de primera entrega son históricas, bidireccionales y sin transición', async () => {
    await service.observe(admin, 101, type, { mensaje: 'Orientación inicial.', versionId: null });
    const result = await service.observe(teacher, 101, type, { mensaje: 'Consulta del docente.', versionId: null });
    expect(current(result).estado).toBe('PENDIENTE');
    expect(current(result).observaciones.map(event => event.autorId).sort()).toEqual(['A100', 'D100']);
    expect(current(result).observaciones.every(event => event.versionId === null)).toBe(true);
});

test('correcciones repetidas, respuesta textual, nueva versión y aprobación mantienen historial', async () => {
    let result = await send();
    for (let attempt = 0; attempt < 3; attempt++) {
        const versionId = current(result).versionActual.versionId;
        result = await service.review(admin, 101, type, { accion: 'SOLICITAR_CORRECCION', versionId, mensaje: 'Corregir referencias.' });
        const request = current(result).solicitudActiva;
        result = await service.observe(teacher, 101, type, { mensaje: 'Aclaración.', versionId, solicitudId: request.eventoId });
        expect(current(result).estado).toBe('CORRECCION_SOLICITADA');
        expect(result.indicadores.entregados).toBe(1);
        await expect(service.review(admin, 101, type, { accion: 'APROBAR', versionId })).rejects.toMatchObject({ status: 409 });
        result = await send();
        expect(current(result).estado).toBe('CORREGIDO');
        expect(current(result).versionActual.solicitudId).toBe(request.eventoId);
    }
    result = await service.review(admin, 101, type, { accion: 'APROBAR', versionId: current(result).versionActual.versionId });
    expect(current(result).estado).toBe('APROBADO');
    expect(current(result).versiones).toHaveLength(4);
    expect(current(result).observaciones.filter(event => event.tipo === 'RESPUESTA')).toHaveLength(3);
});

test('reemplazar aprobado conserva aprobación histórica, pero exige otra aprobación vigente', async () => {
    let result = await send();
    result = await service.review(admin, 101, type, { accion: 'APROBAR', versionId: current(result).versionActual.versionId });
    const first = current(result).primeraEntrega;
    expect(result.indicadores.aprobados).toBe(1);
    result = await send();
    expect(current(result)).toMatchObject({ estado: 'ENTREGADO', primeraEntrega: first, versionActual: { numero: 2, aprobaciones: [] } });
    expect(current(result).versiones[1].aprobaciones).toHaveLength(1);
    expect(result.indicadores).toMatchObject({ entregados: 1, aprobados: 0 });
});

test('dos aprobaciones simultáneas de la misma versión producen una decisión', async () => {
    const doc = current(await send());
    await Promise.all([1, 2].map(() => service.review(admin, 101, type, { accion: 'APROBAR', versionId: doc.versionActual.versionId })));
    expect(db.rows.cargaEvento.filter(event => event.tipo === 'APROBACION')).toHaveLength(1);
});

test('aprobación y sustitución concurrentes nunca aprueban la versión nueva por herencia', async () => {
    const old = current(await send()).versionActual.versionId;
    const receipt = await service.reserve(teacher, 101, type, { archivo: file, versionBaseId: old });
    await Promise.all([service.review(admin, 101, type, { accion: 'APROBAR', versionId: old }),
        service.confirm(teacher, 101, type, { cargaId: receipt.cargaId })]);
    const result = await service.get(teacher, 101);
    expect(current(result)).toMatchObject({ estado: 'ENTREGADO', versionActual: { numero: 2, aprobaciones: [] } });
    await expect(service.review(admin, 101, type, { accion: 'APROBAR', versionId: old })).rejects.toMatchObject({ status: 409 });
});

test('solicitud nueva sobre aprobado y correcciones concurrentes conservan una solicitud activa', async () => {
    let result = await send();
    result = await service.review(admin, 101, type, { accion: 'APROBAR', versionId: current(result).versionActual.versionId });
    const body = { accion: 'SOLICITAR_CORRECCION', versionId: current(result).versionActual.versionId, mensaje: 'Ajuste adicional.' };
    const outcomes = await Promise.allSettled([service.review(admin, 101, type, body), service.review(admin, 101, type, body)]);
    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(current(await service.get(teacher, 101)).estado).toBe('CORRECCION_SOLICITADA');
});

test.each([
    ['2026-01-11T06:00:00.000Z', 'PUNTUAL'], ['2026-01-25T05:59:59.999Z', 'PUNTUAL'],
    ['2026-01-25T06:00:00.000Z', 'TARDIA'], ['2026-02-01T12:00:00.000Z', 'TARDIA']
])('Jornalizaciones: confirmación %s se clasifica %s', async (time, expected) => {
    const result = await send('JORNALIZACIONES', new Date(time));
    const doc = result.documentos.find(row => row.tipo === 'JORNALIZACIONES');
    expect(doc.puntualidad).toBe(expected);
    expect(doc.limitePuntualidad).toEqual(new Date('2026-01-25T06:00:00Z'));
});

test('primera entrega antes del inicio se rechaza; sustitución tardía conserva puntualidad', async () => {
    await expect(send('JORNALIZACIONES', new Date('2026-01-11T05:59:59Z'))).rejects.toMatchObject({ status: 409 });
    const first = (await send('JORNALIZACIONES')).documentos.find(doc => doc.tipo === 'JORNALIZACIONES');
    const result = await send('JORNALIZACIONES', new Date('2026-02-01T12:00:00Z'));
    expect(result.documentos.find(doc => doc.tipo === 'JORNALIZACIONES')).toMatchObject({ puntualidad: 'PUNTUAL',
        primeraEntrega: first.primeraEntrega, actualizadoFueraPlazo: true });
});

test('una verificación que cruza el plazo fecha la entrega al confirmarse, no al entrar la petición', async () => {
    jest.setSystemTime(new Date('2026-01-25T05:59:59.999Z'));
    const tipo = 'JORNALIZACIONES';
    const receipt = await service.reserve(teacher, 101, tipo, { archivo: file });
    storage.verify.mockImplementationOnce(async () => {
        jest.advanceTimersByTime(2); return { generacion: '100', checksum: 'synthetic-checksum' };
    });
    const result = await service.confirm(teacher, 101, tipo, { cargaId: receipt.cargaId });
    const doc = result.documentos.find(row => row.tipo === tipo);
    expect(doc.puntualidad).toBe('TARDIA');
    expect(doc.primeraEntrega).toEqual(new Date('2026-01-25T06:00:00.001Z'));
});

test('el cierre del período se revalida después de verificar almacenamiento', async () => {
    jest.setSystemTime(new Date('2027-01-01T05:59:59.999Z'));
    const receipt = await service.reserve(teacher, 101, type, { archivo: file });
    storage.verify.mockImplementationOnce(async () => {
        jest.advanceTimersByTime(2); return { generacion: '100', checksum: 'synthetic-checksum' };
    });
    await expect(service.confirm(teacher, 101, type, { cargaId: receipt.cargaId })).rejects.toMatchObject({ status: 409 });
    expect(db.rows.cargaVersion).toHaveLength(0);
});

test('corrección posterior al plazo conserva entrega tardía aunque se apruebe', async () => {
    const tipo = 'JORNALIZACIONES';
    let result = await send(tipo, new Date('2026-02-01T12:00:00Z'));
    let doc = result.documentos.find(row => row.tipo === tipo);
    await service.review(admin, 101, tipo, { accion: 'SOLICITAR_CORRECCION', versionId: doc.versionActual.versionId, mensaje: 'Ajustar.' });
    result = await send(tipo, new Date('2026-02-03T12:00:00Z'));
    doc = result.documentos.find(row => row.tipo === tipo);
    expect(doc.estado).toBe('CORREGIDO');
    result = await service.review(admin, 101, tipo, { accion: 'APROBAR', versionId: doc.versionActual.versionId });
    expect(result.documentos.find(row => row.tipo === tipo).puntualidad).toBe('TARDIA');
});

test('fecha ausente impide Jornalizaciones, pero no inventa plazos para otros tipos', async () => {
    db.rows.periodos[0].fecha_inicio = null;
    await expect(send('JORNALIZACIONES')).rejects.toMatchObject({ status: 409 });
    for (const item of rules.DOCUMENT_TYPES.filter(item => item.tipo !== 'JORNALIZACIONES')) {
        const doc = (await send(item.tipo)).documentos.find(doc => doc.tipo === item.tipo);
        expect(doc.puntualidad).toBe('NO_APLICA');
    }
});

test('no reabre períodos finalizados ni docentes inactivos', async () => {
    await expect(send(type, new Date('2027-01-01T06:00:00Z'))).rejects.toMatchObject({ status: 409 });
    db.rows.docente[0].estadoDocente = false;
    await expect(send()).rejects.toMatchObject({ status: 409 });
});

test('versiones vigentes e históricas se descargan bajo autorización y pertenencia', async () => {
    const old = current(await send()).versionActual.versionId;
    await send();
    expect(await service.download(teacher, 101, type, old, true)).toMatchObject({ versionId: old });
    await expect(service.download({ userId: 'D200', roleId: 2 }, 101, type, old, true)).rejects.toMatchObject({ status: 403 });
    await expect(service.download(admin, 101, 'INFORME_PASTORAL', old, true)).rejects.toMatchObject({ status: 404 });
    expect(storage.signedDownload).toHaveBeenCalledTimes(1);
});

test('una reasignación posterior no mezcla datos de docente o período', async () => {
    await send();
    db.rows.secciones[0].docenteId = 'D200';
    await expect(service.get({ userId: 'D200', roleId: 2 }, 101)).rejects.toMatchObject({ status: 409 });
    await expect(service.get(teacher, 101)).rejects.toMatchObject({ status: 403 });
});

test.each(['', '   ', null, {}, 'x'.repeat(65536)])('rechaza observaciones o correcciones sin contenido válido', async value => {
    await expect(service.observe(teacher, 101, type, { mensaje: value })).rejects.toMatchObject({ status: 400 });
    expect(db.rows.cargaEvento).toHaveLength(0);
});

test('docente no revisa, no corrige documentos vacíos ni transmite autor o estado arbitrarios', async () => {
    const versionId = '00000000-0000-4000-8000-000000000001';
    await expect(service.review(teacher, 101, type, { accion: 'APROBAR', versionId })).rejects.toMatchObject({ status: 403 });
    await expect(service.review(admin, 101, type, { accion: 'SOLICITAR_CORRECCION', versionId, mensaje: 'Ajustar.' })).rejects.toMatchObject({ status: 409 });
    const result = await service.observe(teacher, 101, type, { mensaje: 'Comentario.', autorId: 'A100', tipo: 'APROBACION' });
    expect(current(result).observaciones[0]).toMatchObject({ autorId: 'D100', tipo: 'OBSERVACION' });
});

test('contexto de versión o solicitud ajenos se rechaza sin efectos', async () => {
    await send();
    await expect(service.reserve(teacher, 101, type, { archivo: file })).rejects.toMatchObject({ status: 409 });
    await expect(service.observe(teacher, 101, type, { mensaje: 'Contexto viejo.', versionId: null })).rejects.toMatchObject({ status: 409 });
    await expect(service.observe(teacher, 101, type, { mensaje: 'Solicitud ajena.', versionId: db.rows.cargaVersion[0].versionId,
        solicitudId: '00000000-0000-4000-8000-000000000002' })).rejects.toMatchObject({ status: 400 });
});

test('sustituir nuevamente una versión corregida preserva el vínculo con su solicitud original', async () => {
    let result = await send();
    result = await service.review(admin, 101, type, { accion: 'SOLICITAR_CORRECCION',
        versionId: current(result).versionActual.versionId, mensaje: 'Ajustar.' });
    const requestId = current(result).solicitudActiva.eventoId;
    await send(); result = await send();
    expect(current(result)).toMatchObject({ estado: 'CORREGIDO', versionActual: { numero: 3, solicitudId: requestId } });
});

test.each([{ ...file, nombre: '../ejemplo.pdf' }, { ...file, mime: 'application/octet-stream' }, { ...file, tamano: 52428801 },
    { ...file, tamano: 0 }, { ...file, nombre: 'ejemplo.exe' }])('metadatos inválidos se rechazan antes de firmar', async archivo => {
    await expect(service.reserve(teacher, 101, type, { archivo })).rejects.toMatchObject({ status: 400 });
    expect(storage.signedUpload).not.toHaveBeenCalled();
});
