// Step 8: the same page as a PDF beside it, for a viewer that draws no HTML. Each picture is
// shown whole, scaled to fit, and the scrolling frames open out on paper.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, OUT } from './lib.js';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(path.join(OUT, 'index.html')).href);
  // Each screen keeps to one sheet: its picture is scaled to fit beside its number and caption,
  // so no sheet is left blank or holds a caption alone.
  await page.addStyleTag({ content: '@media print{nav,.next,.keys{display:none!important}.frame{max-height:none!important;overflow:visible!important;box-shadow:none;border:0;background:none}header{padding:30px 24px}.screen{break-inside:avoid;page-break-inside:avoid;margin:0 0 14px}.chapter h2,.chapter blockquote,.chapter .lead{break-after:avoid;page-break-after:avoid}.frame img{width:auto!important;max-width:100%;max-height:228mm;margin:0 auto;border:1px solid #dfe3e8}.notes{break-inside:avoid;page-break-inside:avoid}}' });
  await page.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => null))); });
  await page.pdf({ path: path.join(OUT, 'journey.pdf'), format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '8mm', right: '8mm' } });
  console.log('  pdf: journey.pdf');
} finally { await browser.close(); }
