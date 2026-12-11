'use strict';
jest.mock('../app/config/db', () => ({ accionCorreo: { findOne: jest.fn() }, plantilla_correo: {} }));
jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
const db = require('../app/config/db');
const nodemailer = require('nodemailer');
const { sendTemplate } = require('../app/services/emailService');
let transport;
beforeEach(() => {
    jest.resetAllMocks(); transport = { sendMail: jest.fn().mockResolvedValue(undefined), close: jest.fn() };
    nodemailer.createTransport.mockReturnValue(transport);
});
const template = () => ({ plantilla_correo: { get: () => ({ estado: true, asunto: '{{evento}} · terna {{ternaId}}',
    cuerpo: '<p>{{evento}} {{mensaje}} {{ruta}}</p>', correo_origen: 'synthetic@example.invalid', correo_password: 'synthetic-fixture-only' }) } });
test('outbox events reuse the configured email service, safe placeholders and the common configured template', async () => {
    db.accionCorreo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(template());
    await sendTemplate('GP005_SOLICITUD', { evento: 'Solicitud', ternaId: 1, mensaje: '<synthetic>', ruta: '/terna', correoDestino: 'student@example.invalid' });
    expect(db.accionCorreo.findOne).toHaveBeenLastCalledWith(expect.objectContaining({ where: { accion: 'GP005_CICLO' } }));
    expect(transport.sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'student@example.invalid' }));
    expect(transport.sendMail.mock.calls[0][0].html).not.toContain('<synthetic>');
    expect(require('he').decode(transport.sendMail.mock.calls[0][0].html)).toBe('<p>Solicitud <synthetic> /terna</p>');
    expect(transport.close).toHaveBeenCalledTimes(1);
});
test('a specific configured event wins; a missing or disabled configuration never sends SMTP', async () => {
    db.accionCorreo.findOne.mockResolvedValueOnce(template()); await sendTemplate('GP005_RESULTADO', { correoDestino: 'synthetic@example.invalid' });
    expect(db.accionCorreo.findOne).toHaveBeenCalledTimes(1);
    db.accionCorreo.findOne.mockResolvedValue(null); transport.sendMail.mockClear();
    await expect(sendTemplate('GP005_RESULTADO', {})).rejects.toMatchObject({ status: 404 }); expect(transport.sendMail).not.toHaveBeenCalled();
});
test('SMTP failure propagates to its explicit outbox owner and closes transport', async () => {
    db.accionCorreo.findOne.mockResolvedValue(template()); transport.sendMail.mockRejectedValue(new Error('synthetic remote uncertainty'));
    await expect(sendTemplate('GP005_RESULTADO', { correoDestino: 'synthetic@example.invalid' })).rejects.toThrow('synthetic remote uncertainty');
    expect(transport.close).toHaveBeenCalledTimes(1);
});
