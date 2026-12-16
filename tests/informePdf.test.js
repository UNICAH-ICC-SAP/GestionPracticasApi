'use strict';

const { execFileSync } = require('child_process');
const teacherPdf = require('../app/services/informeGestionDocentePdfService');
const { createPdfFixture } = require('./helpers/reportPdfFixture');

test('revisiones B01 conservan reproducción independiente y no reescriben la versión anterior', async () => {
    const { teacher, context } = await createPdfFixture();
    const old = { ...teacher, revisionFormato: 1 };
    const legacy = await require('../app/services/informeGestionDocentePdfV1').render(old, context);
    expect((await teacherPdf.render(old, context)).equals(legacy)).toBe(true);
    const current = await teacherPdf.render(teacher, context);
    expect(current.equals(legacy)).toBe(false); expect((await teacherPdf.render(old, context)).equals(legacy)).toBe(true);
    expect((await teacherPdf.render(teacher, context)).equals(current)).toBe(true);
});

test('PDF B02 pagina texto completo e imágenes PNG/WebP; conserva manifiesto PDF sin invadir encabezado/pie', () => {
    const script = `
    (async()=>{
      const fixture=await require('./tests/helpers/reportPdfFixture').createPdfFixture();
      const bytes=await require('./app/services/informeGestionClasePdfService').render(fixture.classroom,fixture.context);
      const fonts=require('path').join(require('path').dirname(require.resolve('pdfjs-dist/package.json')),'standard_fonts')+'/';
      const {PDFParse}=require('pdf-parse'); const reader=new PDFParse({data:bytes,standardFontDataUrl:fonts});
      const text=await reader.getText();await reader.destroy();
      const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');const pdf=await pdfjs.getDocument({data:new Uint8Array(bytes),standardFontDataUrl:fonts}).promise;
      const bounds=[];
      for(let index=1;index<=pdf.numPages;index++){
        const page=await pdf.getPage(index);const content=await page.getTextContent();
        const body=content.items.filter(item=>item.str&&item.str.trim()&&!/Universidad|Nuestra Se|Campus Santiago|^INFORME DE|^PROPUESTA|^P.gina/.test(item.str));
        const header=content.items.find(item=>/^Universidad/.test(item.str));
        bounds.push({min:Math.min(...body.map(item=>item.transform[5])),max:Math.max(...body.map(item=>item.transform[5])),headerY:header?.transform[5]});
      }
      await pdf.destroy();console.log(JSON.stringify({pages:text.pages.length,text:text.text,bounds}));
    })().catch(error=>{console.error(error);process.exitCode=1;});`;
    const result = JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 1024 * 1024 }));
    expect(result.pages).toBeGreaterThan(2);
    for (const marker of ['OBJETIVO-INICIO', 'OBJETIVO-FINAL', 'Investigación, Vinculación, Extensión', 'evidencia-2.webp', 'evidencia-3.pdf', 'Sus páginas no se importan', '2030-06-15']) expect(result.text).toContain(marker);
    for (const page of result.bounds) { expect(page.min).toBeGreaterThanOrEqual(75); expect(page.max).toBeLessThanOrEqual(640); expect(page.headerY).toBeGreaterThan(700); }
}, 30000);
