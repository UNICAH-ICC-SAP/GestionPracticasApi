'use strict';

const layout = require('./informePdfLayout');
const { validate } = require('./informeGestionDocenteRules');

async function render(report, context) {
    validate(report);
    const pdf = layout.create(report, 'INFORME DE GESTIÓN DOCENTE');
    try {
        pdf.table(layout.identification(report, context)); pdf.heading('RESULTADOS ACADÉMICOS');
        pdf.table([['Indicador', 'Resultado'], ['Cantidad total de alumnos', report.totalAlumnos], ['Alumnos aprobados', report.aprobados],
            ['Alumnos reprobados', report.reprobados], ['Alumnos que abandonaron', report.abandonos],
            ['Índice promedio de asistencia', `${report.indicePromedioAsistencia}%`], ['Cumplimiento del itinerario pastoral', `${report.cumplimientoItinerarioPastoral}%`]]);
        pdf.paragraph('Índice de asistencia', 'Promedio de marcas de asistencia por alumno dividido entre el total de horas de clase del período, expresado porcentualmente.');
        pdf.table([['Nombre del docente', report.docenteNombre], ['Fecha de entrega / versión', `${report.fechaPdf} / ${context.numero}`]]);
        return await pdf.finish();
    } catch (error) { pdf.doc.destroy(); pdf.completed.catch(() => {}); throw error; }
}

module.exports = { render };
