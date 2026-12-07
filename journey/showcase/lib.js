// What every step of the showcase shares: where the pictures go, the browser, and a picture of
// one screen at a desktop's width. Nothing here reaches past this machine.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.join(here, '..', '..');
export const OUT = process.env.SHOWCASE_OUT || path.join(root, 'dist', 'journey-showcase');
export const WORK = process.env.SHOWCASE_WORK || path.join(root, 'dist', 'journey-showcase-work');
export const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

const require = createRequire(path.join(root, 'package.json'));
export const { chromium } = require('playwright');

// The record of what each step showed: one entry a picture, with what it is and how it was made.
const RECORD = path.join(OUT, 'shots.json');
// What the record keeps of an address: its path, with no query and no long token in it, since a
// sign-in, review or upload address carries a one-time key.
export const cleanUrl = (u) => { try { const x = new URL(u); return x.protocol === 'about:' ? u : x.pathname.split('/').map((seg) => (/^[A-Za-z0-9_.~-]{16,}$/.test(seg) || /^(bc|lg|rv|up)[_-]/.test(seg) ? '••••' : seg)).join('/'); } catch { return ''; } };
export function record(entry) {
  const all = fs.existsSync(RECORD) ? JSON.parse(fs.readFileSync(RECORD, 'utf8')) : {};
  all[entry.file] = { ...entry, url: cleanUrl(entry.url) };
  fs.writeFileSync(RECORD, `${JSON.stringify(all, null, 2)}\n`);
}

export async function openBrowser({ width = 1280, height = 800 } = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  // Nothing leaves this machine: any request for another host is refused in the browser too.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  return { browser, context, page, problems };
}

// One picture: the screen as a person sees it, or the whole page down to `maxHeight`.
// `stretch`: for a whole-page picture of a page with frames, the window is made as tall as the
// picture first. Chromium leaves a frame outside the window undrawn, so a whole-page picture
// otherwise shows the lower frames as white boxes.
export async function shot(page, file, { full = false, maxHeight = 2600, how = '', step = '', stretch = false } = {}) {
  const target = path.join(SHOTS, file);
  if (full) {
    // A bar that stays on screen as one scrolls would be drawn half-way down a picture of the
    // whole page: for that picture it stays at its place at the top.
    // Set on the element itself: a page whose security policy refuses a style tag still takes it.
    await page.evaluate(() => { for (const e of document.querySelectorAll('.bar, .draft-strip__mark')) e.style.setProperty('position', 'static', 'important'); window.scrollTo(0, 0); });
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    const size = page.viewportSize();
    const w = size.width;
    if (stretch) {
      await page.setViewportSize({ width: w, height: Math.min(h, maxHeight) });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: target, clip: { x: 0, y: 0, width: w, height: Math.min(h, maxHeight) } });
      await page.setViewportSize(size);
    } else await page.screenshot({ path: target, fullPage: true, clip: { x: 0, y: 0, width: w, height: Math.min(h, maxHeight) } });
  } else await page.screenshot({ path: target });
  record({ file, step, url: page.url().replace(/#.*$/, ''), how, at: new Date().toISOString() });
  console.log(`  picture: ${file}`);
}

// A fetch-style handler served on this machine, as the platform would hand requests to a Worker.
export async function serveHandler(handle, { ip = '203.0.113.7', port = 0 } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      headers.set('cf-connecting-ip', ip);
      const answer = await handle(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }));
      const out = {};
      answer.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
      const cookies = answer.headers.getSetCookie ? answer.headers.getSetCookie() : [];
      if (cookies.length) out['set-cookie'] = cookies;
      res.writeHead(answer.status, out);
      res.end(Buffer.from(await answer.arrayBuffer()));
    } catch (e) { res.writeHead(500, { 'content-type': 'text/plain' }).end(String(e?.stack || e)); }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`); };
export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
