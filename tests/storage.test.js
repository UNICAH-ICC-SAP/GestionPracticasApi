'use strict';

jest.mock('@google-cloud/storage', () => {
    const file = { getSignedUrl: jest.fn(), getMetadata: jest.fn() };
    return { Storage: jest.fn(() => ({ bucket: () => ({ file: () => file }) })), file };
});

process.env.GCP_PRIVATE_KEY = 'test-key';
const storage = require('@google-cloud/storage').file;
const service = require('../app/services/gcpBucketService');

beforeEach(() => {
    jest.clearAllMocks();
    storage.getSignedUrl.mockResolvedValue(['signed-url']);
});

test('only whitelisted existing GCP templates can be signed', async () => {
    await expect(service.generateTemplateDownloadUrl(99)).rejects.toMatchObject({ status: 400 });
    expect(storage.getSignedUrl).not.toHaveBeenCalled();
    storage.getMetadata.mockResolvedValue([{}]);
    expect(await service.generateTemplateDownloadUrl(7)).toMatchObject({ archivoId: 7, downloadUrl: 'signed-url' });
    storage.getMetadata.mockRejectedValue({ code: 404 });
    await expect(service.generateTemplateDownloadUrl(8)).rejects.toMatchObject({ status: 404 });
});

test.each([0, -1, 'invalid', 1.5, 51 * 1024 * 1024])('rejects invalid upload size %s', async size => {
    await expect(service.generateSignedUrlByUser({
        userId: '3', userName: 'Alumno', file: { fileName: 'file.pdf', size, contentType: 'application/pdf' }
    })).rejects.toThrow();
});

test('rejects forbidden MIME types', async () => {
    await expect(service.generateSignedUrlByUser({
        userId: '3', userName: 'Alumno', file: { fileName: 'file.html', size: 10, contentType: 'text/html' }
    })).rejects.toThrow();
});

test('identical filenames generate separate storage objects', async () => {
    const data = { userId: '3', userName: 'Alumno', file: { fileName: 'file.pdf', size: 10, contentType: 'application/pdf' } };
    const first = await service.generateSignedUrlByUser(data);
    const second = await service.generateSignedUrlByUser(data);
    expect(first.storedName).not.toBe(second.storedName);
});

test('student and teacher uploads keep the original folder after a student name change', async () => {
    const data = { userId: '0801199125021', userName: 'Ariel Calix Actualizado',
        userFolder: '0801199125021-ariel-calix-pruebas', file: { fileName: 'monografia.pdf', size: 10, contentType: 'application/pdf' } };
    const first = await service.generateSignedUrlByUser(data);
    const second = await service.generateSignedUrlByUser({ ...data, userName: 'Otro nombre', file: { ...data.file, fileName: 'solicitud.pdf' } });
    expect(first.userFolder).toBe('0801199125021-ariel-calix-pruebas');
    expect(second.userFolder).toBe(first.userFolder);
    for (const signed of [first, second]) expect(signed.storedName).toMatch(/^Gestion_Practicas\/0801199125021-ariel-calix-pruebas\//);
    expect(first.storedName).not.toBe(second.storedName);
});

test.each(['4-otro-alumno', '../3-alumno', '3-alumno/subcarpeta', ''])('rejects an invalid or foreign persisted folder %s', async userFolder => {
    await expect(service.generateSignedUrlByUser({ userId: '3', userName: 'Alumno', userFolder,
        file: { fileName: 'documento.pdf', size: 10, contentType: 'application/pdf' } })).rejects.toThrow('carpeta');
    expect(storage.getSignedUrl).not.toHaveBeenCalled();
});

test('upload confirmation rejects mismatched metadata', async () => {
    storage.getMetadata.mockResolvedValue([{ size: '100', contentType: 'application/pdf' }]);
    await expect(service.verifyUploadedFile({
        storedName: 'file.pdf', sizeBytes: 10, mimeType: 'application/pdf'
    })).rejects.toMatchObject({ status: 400 });
});

test('upload confirmation rejects nonexistent objects', async () => {
    storage.getMetadata.mockRejectedValue({ code: 404 });
    await expect(service.verifyUploadedFile({ storedName: 'file.pdf' })).rejects.toMatchObject({ status: 400 });
});
