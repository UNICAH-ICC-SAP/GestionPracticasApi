'use strict';

const db = require('../config/db');
const bcrypt = require('bcrypt');
const { normalizeEmail, isValidEmail } = require('./emailService');

async function register(profile) {
    if (!profile || typeof profile !== 'object' || typeof profile.docenteId !== 'string' || !/^\d{1,13}$/.test(profile.docenteId)) {
        throw { status: 400, message: 'Ingresa un número de empleado válido de hasta 13 dígitos.' };
    }
    const data = { docenteId: profile.docenteId };
    const limits = { nombre: 50, email: 50, facultadId: 10, telefono: 15 };
    for (const [field, limit] of Object.entries(limits)) {
        const value = field === 'email' ? normalizeEmail(profile[field]) : profile[field];
        if (typeof value !== 'string' || !value.trim() || value.length > limit || (field === 'email' && !isValidEmail(value))) {
            throw { status: 400, message: field === 'email' ? 'Ingresa un correo electrónico válido de hasta 50 caracteres.' : `El campo ${field} no es válido.` };
        }
        data[field] = value.trim();
    }
    const password = process.env.DOCENTE_DEFAULT_PASSWORD;
    if (typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 72) {
        throw { status: 503, message: 'La contraseña inicial de docentes no está configurada correctamente en el servidor.' };
    }
    const pass = await bcrypt.hash(password, 10);
    await db.sequelizeInstance.transaction(async transaction => {
        if (!await db.facultad.findByPk(data.facultadId, { transaction })) {
            throw { status: 400, message: 'La facultad seleccionada no existe.' };
        }
        await db.users.create({
            userId: data.docenteId, pass, roleId: 2, passwordResetRequired: true
        }, { transaction });
        await db.docente.create({ ...data, estadoDocente: true }, { transaction });
    });
    return { userId: data.docenteId, message: 'Docente creado correctamente. Debe cambiar su contraseña en el primer ingreso.' };
}

module.exports = { register };
