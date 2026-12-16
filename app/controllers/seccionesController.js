'use strict';

const db = require('../config/db');
const Periodo = db.periodos;
const DetallePeriodo = db.detalle_periodo;
const CarreraClaseBloque = db.carrera_clase_bloque;
const Clase = db.clases;
const { publicAssignment } = require('../services/classScheduleService');
const { saveManual, replaceObservation } = require('../services/academicAssignmentService');

module.exports = {
    get,
    insert,
    update,
    deleteSection,
    updateObservacion
};

async function get(req, res) {
    try {
        const { id_periodo, docenteId, id_clase } = req.query;

        if (!id_periodo) {
            return res.status(400).send({ message: "Se requiere el id_periodo." });
        }

        const whereCondition = { id_periodo };

        if (docenteId) {
            whereCondition.docenteId = docenteId;
        }

        const includeConditions = [
            {
                model: CarreraClaseBloque,
                as: 'ccb',
                attributes: ['id_ccb', 'facultadId', 'id_bloque'],
                include: [
                    {
                        model: Clase,
                        attributes: ['id_clase', 'nombre_clase', 'creditos', 'TipoClase'],
                        ...(id_clase ? { where: { id_clase } } : {})
                    }
                ]
            }
        ];

        const resultados = await DetallePeriodo.findAll({
            where: whereCondition,
            include: includeConditions,
            order: [['hora_inicio', 'ASC']]
        });

        const period = resultados.length ? await Periodo.findOne({ where: { id_periodo } }) : null;
        res.status(200).send(resultados.map(row => publicAssignment(row, period)));
    } catch (error) {
        console.error(error);
        res.status(500).send({
            message: error.message || "Error al obtener las secciones."
        });
    }
}

async function insert(req, res) {
    return saveSection(req, res, false);
}

async function update(req, res) {
    return saveSection(req, res, true);
}

async function saveSection(req, res, updating) {
    try {
        const result = await saveManual(req.body, updating);
        return res.status(updating ? 200 : 201).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({ message: error.status ? error.message : 'Error al procesar la solicitud',
            ...(error.kind ? { kind: error.kind, conflict: error.conflict } : {}) });
    }
}

async function deleteSection(req, res) {
    try {
        const { id_clase, seccion, id_periodo, id_detalle } = req.query;

        // Validar parámetros requeridos
        if (!id_clase || !seccion) {
            return res.status(400).json({
                message: "Se requieren id_clase y seccion para realizar la eliminación"
            });
        }

        const explicit = id_periodo !== undefined || id_detalle !== undefined;
        if (explicit && (typeof id_periodo !== 'string' || !/^[A-Za-z0-9-]{1,10}$/.test(id_periodo) ||
            typeof id_detalle !== 'string' || !/^[1-9]\d*$/.test(id_detalle) || !Number.isSafeInteger(Number(id_detalle)))) {
            return res.status(400).json({ message: 'Selecciona el período y la asignación exacta que deseas eliminar.' });
        }

        // 1. Obtener el periodo actual
        const periodo = await Periodo.findOne({
            ...(explicit ? { where: { id_periodo } } : {}),
            attributes: ['id_periodo'],
            order: [['fecha_final', 'DESC']],
            limit: 1
        });

        if (!periodo) {
            return res.status(400).json({ message: "No se encontró el periodo actual" });
        }

        // 2. Buscar los registros a eliminar
        const registrosAEliminar = await DetallePeriodo.findAll({
            include: [{
                model: CarreraClaseBloque,
                as: 'ccb',
                where: { id_clase }
            }],
            where: {
                id_periodo: periodo.id_periodo,
                seccion: seccion,
                ...(explicit ? { id_detalle: Number(id_detalle) } : {})
            }
        });

        if (!registrosAEliminar || registrosAEliminar.length === 0) {
            return res.status(404).json({
                message: "No se encontraron registros para eliminar con la sección especificada"
            });
        }

        // 3. Eliminar los registros
        const idsAEliminar = registrosAEliminar.map(registro => registro.id_detalle);
        await DetallePeriodo.destroy({
            where: {
                id_detalle: idsAEliminar,
                ...(explicit ? { id_periodo: periodo.id_periodo, seccion } : {})
            }
        });

        return res.status(200).json({
            message: "Registros eliminados exitosamente",
            registrosEliminados: registrosAEliminar.length
        });

    } catch (error) {
        console.error(error);
        return res.status(500).json({
            message: "Error al procesar la solicitud de eliminación",
            error
        });
    }
}

async function updateObservacion(req, res) {
    try {
        const { id_detalle, observacion } = req.body;

        if (!id_detalle) {
            return res.status(400).json({ message: "Se requiere id_detalle." });
        }

        const detalle = await DetallePeriodo.findOne({
            where: { id_detalle }
        });

        if (!detalle) {
            return res.status(404).json({ message: "Registro no encontrado." });
        }

        detalle.observacion = replaceObservation(detalle, observacion);
        await detalle.save();

        return res.status(200).json({
            message: "Observación actualizada exitosamente",
            registro: publicAssignment(detalle)
        });
    } catch (error) {
        console.error(error);
        return res.status(500).json({
            message: "Error al actualizar la observación",
            error
        });
    }
}
