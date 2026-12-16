'use strict';

const layout = require('./informePdfLayout');
const { validate, CATEGORIES } = require('./informeGestionClaseRules');

async function render(report, context) {
    validate(report);
    if (report.revisionFormato !== 1) throw new Error('Revisión PDF por clase no compatible.');
    const pdf = layout.create(report, 'INFORME DE GESTIÓN DOCENTE ACTIVIDADES DE CLASE');
    try {
        pdf.table(layout.identification(report, context));
        pdf.paragraph('NOMBRE DE LA ACTIVIDAD', report.nombreActividad);
        pdf.table([['Tipo de actividad académica', CATEGORIES.filter(field => report[field]).map(field => ({ investigacion: 'Investigación', vinculacion: 'Vinculación', extension: 'Extensión' })[field]).join(', ')], ['Valor asignado a la actividad (puntaje)', report.puntaje]]);
        for (const [title, field] of [['OBJETIVO GENERAL', 'objetivoGeneral'], ['PRESUPUESTO ACTIVIDAD', 'presupuesto'],
            ['DESCRIPCIÓN DE LA ACTIVIDAD', 'descripcionActividad'], ['RESULTADOS OBTENIDOS', 'resultadosObtenidos'], ['OBSERVACIONES', 'observacionesInforme']]) pdf.paragraph(title, report[field]);
        pdf.heading('EVIDENCIA');
        for (const evidence of context.evidencias || []) {
            pdf.paragraph(`Evidencia ${evidence.orden}`, `${evidence.nombre}\n${evidence.mime} — ${evidence.tamano} bytes\nReferencia: ${evidence.evidenciaId}\nSHA-256: ${evidence.sha256}`);
            if (evidence.mime.startsWith('image/')) await pdf.image(evidence.bytes, evidence.mime);
            else pdf.paragraph('Archivo PDF adjunto', 'El PDF original se conserva como evidencia accesible mediante Ver o Descargar en los detalles de esta versión. Sus páginas no se importan en este informe.');
        }
        pdf.table([['Nombre del docente', report.docenteNombre], ['Fecha de entrega / versión', `${report.fechaPdf} / ${context.numero}`]]);
        return await pdf.finish();
    } catch (error) { pdf.doc.destroy(); pdf.completed.catch(() => {}); throw error; }
}

module.exports = { render };
