'use strict';

jest.mock('../app/config/db', () => require('./helpers/cargaDocumentalFixture').createDatabase());
jest.mock('../app/services/cargaDocumentalStorageService', () => ({
    objectName: jest.fn((id, tipo, cargaId) => `synthetic/${id}/${tipo}/${cargaId}.pdf`),
    storeGenerated: jest.fn(), verifyGenerated: jest.fn(), signedDownload: jest.fn()
}));
const crypto = require('crypto');
const db = require('../app/config/db');
const forms = require('../app/services/cargaDocumentalFormsService');
const documents = require('../app/services/cargaDocumentalService');
const storage = require('../app/services/cargaDocumentalStorageService');
const rules = require('../app/services/informeGestionDocenteRules');
const pdf = require('../app/services/informeGestionDocentePdfService');
const catalog = require('../app/services/cargaCatalogoService');
const teacher = { userId: 'D100', roleId: 2 }, admin = { userId: 'A100', roleId: 1 };
const values = { totalAlumnos: 12, aprobados: 9, reprobados: 2, abandonos: 1, indicePromedioAsistencia: 80.25, cumplimientoItinerarioPastoral: 100 };
const body = (changes = {}) => ({ informeId: crypto.randomUUID(), valores: { ...values }, versionBaseId: null, solicitudId: null, ...changes });
const current = result => result.documentos.find(doc => doc.tipo === rules.TYPE);
const prepare = args => forms.prepare(teacher, 101, rules.TYPE, args);
const deliver = (args, clock) => forms.deliver(teacher, 101, rules.TYPE, args, clock);

beforeEach(() => {
    jest.clearAllMocks(); db.reset();
    db.rows.cargaCatalogoPeriodo[0].revision = 2;
    db.rows.cargaCatalogoRevision[1].incorporacionEn = new Date('2026-01-10T06:00:00Z');
    jest.useFakeTimers({ now: new Date('2026-01-15T16:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
    storage.storeGenerated.mockResolvedValue({ generacion: '100', checksum: 'synthetic' });
    storage.verifyGenerated.mockResolvedValue({ generacion: '100', checksum: 'synthetic' });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test.each([null, undefined, '', ' ', '0', NaN, Infinity, -1, 0.5, 4294967296])('rechaza cantidad ausente o inválida sin normalizar a cero: %s', value => {
    expect(() => rules.validate({ ...values, totalAlumnos: value })).toThrow();
});
test.each([-1, 100.01, null, '', '50', NaN, Infinity])('rechaza porcentaje no permitido: %s', value => {
    expect(() => rules.validate({ ...values, indicePromedioAsistencia: value })).toThrow();
});
test('exige igualdad y acepta ceros presentes y extremos porcentuales', () => {
    expect(() => rules.validate({ ...values, totalAlumnos: 13 })).toThrow(/total/);
    expect(rules.validate({ totalAlumnos: 0, aprobados: 0, reprobados: 0, abandonos: 0,
        indicePromedioAsistencia: 0, cumplimientoItinerarioPastoral: 100 }).totalAlumnos).toBe(0);
});

test('catálogo persistido conserva cinco históricos y seis aplicables aunque cierre el período', async () => {
    expect((await documents.get(teacher, 101)).documentos).toHaveLength(6);
    db.rows.periodos[0].fecha_final = '2025-12-31';
    expect((await documents.get(teacher, 101)).catalogo.revision).toBe(2);
    db.rows.cargaCatalogoPeriodo[0].revision = 1;
    expect((await documents.get(teacher, 101)).documentos).toHaveLength(5);
    await expect(prepare(body())).rejects.toMatchObject({ status: 400 });
});
test('catálogo ausente o desconocido no tiene fallback silencioso', async () => {
    db.rows.cargaCatalogoPeriodo.length = 0;
    await expect(documents.get(teacher, 101)).rejects.toMatchObject({ status: 409 });
});
test('clasificación usa T explícito; la última jornada histórica cierra en Honduras', () => {
    const period = { fecha_inicio: '2026-01-01', fecha_final: '2026-01-15' };
    expect(catalog.classify(period, '2026-01-16T05:59:59Z')).toBe(2);
    expect(catalog.classify(period, '2026-01-16T06:00:00Z')).toBe(1);
    expect(() => catalog.cutoff('2026-02-30T06:00:00Z')).toThrow();
    expect(() => catalog.cutoff(undefined)).toThrow();
});
test('preparación durable, contexto de servidor y reintento idempotente sin entrega', async () => {
    const args = { ...body(), docenteNombre: 'Nombre manipulado', estado: 'APROBADO' };
    const first = await prepare(args), again = await prepare(args);
    expect(first).toEqual(again);
    expect(first.contexto.docenteNombre).toBe('Docente de prueba');
    expect((await forms.list(teacher, 101, rules.TYPE))[0].valores).toEqual(values);
    expect(db.rows.informeGestionDocente).toHaveLength(1);
    expect(db.rows.cargaVersion).toHaveLength(0);
    expect(db.rows.cargaDocumento[0].estado).toBe('PENDIENTE');
    expect(storage.storeGenerated).not.toHaveBeenCalled();
    await expect(prepare({ ...args, valores: { ...values, aprobados: 8, abandonos: 2 } })).rejects.toMatchObject({ status: 409 });
});
test.each([admin, { userId: 'D200', roleId: 2 }, { userId: 'S100', roleId: 3 }])('preparación rechaza otro perfil/titular: $userId', async user => {
    await expect(forms.prepare(user, 101, rules.TYPE, body())).rejects.toMatchObject({ status: 403 });
    expect(db.rows.informeGestionDocente).toHaveLength(0);
});
test('rechaza contexto académico incompleto sin inventar valores', async () => {
    db.rows.facultad.length = 0;
    await expect(prepare(body())).rejects.toMatchObject({ status: 409 });
    expect(db.rows.informeGestionDocente).toHaveLength(0);
});
test('PDFKit produce los mismos bytes con metadatos y datos persistidos', async () => {
    jest.setSystemTime(new Date('2026-01-15T16:00:00.987Z'));
    const args = body(); await prepare(args);
    expect(db.rows.informeGestionDocente[0].creadaEn.getUTCMilliseconds()).toBe(0);
    const report = { ...db.rows.informeGestionDocente[0], fechaPdf: '2026-01-15' };
    const one = await pdf.render(report, { periodo: 'I-2026', numero: 1 });
    jest.setSystemTime(new Date('2026-01-16T18:00:00Z'));
    const two = await pdf.render(report, { periodo: 'I-2026', numero: 1 });
    expect(one.equals(two)).toBe(true);
    expect(one.subarray(0, 5).toString()).toBe('%PDF-');
});
test('entrega solo después de almacenar/verificar y confirmar en SQL; idempotente ante respuesta perdida', async () => {
    const args = body(); await prepare(args);
    const result = await deliver(args);
    expect(current(result)).toMatchObject({ estado: 'ENTREGADO', versionActual: { numero: 1 } });
    const form = db.rows.informeGestionDocente[0], version = db.rows.cargaVersion[0];
    expect(result.entregaFormulario).toEqual({ informeSolicitadoId: args.informeId, cargaId: form.cargaId, versionId: version.versionId });
    expect(version.cargaId).toBe(form.cargaId);
    expect(db.rows.cargaReserva[0].versionConfirmadaId).toBe(version.versionId);
    await prepare(args); await deliver(args);
    expect(db.rows.cargaVersion).toHaveLength(1);
    expect(db.rows.cargaEvento.filter(row => row.tipo === 'ENTREGA')).toHaveLength(1);
    expect(storage.storeGenerated).toHaveBeenCalledTimes(1);
    expect(await forms.list(teacher, 101, rules.TYPE)).toEqual([]);
});
test('errores PDF, GCP y SQL conservan datos sin falsa confirmación; puede reanudarse', async () => {
    const args = body(); await prepare(args);
    jest.spyOn(pdf, 'render').mockRejectedValueOnce(new Error('synthetic PDF'));
    await expect(deliver(args)).rejects.toThrow('synthetic PDF');
    expect(db.rows.cargaReserva).toHaveLength(0);
    storage.storeGenerated.mockRejectedValueOnce(new Error('synthetic GCP'));
    await expect(deliver(args)).rejects.toThrow('synthetic GCP');
    expect(db.rows.cargaVersion).toHaveLength(0);
    const reserved = db.rows.cargaReserva[0].cargaId;
    db.cargaEvento.create.mockRejectedValueOnce(new Error('synthetic SQL'));
    await expect(deliver(args)).rejects.toThrow('synthetic SQL');
    expect(db.rows.cargaVersion).toHaveLength(0);
    expect(db.rows.informeGestionDocente[0].valores).toBeUndefined();
    expect(db.rows.informeGestionDocente[0].totalAlumnos).toBe(12);
    await deliver(args);
    expect(db.rows.cargaVersion[0].cargaId).toBe(reserved);
});
test('concurrencia del mismo intento es idempotente y de distintas bases no duplica vigente', async () => {
    const args = body(); await prepare(args);
    await Promise.all([deliver(args), deliver(args)]);
    expect(db.rows.cargaVersion).toHaveLength(1);
    const versionBaseId = db.rows.cargaVersion[0].versionId;
    const a = body({ versionBaseId }), b = body({ versionBaseId }); await prepare(a); await prepare(b);
    const results = await Promise.allSettled([deliver(a), deliver(b)]);
    expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(row => row.status === 'rejected').reason.status).toBe(409);
    expect(db.rows.cargaVersion).toHaveLength(2);
});
test('cruzar medianoche conserva los datos y renueva reserva/PDF automáticamente', async () => {
    const args = body(); await prepare(args);
    let now = new Date('2026-01-16T05:59:59Z');
    storage.storeGenerated.mockImplementationOnce(async () => { now = new Date('2026-01-16T06:00:01Z'); });
    const result = await deliver(args, () => now);
    expect(current(result).versionActual.numero).toBe(1);
    expect(db.rows.informeGestionDocente).toHaveLength(2);
    expect(db.rows.informeGestionDocente.map(row => row.fechaPdf)).toEqual(['2026-01-15', '2026-01-16']);
    expect(db.rows.informeGestionDocente.every(row => row.totalAlumnos === 12)).toBe(true);
    expect(db.rows.cargaReserva).toHaveLength(2);
    expect(db.rows.cargaReserva[0].versionConfirmadaId).toBeNull();
    expect(db.rows.cargaVersion).toHaveLength(1);
    await deliver(args, () => now);
    expect(db.rows.cargaVersion).toHaveLength(1);
    expect(await forms.list(teacher, 101, rules.TYPE)).toEqual([]);
});
test('una reserva vencida se renueva conservando intento anterior y datos', async () => {
    const args = body(); await prepare(args);
    storage.storeGenerated.mockRejectedValueOnce(new Error('synthetic lost response'));
    await expect(deliver(args)).rejects.toThrow();
    jest.setSystemTime(new Date('2026-01-15T17:00:00Z'));
    await deliver(args);
    expect(db.rows.cargaReserva).toHaveLength(2);
    expect(db.rows.cargaVersion).toHaveLength(1);
});

test('una reserva B01 revisión 1 se reproduce después de incorporar el renderer tabular revisión 2', async () => {
    const original = body(); await prepare(original); db.rows.informeGestionDocente[0].revisionFormato = 1;
    storage.storeGenerated.mockRejectedValueOnce(new Error('synthetic lost response'));
    await expect(deliver(original)).rejects.toThrow('synthetic lost response');
    const hash = db.rows.informeGestionDocente[0].pdfSha256;
    const result = await deliver(original);
    expect(current(result).versionActual.numero).toBe(1);
    expect(db.rows.informeGestionDocente[0].pdfSha256).toBe(hash);
    expect(db.rows.informeGestionDocente[0].revisionFormato).toBe(1);
    const fresh = body({ versionBaseId: current(result).versionActual.versionId }); await prepare(fresh);
    expect(db.rows.informeGestionDocente[1].revisionFormato).toBe(2);
});
test('corrección crea otra fila sin sobrescribir contexto, datos o aprobación histórica', async () => {
    const first = body(); await prepare(first); const initial = current(await deliver(first));
    await documents.review(admin, 101, rules.TYPE, { accion: 'APROBAR', versionId: initial.versionActual.versionId });
    const before = structuredClone(db.rows.informeGestionDocente[0]);
    db.rows.docente[0].nombre = 'Nombre actualizado';
    const corrected = body({ versionBaseId: initial.versionActual.versionId, valores: { ...values, indicePromedioAsistencia: 90 } });
    await prepare(corrected); const result = current(await deliver(corrected));
    expect(db.rows.informeGestionDocente[0]).toEqual(before);
    expect(result.versionActual.numero).toBe(2); expect(result.estado).toBe('ENTREGADO');
    expect(result.versiones[1].aprobaciones).toHaveLength(1);
    expect((await forms.read(admin, 101, rules.TYPE, initial.versionActual.versionId)).contexto.docenteNombre).toBe('Docente de prueba');
    expect((await forms.read(teacher, 101, rules.TYPE, result.versionActual.versionId)).valores.indicePromedioAsistencia).toBe(90);
    await expect(forms.list(admin, 101, rules.TYPE)).rejects.toMatchObject({ status: 403 });
});

test('alta de período registra su catálogo en la misma transacción; editar fechas lo conserva', async () => {
    const periods = require('../app/services/periodoService');
    const added = await periods.insert({ id_periodo: 'II', fecha_inicio: '2026-05-01', fecha_final: '2026-08-31' });
    expect(added.id_periodo).toBe('II-2026');
    expect(db.rows.cargaCatalogoPeriodo.find(row => row.id_periodo === added.id_periodo).revision).toBe(2);
    const periodTx = db.periodos.create.mock.calls[0][1].transaction;
    expect(db.cargaCatalogoPeriodo.create.mock.calls[0][1].transaction).toBe(periodTx);
    await periods.updateFechas(added.id_periodo, { fecha_inicio: '2025-01-01', fecha_final: '2025-12-31' });
    expect(db.rows.cargaCatalogoPeriodo.find(row => row.id_periodo === added.id_periodo).revision).toBe(2);
});

test('el alta de período no queda aplicada si falla su decisión de catálogo', async () => {
    const periods = require('../app/services/periodoService');
    db.cargaCatalogoPeriodo.create.mockRejectedValueOnce(new Error('synthetic catalog failure'));
    await expect(periods.insert({ id_periodo: 'II', fecha_inicio: '2026-05-01', fecha_final: '2026-08-31' })).rejects.toThrow('synthetic catalog failure');
    expect(db.rows.periodos.some(row => row.id_periodo === 'II-2026')).toBe(false);
});
