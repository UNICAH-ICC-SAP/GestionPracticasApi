'use strict';

function normalizeEmail(value) {
    if (typeof value !== 'string') return '';
    const email = value.trim();
    if (!email) return '';
    const separator = email.lastIndexOf('@');
    return separator === -1 ? `${email}@unicah.edu`
        : `${email.slice(0, separator + 1)}${email.slice(separator + 1).toLowerCase()}`;
}

function isValidEmail(value) {
    return typeof value === 'string' && value.length <= 50 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function sendTemplate(accion, values) {
    const db = require('../config/db');
    let response = await db.accionCorreo.findOne({ where: { accion }, include: [{ model: db.plantilla_correo }] });
    if (!response && /^GP005_[A-Z_]+$/.test(accion)) {
        response = await db.accionCorreo.findOne({ where: { accion: 'GP005_CICLO' }, include: [{ model: db.plantilla_correo }] });
    }
    const template = response?.plantilla_correo?.get({ plain: true });
    if (!template?.estado) throw Object.assign(new Error('Plantilla no encontrada o inactiva.'), { status: 404 });
    const he = require('he');
    let body = template.cuerpo;
    let subject = template.asunto;
    for (const [key, value] of Object.entries(values)) {
        body = body.split(`{{${key}}}`).join(he.encode(String(value)));
        subject = subject.split(`{{${key}}}`).join(String(value).replace(/[\r\n]/g, ' '));
    }
    const transporter = require('nodemailer').createTransport({
        service: 'gmail', host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true,
        auth: { user: template.correo_origen, pass: template.correo_password }
    });
    try { await transporter.sendMail({ from: template.correo_origen, to: values.correoDestino, subject, html: body }); }
    finally { transporter.close(); }
}

module.exports = { normalizeEmail, isValidEmail, sendTemplate };
