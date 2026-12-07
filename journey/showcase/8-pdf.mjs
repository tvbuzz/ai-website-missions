// Step 8: the same page as a PDF beside it, for a viewer that draws no HTML. Each picture is
// shown whole, scaled to fit, and the scrolling frames open out on paper.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, OUT } from './lib.js';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(path.join(OUT, 'index.html')).href);
  await page.addStyleTag({ content: '@media print{nav,.next,.keys{display:none!important}.frame{max-height:none!important;overflow:visible!important;box-shadow:none}header{padding:30px 24px}} .frame img{max-height:2600px;object-fit:contain;object-position:top}' });
  await page.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => null))); });
  await page.pdf({ path: path.join(OUT, 'journey.pdf'), format: 'A4', printBackground: true, margin: { top: '10mm', bottom: '10mm', left: '8mm', right: '8mm' } });
  console.log('  pdf: journey.pdf');
} finally { await browser.close(); }
