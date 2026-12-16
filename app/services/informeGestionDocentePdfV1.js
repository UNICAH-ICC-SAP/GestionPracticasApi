'use strict';

const PDFDocument = require('pdfkit');
const path = require('path');
const { validate } = require('./informeGestionDocenteRules');

function render(report, { periodo, numero, propuesta = true }) {
    validate(report);
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'letter', margin: 48, bufferPages: true,
            info: { Title: 'Informe de Gestión Docente', Author: report.docenteNombre,
                CreationDate: new Date(report.creadaEn), ModDate: new Date(report.creadaEn) } });
        const buffers = [];
        doc.on('data', buffer => buffers.push(buffer));
        doc.on('error', reject);
        doc.on('end', () => resolve(Buffer.concat(buffers)));
        try {
            doc.image(path.join(__dirname, '../assets/unicah.png'), 48, 42, { width: 70 });
            doc.font('Helvetica-Bold').fillColor('#183979').fontSize(14)
                .text('Universidad Católica de Honduras', 128, 48, { width: 436, align: 'center' });
            doc.fontSize(11).text('Nuestra Señora Reina de la Paz', { align: 'center' });
            doc.fontSize(10).text('Campus Santiago Apóstol', { align: 'center' });
            doc.fontSize(15).text('INFORME DE GESTIÓN DOCENTE', 48, 130, { width: 516, align: 'center' });
            if (propuesta) doc.fontSize(9).fillColor('#6c757d')
                .text('PROPUESTA — PENDIENTE DE APROBACIÓN VISUAL', { align: 'center' });
            doc.moveDown();
            const field = (label, value) => {
                doc.font('Helvetica-Bold').fontSize(10).fillColor('#183979').text(label, 48, doc.y, { width: 516 });
                doc.font('Helvetica').fillColor('#212529').text(String(value), { width: 516 });
                doc.moveDown(0.7);
            };
            field('Docente identificado', report.docenteNombre);
            field('Clase impartida / código', `${report.claseNombre} / ${report.claseCodigo}`);
            field('Facultad / sección', `${report.facultadNombre} / ${report.seccion}`);
            field('Período académico / año', `${periodo} / ${report.anio}`);
            const indicators = [
                ['Cantidad total de alumnos', report.totalAlumnos],
                ['Número de alumnos aprobados', report.aprobados],
                ['Número de alumnos reprobados', report.reprobados],
                ['Número de alumnos que abandonaron la clase durante el período', report.abandonos],
                ['Índice promedio de asistencia', `${report.indicePromedioAsistencia}%`],
                ['Cumplimiento del itinerario pastoral en este período', `${report.cumplimientoItinerarioPastoral}%`]
            ];
            for (const [label, value] of indicators) {
                if (doc.y > 650) doc.addPage();
                field(label, value);
            }
            if (doc.y > 610) doc.addPage();
            doc.fontSize(9).fillColor('#495057').text('Índice de asistencia: promedio de marcas de asistencia por alumno / total de horas clase en el período, expresado porcentualmente.');
            doc.moveDown();
            field('Nombre del docente', report.docenteNombre);
            field('Fecha de entrega / versión', `${report.fechaPdf} / ${numero}`);
            const range = doc.bufferedPageRange();
            for (let page = 0; page < range.count; page++) {
                doc.switchToPage(page);
                doc.font('Helvetica').fontSize(8).fillColor('#495057')
                    .text(`Página ${page + 1} de ${range.count}`, 48, 731, { width: 516, align: 'center', lineBreak: false });
            }
            doc.end();
        } catch (error) { doc.destroy(); reject(error); }
    });
}

module.exports = { render };
