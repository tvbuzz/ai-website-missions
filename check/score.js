// Scores one page in a real browser. The same function scores a page of a
// locally built site and a page of any live site, so the two can stand side by side.
import { validateGraph } from '../core/foundation/jsonld/validate.js';
import { headMisses, DESCRIPTION } from '../core/foundation/head-rules.js';
import { unmarked } from '../core/foundation/unconfirmed.js';
import { findLeaks, strings, markdownLeft } from '../core/foundation/leaks.js';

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
    // The head as plain facts, in the shape the build reads from the HTML (core/foundation/head-rules.js).
    head: {
      links: q('head link').map((el) => Object.fromEntries([...el.attributes].map((a) => [a.name.toLowerCase(), a.value]))),
      metas: q('head meta').map((el) => Object.fromEntries([...el.attributes].map((a) => [a.name.toLowerCase(), a.value]))),
      titles: q('head title').map((el) => el.textContent),
      styles: q('head style').length,
    },
    // Every word a visitor can meet: the text of the page, shown or held back, and the words in attributes.
    ...(() => {
      const copy = document.body.cloneNode(true);
      copy.querySelectorAll('script,style,noscript,template').forEach((el) => el.remove());
      const text = copy.textContent;
      copy.querySelectorAll('pre,code').forEach((el) => el.remove());
      const said = ['alt', 'title', 'aria-label', 'placeholder', 'value', 'content', 'data-success', 'data-error', 'label'];
      const attrs = q(said.map((a) => `[${a}]`).join(',')).flatMap((el) => said.map((a) => el.getAttribute(a)).filter(Boolean));
      return { words: [document.title, text, ...attrs].join('\n'), prose: copy.textContent.replace(/\s+/g, ' ') };
    })(),
    // Parts that are there and say nothing: a heading, link, button or list item with no words and no picture.
    empties: q('h1,h2,h3,h4,h5,h6,a[href],button,li,dt,dd,label,summary,figcaption,blockquote,p,title,ul,ol,dl,table,nav')
      .filter((el) => !el.closest('[hidden]') && !el.textContent.trim() && !el.getAttribute('aria-label') && !el.querySelector('img,svg,picture,input,textarea,select,video,audio'))
      .map((el) => `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ` class="${el.className}"` : ''}>`),
    duplicateIds: Object.entries(q('[id]').reduce((n, el) => { n[el.id] = (n[el.id] || 0) + 1; return n; }, {})).filter(([, n]) => n > 1).map(([id]) => id),
  };
};

// How long the scorer waits, past the settle, for the browser to report a largest paint.
const PAINT_WAIT = 5000;

// holdBack, where given, names requests that the page makes of the live site's own host
// while it is served from this machine: a form's full address there. They are not fetched,
// and not counted as an outside host; they are listed, as "METHOD address", in heldBack.
export async function scorePage(context, url, { settle = 400, holdBack = null } = {}) {
  const page = await context.newPage();
  const origin = new URL(url).origin;
  const first = [], third = new Set(), heldBack = [], consoleErrors = [];
  await page.addInitScript(OBSERVE);
  // Outside hosts are not fetched, for a local page and a live one alike; they are counted.
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('data:') || new URL(u).origin === origin) return route.continue();
    if (holdBack?.(new URL(u))) heldBack.push(`${route.request().method()} ${u}`);
    else third.add(new URL(u).host);
    return route.abort();
  });
  page.on('response', (r) => { if (new URL(r.url()).origin === origin) first.push(r); });
  page.on('console', (m) => { if (m.type() === 'error' && (!m.location().url || new URL(m.location().url, url).origin === origin)) consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  const response = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  await page.waitForTimeout(settle);
  // The browser hands the largest paint to the page's observer a moment after it paints, and on a
  // busy machine that moment can come after the settle. A fixed wait then reads "no largest paint"
  // on a page that painted. So wait for the report itself, for a bounded time: past it, none came.
  await page.waitForFunction(() => window.__m.lcp > 0, null, { timeout: PAINT_WAIT }).catch(() => {});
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
    heldBack,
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

// `head` says what this page's head should point at (see headMisses); `says` lists the
// program-words the page's own texts use, from the build's record.
// What a key, a token or the lead store's setting looks like in a served file. The word "authorization"
// alone is not one: a privacy page may use it.
export const SECRET_MARKS = /LEAD_STORE|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|["']authorization["']\s*:|\bauthorization\s*:\s*(?:bearer|basic)\b/i;

export function pageMisses(s, { expectCanonical, head, says = [] } = {}) {
  const m = [];
  if (head) m.push(...headMisses(s.head, head));
  const jsonWords = s.jsonld.flatMap((t) => { try { return strings(JSON.parse(t)); } catch { return []; } });
  for (const leak of findLeaks([s.words, ...jsonWords].join('\n'), says)) m.push(`shows "${leak.word}", which no text of the site holds (near "${leak.around}")`);
  const typed = markdownLeft(s.prose);
  if (typed) m.push(`shows Markdown as it was typed: ${typed.slice(0, 60)}`);
  if (s.empties.length) m.push(`${s.empties.length} empty part(s): ${[...new Set(s.empties)].slice(0, 4).join(', ')}`);
  if (s.duplicateIds.length) m.push(`the same id on more than one element: ${s.duplicateIds.slice(0, 4).join(', ')}`);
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
  // A draft's mark on an unconfirmed fact is no part of the description's own length.
  const described = unmarked(s.description || '').length;
  if (described < DESCRIPTION.min) m.push(`description missing or under ${DESCRIPTION.min} characters`);
  if (described > DESCRIPTION.max) m.push(`description is ${described} characters`);
  if (!head && expectCanonical !== undefined && s.canonical !== expectCanonical) m.push(`canonical is ${s.canonical}`);
  if (s.imagesNoSize) m.push(`${s.imagesNoSize} image(s) without a stated size`);
  if (s.imagesNoAlt) m.push(`${s.imagesNoAlt} image(s) without alt text`);
  if (!head && s.feeds < 2) m.push('feed links missing from the head');
  if (s.consoleErrors.length) m.push(`console: ${s.consoleErrors[0].slice(0, 120)}`);
  return m;
}

// Words only a program writes, in the files a feed reader or a crawler is given.
// `files` is { name: text }. A JSON file is read as its strings (a JSON null is not a leak);
// an XML file as its text, without tags. `said` lists the program-words the site's own texts use.
export function textLeaks(files, said = []) {
  const out = [];
  for (const [name, text] of Object.entries(files)) {
    let words = String(text ?? '');
    if (name.endsWith('.json')) { try { words = strings(JSON.parse(words)).join('\n'); } catch { /* scanned as it is */ } }
    words = words.replace(/<!\[CDATA\[|\]\]>/g, ' ').replace(/<[^>]*>/g, ' ');
    for (const leak of findLeaks(words, said)) out.push(`${name}: "${leak.word}" near "${leak.around}"`);
  }
  return out;
}
