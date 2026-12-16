'use strict';

const crypto = require('crypto');

async function createPdfFixture() {
    const { createCanvas } = require('@napi-rs/canvas');
    const canvas = createCanvas(720, 360), drawing = canvas.getContext('2d');
    drawing.fillStyle = '#183979'; drawing.fillRect(0, 0, 720, 360); drawing.fillStyle = '#fff'; drawing.font = '28px sans-serif';
    drawing.fillText('Evidencia sintética - sin datos personales', 32, 170);
    const PDFDocument = require('pdfkit');
    const original = await new Promise((resolve, reject) => {
        const doc = new PDFDocument({ info: { CreationDate: new Date('2030-06-15T15:00:00Z'), ModDate: new Date('2030-06-15T15:00:00Z') } }), chunks = [];
        doc.on('data', bytes => chunks.push(bytes)); doc.on('error', reject); doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.text('Evidencia PDF sintética. Se conserva el archivo original.'); doc.end();
    });
    const files = [[canvas.toBuffer('image/png'), 'image/png', 'png'], [canvas.toBuffer('image/webp'), 'image/webp', 'webp'], [original, 'application/pdf', 'pdf']];
    const evidencias = files.map(([bytes, mime, extension], index) => ({ bytes, mime, orden: index + 1, nombre: `evidencia-${index + 1}.${extension}`,
        tamano: bytes.length, evidenciaId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
    const teacher = { creadaEn: new Date('2030-06-15T15:00:00Z'), revisionFormato: 2, docenteNombre: 'Docente Sintético', claseCodigo: 'C-SYN', claseNombre: 'Clase de Ejemplo',
        facultadNombre: 'Facultad de Ejemplo', seccion: 'A', anio: 2030, fechaPdf: '2030-06-15', totalAlumnos: 30, aprobados: 25, reprobados: 3, abandonos: 2,
        indicePromedioAsistencia: 96.7, cumplimientoItinerarioPastoral: 90 };
    const classroom = { ...teacher, revisionFormato: 1, nombreActividad: 'Actividad académica sintética', investigacion: true, vinculacion: true, extension: true, puntaje: 12.345,
        objetivoGeneral: 'OBJETIVO-INICIO\n' + ('Texto extenso con acentos: árbol, investigación y vinculación.\n').repeat(65) + 'OBJETIVO-FINAL',
        presupuesto: 'Sin costo. Declaración explícita del docente.', descripcionActividad: ('Descripción detallada de la actividad académica.\n').repeat(25),
        resultadosObtenidos: 'Resultados de ejemplo, sin datos institucionales.', observacionesInforme: 'Observaciones de contenido; independientes del proceso de revisión.' };
    return { teacher, classroom, context: { periodo: 'II-2030', numero: 1, evidencias } };
}

module.exports = { createPdfFixture };
