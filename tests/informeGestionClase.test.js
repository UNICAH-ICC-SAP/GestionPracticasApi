'use strict';

jest.mock('../app/config/db', () => require('./helpers/cargaDocumentalFixture').createDatabase());
jest.mock('../app/services/cargaDocumentalStorageService', () => ({ objectName: jest.fn((id, tipo, key) => `synthetic/${id}/${tipo}/${key}.pdf`),
    evidenceObject: jest.fn((id, form, key) => `synthetic/${id}/${form}/${key}.pdf`), signedUpload: jest.fn(), signedDownload: jest.fn(),
    verify: jest.fn(), verifyGenerated: jest.fn(), storeGenerated: jest.fn(), readEvidence: jest.fn(), copyEvidence: jest.fn() }));
const crypto = require('crypto');
const db = require('../app/config/db'), storage = require('../app/services/cargaDocumentalStorageService');
const forms = require('../app/services/cargaDocumentalFormsService'), documents = require('../app/services/cargaDocumentalService');
const rules = require('../app/services/informeGestionClaseRules'), evidence = require('../app/services/informeGestionClaseEvidenceService');
const pdf = require('../app/services/informeGestionClasePdfService');
const teacher = { userId: 'D100', roleId: 2 }, admin = { userId: 'A100', roleId: 1 };
const values = { nombreActividad: 'Actividad sintética', investigacion: true, vinculacion: false, extension: true, puntaje: 0,
    objetivoGeneral: 'Objetivo áéíóú\nSegunda línea', presupuesto: 'Sin costo, declarado expresamente.', descripcionActividad: 'Descripción completa',
    resultadosObtenidos: 'Resultados sintéticos', observacionesInforme: null };
const bytes = Buffer.from('%PDF-1.7 synthetic evidence');
const body = (extra = {}) => ({ informeId: crypto.randomUUID(), valores: { ...values }, versionBaseId: null, solicitudId: null,
    evidencias: [{ evidenciaId: crypto.randomUUID(), nombre: 'evidencia.pdf', mime: 'application/pdf', tamano: bytes.length }], ...extra });
const prepare = input => forms.prepare(teacher, 101, rules.TYPE, input);
const deliver = (input, clock) => forms.deliver(teacher, 101, rules.TYPE, input, clock);
const current = snapshot => snapshot.documentos.find(doc => doc.tipo === rules.TYPE);
beforeEach(() => {
    jest.clearAllMocks(); db.reset(); jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }); jest.setSystemTime(new Date('2026-01-15T16:00:00Z'));
    db.rows.cargaCatalogoPeriodo[0].revision = 2;
    storage.readEvidence.mockImplementation(async item => ({ bytes, generacion: item.generacion || '10', checksum: item.checksum || 'synthetic-checksum', sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
    storage.copyEvidence.mockImplementation(async () => ({ bytes, generacion: '20', checksum: 'synthetic-copy', sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
    storage.storeGenerated.mockResolvedValue({ generacion: '30', checksum: 'synthetic-pdf' }); storage.verifyGenerated.mockResolvedValue({ generacion: '30', checksum: 'synthetic-pdf' });
    storage.signedUpload.mockResolvedValue({ uploadUrl: 'https://storage.synthetic.invalid/upload', headers: { 'Content-Type': 'application/pdf', 'x-goog-if-generation-match': '0' } });
    storage.signedDownload.mockResolvedValue('https://storage.synthetic.invalid/download');
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test.each(['nombreActividad', 'objetivoGeneral', 'presupuesto', 'descripcionActividad', 'resultadosObtenidos'])('exige texto presente para %s, sin convertir ausencia ni truncar', field => {
    for (const value of [null, undefined, '', ' \n ', 0]) expect(() => rules.validate({ ...values, [field]: value })).toThrow();
    expect(() => rules.validate({ ...values, [field]: 'á'.repeat(32768) })).toThrow();
    expect(rules.validate({ ...values, [field]: 'á\nTexto' })[field]).toBe('á\nTexto');
});
test.each([null, undefined, '', ' ', '0', -1, NaN, Infinity])('rechaza puntaje inválido %s', puntaje => expect(() => rules.validate({ ...values, puntaje })).toThrow());
test('acepta cero/decimales sin máximo académico y cualquier combinación no vacía de categorías', () => {
    for (const puntaje of [0, 0.123456789, 1000, Number.MAX_VALUE]) expect(rules.validate({ ...values, puntaje }).puntaje).toBe(puntaje);
    for (let bits = 1; bits < 8; bits++) expect(rules.validate({ ...values, investigacion: Boolean(bits & 1), vinculacion: Boolean(bits & 2), extension: Boolean(bits & 4) })).toBeDefined();
    expect(() => rules.validate({ ...values, investigacion: false, vinculacion: false, extension: false })).toThrow();
    expect(() => rules.validate({ ...values, extension: null })).toThrow();
    expect(rules.validate({ ...values, observacionesInforme: '' }).observacionesInforme).toBe('');
});
test('manifiesto exige 1–5, formatos y límites exactos, IDs independientes', () => {
    const file = body().evidencias[0];
    expect(rules.manifest([{ ...file, tamano: rules.MAX_FILE }])[0].tamano).toBe(10485760);
    expect(rules.manifest(Array.from({ length: 5 }, () => ({ ...file, evidenciaId: crypto.randomUUID(), tamano: rules.MAX_FILE })))).toHaveLength(5);
    for (const invalid of [[], Array(6).fill(file), [file, file], [{ ...file, tamano: rules.MAX_FILE + 1 }], [{ ...file, mime: 'text/plain' }]]) expect(() => rules.manifest(invalid)).toThrow();
});
test('preparación almacena contexto y manifiesto tipados, idempotencia sin aceptar referencias ajenas', async () => {
    const input = body(); const prepared = await prepare(input);
    expect(prepared).toMatchObject({ tipo: 'GESTION_CLASE', contexto: { docenteNombre: 'Docente de prueba' }, evidencias: [{ verificada: false }] });
    await prepare(input); expect(db.rows.informeGestionClase).toHaveLength(1); expect(db.rows.informeGestionClaseEvidencia).toHaveLength(1);
    await expect(prepare({ ...input, evidencias: [{ ...input.evidencias[0], nombre: 'otro.pdf' }] })).rejects.toMatchObject({ status: 409 });
    await expect(prepare(body({ evidencias: input.evidencias }))).rejects.toMatchObject({ status: 409 });
    expect(db.rows.informeGestionClase).toHaveLength(1);
    expect(db.rows.informeGestionClaseEvidencia).toHaveLength(1);
    for (const user of [admin, { userId: 'D200', roleId: 2 }, { userId: 'S100', roleId: 3 }]) await expect(forms.prepare(user, 101, rules.TYPE, body())).rejects.toMatchObject({ status: 403 });
    await expect(evidence.upload(teacher, 101, input.informeId, crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
    await expect(evidence.upload(admin, 101, input.informeId, input.evidencias[0].evidenciaId)).rejects.toMatchObject({ status: 403 });
    await evidence.upload(teacher, 101, input.informeId, input.evidencias[0].evidenciaId);
    expect(storage.signedUpload).toHaveBeenCalledWith(expect.objectContaining({ objeto: expect.stringContaining(input.informeId) }));
});
test('confirma únicamente después de verificar evidencias y PDF; recupera respuesta perdida sin duplicados', async () => {
    const input = body(); await prepare(input); const result = await deliver(input);
    expect(current(result)).toMatchObject({ estado: 'ENTREGADO', versionActual: { numero: 1, formulario: true } });
    const row = db.rows.informeGestionClaseEvidencia[0]; expect(row).toMatchObject({ generacion: '10', sha256: expect.any(String) });
    expect(await forms.list(teacher, 101, rules.TYPE)).toEqual([]);
    await prepare(input); await deliver(input); expect(db.rows.cargaVersion).toHaveLength(1);
    const read = await forms.read(admin, 101, rules.TYPE, current(result).versionActual.versionId); expect(read.evidencias[0].verificada).toBe(true);
    await evidence.download(admin, 101, current(result).versionActual.versionId, row.evidenciaId, true);
    expect(storage.signedDownload).toHaveBeenCalledWith(expect.objectContaining({ generacion: '10' }), true);
    await expect(evidence.download(admin, 101, current(result).versionActual.versionId, crypto.randomUUID(), false)).rejects.toMatchObject({ status: 404 });
});
test('fallos en evidencia, PDF y SQL preservan datos y vigente; no producen entregas prematuras', async () => {
    const input = body(); await prepare(input); storage.readEvidence.mockRejectedValueOnce(new Error('synthetic incomplete evidence'));
    await expect(deliver(input)).rejects.toThrow('synthetic incomplete evidence'); expect(db.rows.cargaVersion).toHaveLength(0);
    jest.spyOn(pdf, 'render').mockRejectedValueOnce(new Error('synthetic PDF failure'));
    await expect(deliver(input)).rejects.toThrow('synthetic PDF failure'); expect(db.rows.cargaReserva).toHaveLength(0);
    db.cargaEvento.create.mockRejectedValueOnce(new Error('synthetic SQL failure'));
    await expect(deliver(input)).rejects.toThrow('synthetic SQL failure'); expect(db.rows.cargaVersion).toHaveLength(0);
    await deliver(input); expect(db.rows.cargaVersion).toHaveLength(1); expect(db.rows.informeGestionClase[0].objetivoGeneral).toBe(values.objetivoGeneral);
});
test('renueva al cruzar medianoche conservando datos, evidencias originales y trazabilidad', async () => {
    const input = body(); await prepare(input); let now = new Date('2026-01-16T05:59:59Z');
    storage.storeGenerated.mockImplementationOnce(async () => { now = new Date('2026-01-16T06:00:01Z'); });
    const result = await deliver(input, () => now);
    expect(current(result).versionActual.numero).toBe(1); expect(db.rows.informeGestionClase).toHaveLength(2);
    expect(db.rows.informeGestionClaseEvidencia).toHaveLength(2);
    expect(db.rows.informeGestionClaseEvidencia[0].generacion).toBe('10'); expect(db.rows.informeGestionClaseEvidencia[1].generacion).toBe('20');
    expect(storage.copyEvidence).toHaveBeenCalledTimes(1);
    await deliver(input, () => now); expect(db.rows.cargaVersion).toHaveLength(1); expect(await forms.list(teacher, 101, rules.TYPE)).toEqual([]);
});
test('concurrencia idempotente, base obsoleta y corrección no sobrescriben versiones/evidencias', async () => {
    const input = body(); await prepare(input); await Promise.all([deliver(input), deliver(input)]);
    const initial = db.rows.cargaVersion[0], historic = structuredClone(db.rows.informeGestionClaseEvidencia[0]);
    expect(db.rows.cargaVersion).toHaveLength(1);
    const a = body({ versionBaseId: initial.versionId }), b = body({ versionBaseId: initial.versionId }); await prepare(a); await prepare(b);
    const results = await Promise.allSettled([deliver(a), deliver(b)]);
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1); expect(db.rows.cargaVersion).toHaveLength(2);
    expect(db.rows.informeGestionClaseEvidencia[0]).toEqual(historic);
});
test('períodos históricos y entregas por archivo siguen consultables sin fabricar formularios', async () => {
    db.rows.cargaCatalogoPeriodo[0].revision = 1;
    await expect(prepare(body())).rejects.toMatchObject({ status: 409 });
    expect(current(await documents.get(teacher, 101)).modalidad).toBe('ARCHIVO');
    await expect(forms.read(admin, 101, rules.TYPE, crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
});
