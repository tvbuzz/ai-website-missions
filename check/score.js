// Scores one page in a real browser. The same function scores a page of a
// locally built site and a page of any live site, so the two can stand side by side.
import { validateGraph } from '../core/foundation/jsonld/validate.js';

// Runs in the page before anything else: records paints and layout shifts.
const OBSERVE = () => {
  window.__m = { lcp: 0, lcpTag: '', lcpLazy: false, cls: 0, fcp: 0 };
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) { window.__m.lcp = e.startTime; window.__m.lcpTag = e.element ? e.element.tagName.toLowerCase() : ''; window.__m.lcpLazy = Boolean(e.element && e.element.loading === 'lazy'); } }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') window.__m.fcp = e.startTime; }).observe({ type: 'paint', buffered: true });
  } catch { /* an old browser: the numbers stay 0 */ }
};

const READ = () => {
  const q = (s) => [...document.querySelectorAll(s)];
  const attr = (s, a) => document.querySelector(s)?.getAttribute(a) ?? null;
  const blocking = performance.getEntriesByType('resource').filter((e) => e.renderBlockingStatus === 'blocking');
  const srcset = q('img[srcset]').flatMap((i) => i.getAttribute('srcset').split(',').map((p) => p.trim().split(/\s+/)[0]));
  return {
    metrics: window.__m,
    title: document.title,
    description: attr('meta[name="description"]', 'content'),
    canonical: attr('link[rel="canonical"]', 'href'),
    lang: document.documentElement.getAttribute('lang'),
    robots: attr('meta[name="robots"]', 'content'),
    h1: q('h1').length,
    main: q('main').length,
    skip: Boolean(document.querySelector('a[href="#main"]') && document.getElementById('main')),
    elements: q('*').length,
    imagesNoSize: q('img').filter((i) => !i.getAttribute('width') || !i.getAttribute('height')).length,
    imagesNoAlt: q('img').filter((i) => !i.hasAttribute('alt')).length,
    images: q('img').length,
    blockingScripts: blocking.filter((e) => e.initiatorType === 'script').length,
    blockingStyles: blocking.filter((e) => e.initiatorType !== 'script').length,
    syncScripts: q('script[src]').filter((s) => !s.defer && !s.async && s.type !== 'module').map((s) => s.src),
    inlineScripts: q('script:not([src])').filter((s) => !/json/.test(s.type)).length,
    jsonld: q('script[type="application/ld+json"]').map((s) => s.textContent),
    links: q('a[href]').map((a) => a.getAttribute('href')),
    resources: [...q('img[src]').map((i) => i.getAttribute('src')), ...srcset, ...q('link[href]').map((l) => l.getAttribute('href')), ...q('script[src]').map((s) => s.getAttribute('src')),
      ...q('meta[property="og:image"],meta[name="twitter:image"]').map((m) => m.getAttribute('content'))],
    ogImage: attr('meta[property="og:image"]', 'content'),
    feeds: q('link[rel="alternate"][type*="rss"],link[rel="alternate"][type*="feed+json"]').length,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
  };
};

export async function scorePage(context, url, { settle = 400 } = {}) {
  const page = await context.newPage();
  const origin = new URL(url).origin;
  const first = [], third = new Set(), consoleErrors = [];
  await page.addInitScript(OBSERVE);
  // Outside hosts are not fetched, for a local page and a live one alike; they are counted.
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('data:') || new URL(u).origin === origin) return route.continue();
    third.add(new URL(u).host);
    return route.abort();
  });
  page.on('response', (r) => { if (new URL(r.url()).origin === origin) first.push(r); });
  page.on('console', (m) => { if (m.type() === 'error' && (!m.location().url || new URL(m.location().url, url).origin === origin)) consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  const response = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  await page.waitForTimeout(settle);
  const data = await page.evaluate(READ);
  const sizes = await response.request().sizes().catch(() => null);
  let decoded = 0;
  for (const r of first) decoded += (await r.body().catch(() => Buffer.alloc(0))).length;
  const rawHtml = (await response.body().catch(() => Buffer.alloc(0))).length;
  await page.close();

  const schemaProblems = [];
  let nodes = 0;
  if (!data.jsonld.length) schemaProblems.push('no schema block');
  for (const text of data.jsonld) {
    let doc;
    try { doc = JSON.parse(text); } catch { schemaProblems.push('schema is not valid JSON'); continue; }
    if (Array.isArray(doc?.['@graph'])) { nodes += doc['@graph'].length; schemaProblems.push(...validateGraph(doc)); } else { nodes += 1; schemaProblems.push('schema is not one graph of linked nodes'); }
  }

  return {
    url, status: response.status(),
    headers: response.headers(),
    htmlCompressed: sizes?.responseBodySize ?? null,
    encoding: response.headers()['content-encoding'] || 'none',
    htmlRaw: rawHtml,
    firstPartyRequests: first.length,
    firstPartyBytes: decoded,
    thirdPartyHosts: [...third],
    lcp: Math.round(data.metrics.lcp), lcpTag: data.metrics.lcpTag, lcpLazy: data.metrics.lcpLazy, fcp: Math.round(data.metrics.fcp), cls: Number(data.metrics.cls.toFixed(4)),
    schemaBlocks: data.jsonld.length, schemaNodes: nodes, schemaProblems,
    consoleErrors,
    ...data,
  };
}

// What every page must reach. The numbers are the reference site's, from knowledge/shared-core.md.
export const TARGETS = {
  htmlCompressed: { max: 25 * 1024, label: 'Compressed HTML under 25 KB' },
  firstPartyRequests: { max: 7, label: 'At most 7 first-party requests' },
  lcp: { max: 1000, label: 'Largest paint within 1 second (local)' },
  cls: { max: 0.01, label: 'Layout shift at most 0.01' },
};

export function pageMisses(s, { expectCanonical } = {}) {
  const m = [];
  if (s.htmlCompressed == null || s.htmlCompressed > TARGETS.htmlCompressed.max) m.push(`compressed HTML is ${s.htmlCompressed == null ? 'unknown' : `${(s.htmlCompressed / 1024).toFixed(1)} KB`}`);
  if (s.firstPartyRequests > TARGETS.firstPartyRequests.max) m.push(`${s.firstPartyRequests} first-party requests`);
  if (s.syncScripts.length || s.blockingScripts) m.push(`${Math.max(s.syncScripts.length, s.blockingScripts)} render-blocking script(s)`);
  if (s.inlineScripts) m.push(`${s.inlineScripts} inline script(s)`);
  if (s.lcp > TARGETS.lcp.max) m.push(`largest paint at ${s.lcp} ms`);
  if (!s.lcp) m.push('no largest paint was recorded');
  if (s.lcpLazy) m.push('the largest paint is an image that is told to wait (lazy)');
  if (s.cls > TARGETS.cls.max) m.push(`layout shift ${s.cls}`);
  if (s.schemaProblems.length) m.push(`schema: ${s.schemaProblems.slice(0, 3).join('; ')}`);
  if (s.schemaBlocks !== 1) m.push(`${s.schemaBlocks} schema blocks`);
  if (s.h1 !== 1) m.push(`${s.h1} h1 headings`);
  if (s.main !== 1) m.push('no single main landmark');
  if (!s.skip) m.push('no skip link');
  if (!s.lang) m.push('no language');
  if (!s.title) m.push('no title');
  if (!s.description || s.description.length < 50) m.push('description missing or under 50 characters');
  if (s.description && s.description.length > 170) m.push(`description is ${s.description.length} characters`);
  if (expectCanonical !== undefined && s.canonical !== expectCanonical) m.push(`canonical is ${s.canonical}`);
  if (s.imagesNoSize) m.push(`${s.imagesNoSize} image(s) without a stated size`);
  if (s.imagesNoAlt) m.push(`${s.imagesNoAlt} image(s) without alt text`);
  if (s.feeds < 2) m.push('feed links missing from the head');
  if (s.consoleErrors.length) m.push(`console: ${s.consoleErrors[0].slice(0, 120)}`);
  return m;
}
