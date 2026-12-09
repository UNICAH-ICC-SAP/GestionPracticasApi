'use strict';

const mockSigned = jest.fn(), mockMetadata = jest.fn(), mockDownload = jest.fn(), mockFile = jest.fn();
jest.mock('@google-cloud/storage', () => ({ Storage: jest.fn(() => ({ bucket: () => ({ file: mockFile }) })) }));
const storage = require('../app/services/cargaDocumentalStorageService');
const reservation = { objeto: 'Gestion_Practicas/Carga_Docente/101/GESTION_CLASE/synthetic.pdf',
    nombre: 'ejemplo.pdf', mime: 'application/pdf', tamano: 100, expiraEn: new Date('2026-12-01T12:00:00Z') };

beforeEach(() => {
    jest.clearAllMocks();
    mockFile.mockReturnValue({ getSignedUrl: mockSigned, getMetadata: mockMetadata, download: mockDownload });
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
