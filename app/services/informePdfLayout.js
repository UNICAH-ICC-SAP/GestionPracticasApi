'use strict';

const PDFDocument = require('pdfkit');
const path = require('path');

function create(report, title) {
    const doc = new PDFDocument({ size: 'letter', margin: 48, bufferPages: true,
        info: { Title: title, Author: report.docenteNombre, CreationDate: new Date(report.creadaEn), ModDate: new Date(report.creadaEn) } });
    const chunks = [];
    const completed = new Promise((resolve, reject) => { doc.on('data', value => chunks.push(value)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
    const header = () => {
        doc.image(path.join(__dirname, '../assets/unicah.png'), 48, 40, { width: 65 });
        doc.font('Helvetica-Bold').fillColor('#183979').fontSize(12).text('Universidad Católica de Honduras', 122, 48, { width: 442, align: 'center' });
        doc.fontSize(10).text('Nuestra Señora Reina de la Paz', { align: 'center' }).text('Campus Santiago Apóstol', { align: 'center' });
        doc.fontSize(12).text(title, 48, 122, { width: 516, align: 'center' });
        doc.font('Helvetica').fontSize(8).fillColor('#495057').text('PROPUESTA — PENDIENTE DE APROBACIÓN VISUAL', { align: 'center' });
        doc.y += 16; doc.x = 48; doc.font('Helvetica').fontSize(10).fillColor('#212529');
    };
    header();
    function nextPage() { doc.addPage(); header(); }
    function space(height) { if (doc.y + height > 710) nextPage(); }
    function heading(title) { space(40); doc.font('Helvetica-Bold').fontSize(11).fillColor('#183979').text(title, 48, doc.y, { width: 516 }); doc.moveDown(0.6); }
    function table(rows, widths = [205, 311]) {
        for (const [label, raw] of rows) {
            const values = [label, String(raw)]; doc.font('Helvetica').fontSize(10);
            const height = Math.max(...values.map((value, index) => doc.heightOfString(value, { width: widths[index] - 16 }))) + 16;
            space(height); const top = doc.y;
            let left = 48;
            for (let index = 0; index < values.length; index++) {
                doc.save().strokeColor('#adb5bd').lineWidth(0.5).rect(left, top, widths[index], height).stroke().restore();
                doc.font(index === 0 ? 'Helvetica-Bold' : 'Helvetica').fillColor('#212529').text(values[index], left + 8, top + 8, { width: widths[index] - 16 });
                left += widths[index];
            }
            doc.y = top + height; doc.x = 48;
        }
        doc.y += 14;
    }
    function paragraph(title, text) {
        heading(title);
        let remaining = text || 'Sin observaciones.';
        const options = { width: 516, lineGap: 3 };
        while (remaining.length) {
            space(24); doc.font('Helvetica').fontSize(10).fillColor('#212529');
            const available = 710 - doc.y;
            let low = 1, high = remaining.length, length = 0;
            while (low <= high) {
                const middle = Math.floor((low + high) / 2);
                if (doc.heightOfString(remaining.slice(0, middle), options) <= available) { length = middle; low = middle + 1; }
                else high = middle - 1;
            }
            if (!length) { nextPage(); continue; }
            if (length < remaining.length) {
                const boundary = Math.max(remaining.lastIndexOf('\n', length - 1), remaining.lastIndexOf(' ', length - 1));
                if (boundary > 0) length = boundary + 1;
                if (/^[\uDC00-\uDFFF]$/.test(remaining[length])) length--;
            }
            doc.text(remaining.slice(0, length), 48, doc.y, options);
            remaining = remaining.slice(length);
            if (remaining.length) nextPage();
        }
        doc.moveDown();
    }
    async function image(bytes, mime) {
        let rendered = bytes;
        if (mime === 'image/webp') {
            // Se reutiliza la dependencia ya instalada de pdf-parse, sin instalar paquetes.
            const { createRequire } = require('module');
            const { createCanvas, loadImage } = createRequire(require.resolve('pdf-parse'))('@napi-rs/canvas');
            const source = await loadImage(bytes), canvas = createCanvas(source.width, source.height);
            canvas.getContext('2d').drawImage(source, 0, 0); rendered = canvas.toBuffer('image/png');
        }
        const picture = doc.openImage(rendered), scale = Math.min(516 / picture.width, 390 / picture.height, 1);
        const height = picture.height * scale; space(height + 14);
        const y = doc.y; doc.image(picture, 48, y, { width: picture.width * scale }); doc.y = y + height + 14; doc.x = 48;
    }
    function finish() {
        const pages = doc.bufferedPageRange();
        for (let page = 0; page < pages.count; page++) {
            doc.switchToPage(page); doc.font('Helvetica').fontSize(8).fillColor('#495057').text(`Página ${page + 1} de ${pages.count}`, 48, 731, { width: 516, align: 'center', lineBreak: false });
        }
        doc.end(); return completed;
    }
    return { doc, completed, heading, table, paragraph, image, finish };
}

const identification = (report, context) => [['Docente', report.docenteNombre], ['Clase', report.claseNombre], ['Código', report.claseCodigo],
    ['Facultad', report.facultadNombre], ['Sección', report.seccion], ['Período académico / año', `${context.periodo} / ${report.anio}`]];
module.exports = { create, identification };
