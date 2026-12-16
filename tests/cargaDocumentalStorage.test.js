'use strict';

const mockSigned = jest.fn(), mockMetadata = jest.fn(), mockDownload = jest.fn(), mockFile = jest.fn(), mockSave = jest.fn();
jest.mock('@google-cloud/storage', () => ({ Storage: jest.fn(() => ({ bucket: () => ({ file: mockFile }) })) }));
const storage = require('../app/services/cargaDocumentalStorageService');
const reservation = { objeto: 'Gestion_Practicas/Carga_Docente/101/GESTION_CLASE/synthetic.pdf',
    nombre: 'ejemplo.pdf', mime: 'application/pdf', tamano: 100, expiraEn: new Date('2026-12-01T12:00:00Z') };

beforeEach(() => {
    jest.clearAllMocks();
    mockFile.mockReturnValue({ getSignedUrl: mockSigned, getMetadata: mockMetadata, download: mockDownload, save: mockSave });
    mockSave.mockResolvedValue(undefined);
    mockSigned.mockResolvedValue(['https://storage.example.invalid/synthetic']);
    mockMetadata.mockResolvedValue([{ size: '100', contentType: 'application/pdf', generation: '10', md5Hash: 'checksum' }]);
    mockDownload.mockResolvedValue([Buffer.from('%PDF-1.7 synthetic')]);
});

test('URL de escritura exige creación exclusiva y ruta controlada por el backend', async () => {
    expect(storage.objectName(101, 'GESTION_CLASE', 'synthetic-id', { nombre: 'ejemplo.pdf', mime: 'application/pdf', tamano: 100 }))
        .toBe('Gestion_Practicas/Carga_Docente/101/GESTION_CLASE/synthetic-id.pdf');
    const result = await storage.signedUpload(reservation);
    expect(result.headers['x-goog-if-generation-match']).toBe('0');
    expect(mockSigned).toHaveBeenCalledWith(expect.objectContaining({ action: 'write', contentType: 'application/pdf',
        extensionHeaders: { 'x-goog-if-generation-match': '0' } }));
});

test('confirma metadatos, contenido y generación; no almacena URL como identidad', async () => {
    expect(await storage.verify(reservation)).toEqual({ generacion: '10', checksum: 'checksum' });
    expect(mockFile).toHaveBeenCalledWith(reservation.objeto, { generation: '10' });
    expect(mockDownload).toHaveBeenCalledWith({ start: 0, end: 15, validation: false });
});

test.each([
    { size: '101' }, { contentType: 'image/png' }, { generation: undefined }, { md5Hash: undefined }
])('rechaza metadatos incompatibles: %j', async changes => {
    mockMetadata.mockResolvedValue([{ size: '100', contentType: 'application/pdf', generation: '10', md5Hash: 'checksum', ...changes }]);
    await expect(storage.verify(reservation)).rejects.toMatchObject({ status: 400 });
});

test('rechaza archivo ausente, fallo externo y firma de contenido incompatible', async () => {
    mockMetadata.mockRejectedValueOnce({ code: 404 });
    await expect(storage.verify(reservation)).rejects.toMatchObject({ status: 400 });
    mockMetadata.mockRejectedValueOnce(new Error('synthetic network error'));
    await expect(storage.verify(reservation)).rejects.toThrow('synthetic network error');
    mockDownload.mockResolvedValueOnce([Buffer.from('not a PDF')]);
    await expect(storage.verify(reservation)).rejects.toMatchObject({ status: 400 });
});

test.each([
    [Buffer.from([255, 216, 255]), 'image/jpeg'], [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png'],
    [Buffer.from('RIFF0000WEBP'), 'image/webp'], [Buffer.from('%PDF-1.4'), 'application/pdf']
])('reconoce únicamente firmas de los formatos ya autorizados', (bytes, mime) => {
    expect(storage.validSignature(bytes, mime)).toBe(true);
});

test.each([true, false])('descarga histórica fija la generación y disposition: %s', async descargar => {
    await storage.signedDownload({ ...reservation, generacion: '5' }, descargar);
    expect(mockFile).toHaveBeenCalledWith(reservation.objeto, { generation: '5' });
    expect(mockSigned).toHaveBeenCalledWith(expect.objectContaining({ action: 'read',
        responseDisposition: expect.stringContaining(descargar ? 'attachment' : 'inline') }));
});

test('PDF servidor usa creación exclusiva, verificación íntegra y generación fija', async () => {
    const bytes = Buffer.from('%PDF-1.7 contenido sintetico');
    const hash = require('crypto').createHash('sha256').update(bytes).digest('hex');
    const reserved = { ...reservation, tamano: bytes.length };
    mockMetadata.mockResolvedValue([{ size: String(bytes.length), contentType: 'application/pdf', generation: '20', md5Hash: 'synthetic' }]);
    mockDownload.mockResolvedValue([bytes]);
    expect(await storage.storeGenerated(reserved, bytes, hash)).toEqual({ generacion: '20', checksum: 'synthetic' });
    expect(mockSave).toHaveBeenCalledWith(bytes, expect.objectContaining({ preconditionOpts: { ifGenerationMatch: 0 } }));
    expect(mockFile).toHaveBeenCalledWith(reserved.objeto, { generation: '20' });
    expect(mockDownload).toHaveBeenCalledWith();
});

test('un PDF ya creado se recupera solo cuando sus bytes coinciden; no se sobrescribe', async () => {
    const bytes = Buffer.from('%PDF-1.7 contenido sintetico');
    const hash = require('crypto').createHash('sha256').update(bytes).digest('hex');
    mockMetadata.mockResolvedValue([{ size: String(bytes.length), contentType: 'application/pdf', generation: '20', md5Hash: 'synthetic' }]);
    mockDownload.mockResolvedValue([bytes]); mockSave.mockRejectedValue({ code: 412 });
    expect(await storage.storeGenerated({ ...reservation, tamano: bytes.length }, bytes, hash)).toMatchObject({ generacion: '20' });
    mockDownload.mockResolvedValue([Buffer.from('%PDF-1.7 contenido diferente')]);
    await expect(storage.storeGenerated({ ...reservation, tamano: bytes.length }, bytes, hash)).rejects.toMatchObject({ status: 409 });
    expect(mockSave).toHaveBeenCalledTimes(2);
});

test('fallo remoto o bytes de preparación incompatibles impiden confirmar el PDF', async () => {
    const bytes = Buffer.from('%PDF-1.7 sintetico');
    await expect(storage.storeGenerated(reservation, bytes, 'invalid')).rejects.toMatchObject({ status: 409 });
    expect(mockSave).not.toHaveBeenCalled();
    mockSave.mockRejectedValueOnce(new Error('synthetic connection failure'));
    const hash = require('crypto').createHash('sha256').update(bytes).digest('hex');
    await expect(storage.storeGenerated({ ...reservation, tamano: bytes.length }, bytes, hash)).rejects.toThrow('synthetic connection failure');
});

test('evidencias fijan hash completo y rechazan generación, checksum, tamaño y contenido incompatibles', async () => {
    const bytes = Buffer.from('%PDF-1.7 evidencia sintetica');
    const sha256 = require('crypto').createHash('sha256').update(bytes).digest('hex');
    const item = { ...reservation, tamano: bytes.length, generacion: '10', checksum: 'checksum', sha256 };
    mockMetadata.mockResolvedValue([{ size: String(bytes.length), contentType: item.mime, generation: '10', md5Hash: 'checksum' }]);
    mockDownload.mockResolvedValue([bytes]);
    expect(await storage.readEvidence(item)).toMatchObject({ sha256, generacion: '10', bytes });
    for (const extra of [{ generacion: '11' }, { checksum: 'different' }, { sha256: 'invalid' }]) await expect(storage.readEvidence({ ...item, ...extra })).rejects.toMatchObject({ status: 409 });
    await expect(storage.readEvidence({ ...item, tamano: bytes.length + 1 })).rejects.toMatchObject({ status: 400 });
    mockDownload.mockResolvedValue([Buffer.from('invalid format')]);
    await expect(storage.readEvidence(item)).rejects.toMatchObject({ status: 400 });
});

test('renovación copia una generación verificada a objeto nuevo sin sobrescribir ni borrar originales', async () => {
    const bytes = Buffer.from('%PDF-1.7 evidencia sintetica');
    const source = { ...reservation, tamano: bytes.length }, target = { ...source, objeto: 'synthetic/new-evidence.pdf' };
    mockMetadata.mockResolvedValue([{ size: String(bytes.length), contentType: source.mime, generation: '10', md5Hash: 'checksum' }]);
    mockDownload.mockResolvedValue([bytes]); mockSave.mockRejectedValueOnce({ code: 412 });
    await storage.copyEvidence(source, target);
    expect(mockSave).toHaveBeenCalledWith(bytes, expect.objectContaining({ preconditionOpts: { ifGenerationMatch: 0 } }));
    expect(mockFile).toHaveBeenCalledWith(target.objeto);
});
