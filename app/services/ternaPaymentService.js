'use strict';

const ExcelJS = require('exceljs');
const db = require('../config/db');
const { validDate, dateOnly } = require('./availabilityRules');
const { minutes } = require('./classScheduleService');

const FUNCTIONS = { coordina: 'Supervisor', tecnico: 'Técnico', estilo: 'Estilo' };

function cents(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value)) {
        throw { status: 400, message: 'Tarifa no válida. Usa un importe no negativo con hasta dos decimales.' };
    }
    const [integer, decimal = ''] = value.split('.');
    if (integer.replace(/^0+/, '').length > 14) throw { status: 400, message: 'La tarifa excede la capacidad segura de cálculo.' };
    const result = BigInt(integer) * 100n + BigInt(decimal.padEnd(2, '0'));
    if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw { status: 400, message: 'La tarifa excede la capacidad segura de cálculo.' };
    return Number(result);
}

function safe(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw { status: 400, message: 'El importe excede la capacidad segura de cálculo.' };
    return value;
}

function filters(input) {
    const result = Object.fromEntries(['desde', 'hasta', 'periodo', 'carrera', 'docente', 'estado']
        .map(key => [key, input?.[key] || '']));
    if (Object.values(result).some(value => typeof value !== 'string' || value.length > 50) ||
        !validDate(result.desde) || !validDate(result.hasta) || result.desde > result.hasta ||
        (result.estado && !/^[1-5]$/.test(result.estado))) throw { status: 400, message: 'Filtros del reporte no válidos.' };
    return result;
}

async function report(user, input, rates = {}) {
    if (Number(user.roleId) !== 1) throw { status: 403, message: 'El reporte requiere acceso administrativo.' };
    const applied = filters(input);
    if (!rates || typeof rates !== 'object' || Array.isArray(rates)) throw { status: 400, message: 'Tarifas no válidas.' };
    const tariff = new Map(Object.entries(rates));
    const [ternas, details, students, teachers, careers, periods] = await Promise.all([
        db.terna.findAll({ attributes: ['ternaId', 'alumnoId', 'idEstadoTerna', 'defensa'] }),
        db.detalleTerna.findAll({ attributes: ['ternaId', 'docenteId', 'rol'] }),
        db.alumno.findAll({ attributes: ['alumnoId', 'nombre', 'facultadId'] }),
        db.docente.findAll({ attributes: ['docenteId', 'nombre'] }),
        db.facultad.findAll(), db.periodos.findAll()
    ]);
    const period = applied.periodo ? periods.find(row => row.id_periodo === applied.periodo) : null;
    if (applied.periodo && !period) throw { status: 400, message: 'Período no encontrado.' };
    const teacherMap = new Map(teachers.map(row => [String(row.docenteId), row]));
    const studentMap = new Map(students.map(row => [String(row.alumnoId), row]));
    const careerMap = new Map(careers.map(row => [String(row.facultadId), row]));
    const eligible = new Map();
    const warnings = new Set();
    for (const terna of ternas) {
        const defense = terna.defensa;
        // La cancelación vigente elimina defensa; no existe entidad ni historial de intentos.
        if (!defense) continue;
        if (!validDate(defense.fecha) || !Number.isFinite(minutes(defense.inicio)) || !Number.isFinite(minutes(defense.fin)) || minutes(defense.inicio) >= minutes(defense.fin)) {
            warnings.add('Hay programaciones incompatibles con el contrato temporal; no se incluyen hasta corregir sus datos.');
            continue;
        }
        if (defense.fecha < applied.desde || defense.fecha > applied.hasta ||
            (period && (defense.fecha < dateOnly(period.fecha_inicio) || defense.fecha > dateOnly(period.fecha_final))) ||
            (applied.estado && String(terna.idEstadoTerna) !== applied.estado)) continue;
        const student = studentMap.get(String(terna.alumnoId));
        if (applied.carrera && String(student?.facultadId) !== applied.carrera) continue;
        const members = new Map();
        for (const detail of details.filter(row => String(row.ternaId) === String(terna.ternaId))) {
            const id = String(detail.docenteId);
            if (!FUNCTIONS[detail.rol] || !teacherMap.has(id)) {
                warnings.add('Hay integrantes sin rol o docente verificable; revisar la configuración de la terna.');
                continue;
            }
            if (members.has(id) && members.get(id).rol !== detail.rol) {
                throw { status: 409, message: 'Un docente tiene varias funciones en la misma terna. Se requiere resolver su participación antes de valorar el reporte.' };
            }
            members.set(id, { docenteId: id, nombre: teacherMap.get(id).nombre || '', rol: detail.rol, funcion: FUNCTIONS[detail.rol] });
        }
        const included = [...members.values()].filter(row => !applied.docente || row.docenteId === applied.docente);
        if (!included.length) continue;
        eligible.set(String(terna.ternaId), { ternaId: terna.ternaId, alumnoId: terna.alumnoId,
            alumno: student?.nombre || '', carreraId: student?.facultadId || '',
            carrera: careerMap.get(String(student?.facultadId))?.nombreFacultad || student?.facultadId || '',
            fecha: defense.fecha, inicio: defense.inicio, fin: defense.fin, estado: Number(terna.idEstadoTerna),
            integrantes: [...members.values()], participaciones: included,
            observacion: 'Elegibilidad administrativa; no acredita autorización ni ejecución de pago.' });
    }
    const detalle = [...eligible.values()].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.inicio.localeCompare(b.inicio) || a.ternaId - b.ternaId)
        .map((row, index) => ({ ...row, correlativo: index + 1 }));
    const grouped = new Map();
    const participaciones = detalle.flatMap(row => row.participaciones.map(member => ({ ...member,
        ternaId: row.ternaId, correlativo: row.correlativo, fecha: row.fecha, inicio: row.inicio, alumno: row.alumno, carrera: row.carrera })));
    for (const row of participaciones) {
        if (!grouped.has(row.docenteId)) grouped.set(row.docenteId, { docenteId: row.docenteId, nombre: row.nombre, participaciones: 0 });
        grouped.get(row.docenteId).participaciones++;
    }
    const resumen = [...grouped.values()].sort((a, b) => a.docenteId.localeCompare(b.docenteId)).map(row => {
        const tarifaCentavos = cents(tariff.get(row.docenteId));
        return { ...row, tarifaCentavos, importeCentavos: tarifaCentavos === null ? null : safe(row.participaciones * tarifaCentavos) };
    });
    const pending = resumen.filter(row => row.tarifaCentavos === null);
    const totalCentavos = resumen.reduce((total, row) => safe(total + (row.importeCentavos ?? 0)), 0);
    return { filtros: applied, detalle, participaciones, resumen, advertencias: [...warnings], moneda: 'HNL', zonaHoraria: 'America/Tegucigalpa',
        indicadores: { ternas: detalle.length, defensas: detalle.length, participaciones: participaciones.length, docentes: resumen.length,
            conTarifa: resumen.length - pending.length, pendientesTarifa: pending.length,
            participacionesPendientes: pending.reduce((n, row) => n + row.participaciones, 0), totalCentavos, completo: pending.length === 0 && warnings.size === 0 },
        opciones: { periodos: periods.map(row => ({ id: row.id_periodo, nombre: row.id_periodo })),
            carreras: careers.map(row => ({ id: String(row.facultadId), nombre: row.nombreFacultad || row.facultadId })),
            docentes: teachers.map(row => ({ id: String(row.docenteId), nombre: row.nombre || String(row.docenteId) })) } };
}

async function excel(user, input, rates) {
    const data = await report(user, input, rates);
    const book = new ExcelJS.Workbook();
    const info = book.addWorksheet('Filtros');
    info.addRows([['Cuadro de ternas para pago', 'HNL'], ['Valoración', data.indicadores.completo ? 'Completa' : 'PARCIAL: revisar tarifas pendientes y advertencias'],
        ['No constituye autorización ni ejecución de pago'], ...Object.entries(data.filtros),
        ['Zona horaria', data.zonaHoraria], ...data.advertencias.map(value => ['Advertencia', value])]);
    const detail = book.addWorksheet('Ternas');
    detail.addRow(['Correlativo', 'Terna ID', 'Cuenta', 'Alumno', 'Carrera', 'Fecha defensa', 'Inicio', 'Fin', 'Estado terna', 'Observación']);
    data.detalle.forEach(row => detail.addRow([row.correlativo, row.ternaId, row.alumnoId, row.alumno, row.carrera, row.fecha, row.inicio, row.fin, row.estado, row.observacion]));
    const members = book.addWorksheet('Participaciones');
    members.addRow(['Terna ID', 'Docente ID', 'Nombre', 'Función', 'Fecha', 'Hora', 'Alumno', 'Carrera']);
    data.participaciones.forEach(row => members.addRow([row.ternaId, row.docenteId, row.nombre, row.funcion, row.fecha, row.inicio, row.alumno, row.carrera]));
    const summary = book.addWorksheet('Resumen docentes');
    summary.addRow(['Código', 'Nombre', 'Participaciones', 'Tarifa HNL', 'Importe HNL']);
    const money = value => value === null ? 'PENDIENTE' : `${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
    data.resumen.forEach(row => summary.addRow([row.docenteId, row.nombre, row.participaciones, money(row.tarifaCentavos), money(row.importeCentavos)]));
    summary.addRow(['TOTAL ' + (data.indicadores.completo ? 'COMPLETO' : 'PARCIAL'), '', data.indicadores.participaciones, '', money(data.indicadores.totalCentavos)]);
    book.eachSheet(sheet => { sheet.getRow(1).font = { bold: true }; sheet.columns.forEach(column => { column.width = 24; }); });
    return { archivo: Buffer.from(await book.xlsx.writeBuffer()).toString('base64'), nombre: 'ternas-para-pago.xlsx', reporte: data };
}

module.exports = { cents, filters, report, excel };
