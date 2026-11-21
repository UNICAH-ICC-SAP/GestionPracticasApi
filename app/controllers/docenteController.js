'use strict'

const db = require('../config/db')
const Docente = db.docente;
const Facultad = db.facultad;
const { normalizeEmail, isValidEmail } = require('../services/emailService');
const registration = require('../services/docenteRegistrationService');

module.exports = {
    findAll,
    findBy,
    insert,
    register,
    update,
    updateStatus
}

async function register(req, res) {
    try {
        const result = await registration.register(req.body);
        return res.status(201).send(result);
    } catch (error) {
        const duplicate = error.name === 'SequelizeUniqueConstraintError';
        return res.status(error.status || (duplicate ? 409 : 500)).send({
            message: error.status ? error.message : duplicate ? 'El número de empleado ya está registrado.' : 'No se pudo crear el docente. No se guardaron cambios.'
        });
    }
}

async function insert(req, res) {
    const docente = req.body;
    Docente.create({
        docenteId: docente.docenteId,
        email: docente.email,
        nombre: docente.nombre,
        facultadId: docente.facultadId,
        telefono: docente.telefono,
        estadoDocente: 1

    }).then(data => {
        res.status(200).send(data);
    }).catch(error => {
        console.error(error)
        res.status(500).send({
            message:
                error.message || "Sucedio un error al obtener los registros de Docentees"
        });
    });
}

async function findAll(req, res) {
    const facultadId = req.query.facultadId || req.query.facultad;

    const queryOptions = {
        where: { estadoDocente: 1, ...req.accessScope },
        include: [{ model: Facultad }]
    };

    if (facultadId) {
        queryOptions.where.facultadId = facultadId;
    }

    Docente.findAll(queryOptions)
        .then(data => {
            res.status(200).send(data);
        })
        .catch(err => {
            res.status(500).send({
                message: err.message || "Sucedió un error al obtener los registros de docentes."
            });
        });
}
async function findBy(req, res) {
    Docente.findAll({
        where: { [db.Sequelize.Op.and]: [req.query, req.accessScope || {}] },
        include: [{ model: Facultad }]
    })
        .then(data => {
            if (!data.length) {
                return res.status(404).send({ message: 'Docente no encontrado.' });
            }
            const newData = {
                userId: data[0].docenteId,
                email: data[0].email,
                nombre: data[0].nombre,
                facultadId: data[0].facultadId,
                telefono: data[0].telefono
            }
            res.status(201).send(newData);
        })
        .catch(err => {
            res.status(500).send({
                message: err.message || "Sucedio un error al obtener los registros de Docentes"
            })
        })
}

async function update(req, res) {
    const { docenteId } = req.query;
    const updatedData = {};

    if (!docenteId) {
        return res.status(400).send({
            message: "El Id del docente es necesario para la actualización."
        });
    }

    const limits = { nombre: 50, email: 50, telefono: 15, facultadId: 10 };
    for (const [field, limit] of Object.entries(limits)) {
        if (!Object.prototype.hasOwnProperty.call(req.body || {}, field)) continue;
        const value = field === 'email' ? normalizeEmail(req.body[field]) : req.body[field];
        if (typeof value !== 'string' || !value.trim() || value.length > limit || (field === 'email' && !isValidEmail(value))) {
            return res.status(400).send({ message: field === 'email' ? 'Ingresa un correo electrónico válido de hasta 50 caracteres.' : `El campo ${field} no es válido.` });
        }
        updatedData[field] = value.trim();
    }
    if (!Object.keys(updatedData).length) return res.status(400).send({ message: 'No se enviaron datos para actualizar el docente.' });

    try {
        const docente = await Docente.findByPk(docenteId);
        if (!docente) return res.status(404).send({ message: 'Docente no encontrado.' });
        await docente.update(updatedData, { fields: Object.keys(updatedData) });
        return res.status(200).send({ message: 'Docente actualizado correctamente.' });
    } catch {
        return res.status(500).send({ message: 'No se pudo actualizar el docente.' });
    }
}

async function updateStatus(req, res) {
    const docenteId = req.query.docenteId;

    if (!docenteId) {
        return res.status(400).send({
            message: "El Id del docente es necesario para poder desactivar al docente."
        });
    }

    try {
        const [num] = await Docente.update(
            { estadoDocente: 0 },
            { where: { docenteId: docenteId } }
        );

        if (num === 1) {
            res.status(200).send({
                message: "Docente desactivado correctamente."
            });
        } else {
            res.status(404).send({
                message: `No se pudo encontrar ni desactivar el docente con ID=${docenteId}.`
            });
        }
    } catch (error) {
        res.status(500).send({
            message: error.message || "Sucedió un error al desactivar el docente."
        });
    }
}
