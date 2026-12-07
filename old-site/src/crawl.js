// Reads an old site, one address at a time, with a pause between requests: its robots file
// first (whose rules it keeps), then its sitemaps, then every page that the home page leads to
// by links, and every address the sitemaps list. Each address is kept with what it answered:
// a page with its words and links, a file with its type, a redirect with where it pointed.
//
// The site is one site on its two host names (with and without "www") and on any host the
// start address redirects to: a link to either is a link inside the site, and every address is
// kept as its path (with its query) on the host the home page settles on.
import crypto from 'node:crypto';
import { get as httpGet, sleep } from './http.js';
import { readPage, ownWords, squash } from './html.js';
import { parseRobots } from '../../check/scorecard.js';

// Tracking tags make no new page; any other query is kept, as a search engine keeps it.
const TRACKING = /^(utm_[a-z0-9_]+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi)$/i;
const NOT_PAGES = /\.(css|js|mjs|map|woff2?|ttf|otf|eot|ico)$/i;
// The other host name of a domain: with "www." or without it. An address on this machine has none.
const twin = (host) => (/^(localhost|\[?[0-9a-f:.]+\]?)(:\d+)?$/i.test(host) ? host : host.startsWith('www.') ? host.slice(4) : `www.${host}`);

export function crawlDelayOf(robotsText) {
  // Crawl-delay in the group for every crawler, read as seconds.
  let inStar = false;
  for (const raw of String(robotsText || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'user-agent') inStar = m[2].trim() === '*';
    else if (k === 'crawl-delay' && inStar && Number.isFinite(Number(m[2]))) return Number(m[2]);
  }
  return null;
}

// <loc> and <lastmod> of a sitemap or a sitemap index, read without a parser. Read forward
// only, each stretch once: an entry or a <loc> that never closes ends the reading, so a hostile
// sitemap costs no more than its length.
const findFrom = (text, re, from) => { re.lastIndex = from; return re.exec(text); };
const between = (body, name) => {
  const open = findFrom(body, new RegExp(`<${name}>`, 'gi'), 0);
  if (!open) return null;
  const close = findFrom(body, new RegExp(`</${name}\\s*>`, 'gi'), open.index + open[0].length);
  return close ? body.slice(open.index + open[0].length, close.index) : null;
};
export function readSitemap(xml) {
  const text = String(xml || '');
  const kind = /<sitemapindex[\s>]/i.test(text) ? 'index' : /<urlset[\s>]/i.test(text) ? 'urlset' : null;
  const entries = [];
  const start = /<(url|sitemap)(?=[\s>\/])/gi;
  for (let at = 0; ;) {
    const m = findFrom(text, start, at);
    if (!m) break;
    const gt = text.indexOf('>', m.index);
    if (gt === -1) break;
    const close = findFrom(text, new RegExp(`</${m[1]}\\s*>`, 'gi'), gt + 1);
    if (!close) break;
    const body = text.slice(gt + 1, close.index);
    at = close.index + close[0].length;
    const loc = between(body, 'loc');
    const lastmod = between(body, 'lastmod');
    if (loc != null) entries.push({ loc: loc.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').replace(/&amp;/g, '&').trim(), lastmod: lastmod != null && !lastmod.includes('<') ? lastmod.trim() : null });
  }
  return { kind, entries };
}

// keep(path, html): called with each page's HTML as it came, so that it can be read again later
// without asking the site a second time.
// What one page holds, as the crawl keeps it. keyOf turns a link into an address of the site, or
// null for one elsewhere. Used again on a kept page, so a reading needs no second request.
export function readInto(body, url, keyOf) {
  const p = readPage(body, url);
  const rec = {};
  rec.lang = p.lang;
  rec.title = p.title;
  rec.description = p.description;
  rec.canonical = p.canonical ? keyOf(p.canonical) || p.canonical : null;
  rec.noindex = /noindex/.test(p.robots);
  rec.meta = Object.fromEntries(Object.entries(p.meta).filter(([k]) => /^(og:|twitter:title|author|generator)/.test(k)));
  rec.headings = p.headings.slice(0, 60);
  rec.blocks = p.blocks.slice(0, 1500).map((b) => ({ ...b, text: b.text.slice(0, 2000) }));
  rec.jsonld = p.jsonld;
  rec.images = p.images.filter((im) => im.alt).slice(0, 80).map((im) => ({ alt: im.alt.slice(0, 200), src: im.src.slice(0, 300), zone: im.zone }));
  rec.forms = p.forms;
  rec.words = p.words;
  rec.feeds = p.feeds || [];
  const own = squash(ownWords(p)).toLowerCase();
  rec.hash = own.length > 40 ? crypto.createHash('sha1').update(own).digest('hex').slice(0, 16) : null;
  const internal = new Set();
  const outside = new Set();
  rec.links = [];
  for (const l of p.links) {
    if (/^(mailto|tel|sms|javascript|data):/i.test(l.href)) { rec.links.push({ href: l.href, text: l.text.slice(0, 200), zone: l.zone }); continue; }
    const k = keyOf(l.href, url);
    if (k) { internal.add(k); rec.links.push({ path: k, text: l.text.slice(0, 200), zone: l.zone }); }
    else if (/^https?:/i.test(l.href)) { outside.add(l.href); rec.links.push({ href: l.href, text: l.text.slice(0, 200), zone: l.zone }); }
  }
  rec.linksTo = [...internal];
  rec.outside = outside.size;
  return rec;
}

// An address of the site, as it is kept: path and sorted query on the site's own host.
export function keyMaker(hosts, origin) {
  const own = new Set(hosts);
  return (href, base = origin) => {
    let u;
    try { u = new URL(href, base); } catch { return null; }
    if (!/^https?:$/.test(u.protocol) || !own.has(u.host)) return null;
    u.hash = '';
    for (const k of [...new Set(u.searchParams.keys())]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    return u.pathname + (u.searchParams.size ? `?${u.searchParams.toString()}` : '');
  };
}

// Reads the kept pages of a crawl again, with this version of the reader, without asking the
// site for anything: page(path) gives a page's HTML as it came, or null.
export function rereadCrawl(crawl, page) {
  const keyOf = keyMaker([...crawl.site.hosts, ...(crawl.site.movedHosts || [])], crawl.site.origin);
  let n = 0;
  for (const rec of crawl.addresses) {
    const html = rec.status === 200 ? page(rec.path) : null;
    if (html == null) continue;
    Object.assign(rec, readInto(html, `${crawl.site.origin}${rec.path}`, keyOf));
    n += 1;
  }
  crawl.reread = { at: new Date().toISOString(), pages: n };
  return crawl;
}

// The start address is on the public web or on this machine (where the tests serve their
// invented site). A redirect from the public web to this machine, to a private name or to an
// address by number, or from https to plain http, is not followed: the reading stays where the
// start address put it. (A public name that leads to a private address is not looked up here.)
const LOCAL_NAME = /^(localhost|.+\.localhost|.+\.local|.+\.internal|.+\.lan|.+\.home\.arpa|[^.]+)$/i;
const byNumber = (host) => /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[');
const offPublic = (u) => byNumber(u.hostname) || LOCAL_NAME.test(u.hostname);
export function mayFollow(from, to, start) {
  return refusalOf(from, to, start) === null;
}
// Why a redirect is not followed, in words a report can show after "as", or null when it is followed.
export function refusalOf(from, to, start) {
  if (to.protocol !== 'https:' && to.protocol !== 'http:') return { code: 'not-web', why: `it points to a ${to.protocol.replace(/:$/, '')} address, not to a web page` };
  if (from.protocol === 'https:' && to.protocol !== 'https:') return { code: 'https-to-http', why: 'it leaves https for plain http' };
  if (to.username || to.password) return { code: 'credentials', why: 'its address carries a user name or password' };
  if (!offPublic(start) && offPublic(to)) return { code: 'off-public', why: 'it leaves the public web for a private name or an address by number' };
  return null;
}

// maxMs: the whole reading stops after this long, whatever is left, and says so (timedOut).
export async function crawlSite({ start, delayMs = 1000, maxPages = 3000, maxPerPath = 25, maxMs = 3 * 60 * 60 * 1000, fetcher = httpGet, log = () => {}, now = () => Date.now(), keep = null } = {}) {
  const startedAt = new Date(now()).toISOString();
  const t0 = now();
  let requests = 0;
  let lastRequestAt = 0;
  let delay = delayMs;
  const fetchOne = async (url, opts) => {
    const wait = lastRequestAt + delay - now();
    if (requests > 0 && wait > 0) await sleep(wait);
    requests += 1;
    lastRequestAt = now();
    return fetcher(url, opts);
  };

  // The home page settles the site's host: follow the start address's redirects on the
  // start host and its twin, and on nothing else. A first redirect to another domain is
  // followed too, so that a site that moved is read where it is now; but only the start host
  // and its twin are the old site's own (site.hosts). The other domain is kept apart
  // (site.movedHosts): a redirect can lead anywhere, another business's site included, so
  // nothing here makes it the client's.
  let home = new URL(start);
  const startUrl = new URL(start);
  const own = new Set([home.host, twin(home.host)]);
  const hosts = new Set(own); // every host the reading treats as the site, for its links and sitemaps
  const startChain = [];
  let refused = null; // a redirect of the start address that was not followed, and why
  const cached = new Map(); // the home page's answer, read once
  const HOPS = 6;
  for (let n = 0; ; n++) {
    const r = await fetchOne(home.href);
    if (r.status === 200) cached.set(home.href, r);
    if (r.status >= 300 && r.status < 400 && r.location) {
      let next;
      try { next = new URL(r.location, home); } catch { break; }
      const no = refusalOf(home, next, startUrl)
        || (!hosts.has(next.host) && n > 0 ? { code: 'new-host', why: 'it moves to yet another host name, and the reading follows a move to a new host only once' } : null)
        || (n >= HOPS ? { code: 'too-many', why: `it comes after ${HOPS} redirects already, the most the reading follows` } : null);
      if (no) { refused = { from: home.href, status: r.status, to: next.href.slice(0, 300), code: no.code, why: no.why }; break; }
      startChain.push({ from: home.href, status: r.status, to: next.href });
      hosts.add(next.host); hosts.add(twin(next.host));
      home = next;
      continue;
    }
    break;
  }
  const origin = home.origin;
  // The other host name's home page, once: whether it serves the site too, or sends to it.
  let twinHost = null;
  if (twin(home.host) !== home.host) {
    const other = new URL(home.href); other.host = twin(home.host);
    const o = await fetchOne(other.href);
    twinHost = { url: other.href, status: o.status ?? null, error: o.error || null, to: o.location ? new URL(o.location, other).href : null };
  }
  const moved = [...hosts].filter((h) => !own.has(h));
  const site = { start, home: home.href, origin, hosts: [...own], ...(moved.length ? { movedHosts: moved } : {}), startChain, twinHost, ...(refused ? { refused } : {}) };

  const keyOf = keyMaker(hosts, origin);
  const full = (path) => `${origin}${path}`;

  // robots and sitemaps
  const robotsRes = await fetchOne(`${origin}/robots.txt`, { readBody: () => true });
  const robotsText = robotsRes.status === 200 ? String(robotsRes.body || '') : '';
  const robots = parseRobots(robotsText);
  const crawlDelay = crawlDelayOf(robotsText);
  if (crawlDelay && crawlDelay * 1000 > delay) delay = Math.min(10000, crawlDelay * 1000);
  const allowed = (path) => robots.allowed(path.split('?')[0], 'OldSiteReader') && robots.allowed(path, 'OldSiteReader');
  const sitemap = { files: [], entries: [] };
  const mapQueue = (robots.sitemaps.length ? robots.sitemaps : [`${origin}/sitemap.xml`]).slice(0, 10);
  const mapsSeen = new Set();
  while (mapQueue.length && sitemap.files.length < 50) {
    const m = mapQueue.shift();
    let mu;
    try { mu = new URL(m, origin); } catch { continue; }
    if (!hosts.has(mu.host) || mapsSeen.has(mu.href)) continue;
    mapsSeen.add(mu.href);
    const r = await fetchOne(mu.href, { readBody: () => true, accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' });
    const x = r.status === 200 ? readSitemap(r.body) : { kind: null, entries: [] };
    sitemap.files.push({ url: mu.href, status: r.status ?? r.error, kind: x.kind, entries: x.entries.length });
    if (x.kind === 'index') mapQueue.push(...x.entries.map((e) => e.loc));
    else for (const e of x.entries) sitemap.entries.push(e);
  }

  const records = new Map(); // path -> record
  const queue = [];
  const perPath = new Map();
  const skipped = { robots: [], limit: [], offsite: 0, traps: [] };
  const enqueue = (path, how, from, depth) => {
    if (!path) return;
    const rec = records.get(path);
    if (rec) { if (!rec.found.includes(how)) rec.found.push(how); return; }
    if (path.length > 1500 || path.split('/').length > 14 || /(\/[^/]+)\1\1/.test(path.split('?')[0])) { skipped.traps.push(path); return; }
    const bare = path.split('?')[0];
    if (path.includes('?')) {
      const n = (perPath.get(bare) || 0) + 1;
      perPath.set(bare, n);
      if (n > maxPerPath) { skipped.limit.push(path); return; }
    }
    records.set(path, { path, found: [how], from: from || null, depth });
    if (!allowed(path)) { records.get(path).skipped = 'robots'; skipped.robots.push(path); return; }
    queue.push(path);
  };

  enqueue(keyOf(home.href), 'start', null, 0);
  for (const c of startChain) { const k = keyOf(c.from); if (k && !records.has(k)) records.set(k, { path: k, found: ['start'], depth: 0, status: c.status, redirect: { status: c.status, to: keyOf(c.to) || c.to } }); }
  for (const e of sitemap.entries) {
    const k = keyOf(e.loc);
    if (!k) { skipped.offsite += 1; continue; }
    enqueue(k, 'sitemap', null, null);
    const rec = records.get(k);
    if (rec && e.lastmod) rec.lastmod = e.lastmod;
  }

  let read = 0;
  let capped = false;
  let timedOut = false;
  while (queue.length) {
    if (read >= maxPages) { capped = true; break; }
    if (now() - t0 > maxMs) { timedOut = true; break; }
    // Breadth first by depth, so that a cap cuts the deepest pages first; sitemap entries no link reached come last.
    queue.sort((a, b) => (records.get(a).depth ?? 99) - (records.get(b).depth ?? 99));
    const path = queue.shift();
    const rec = records.get(path);
    if (NOT_PAGES.test(path.split('?')[0])) { rec.skipped = 'not a page'; continue; }
    const r = cached.get(full(path)) || await fetchOne(full(path));
    cached.delete(full(path));
    read += 1;
    if (read % 25 === 0) log(`${read} read, ${queue.length} waiting`);
    if (r.error && r.status == null) { rec.error = r.error; continue; }
    rec.status = r.status;
    rec.type = (r.type || '').split(';')[0] || null;
    rec.length = r.length;
    rec.ms = r.ms;
    if (r.status >= 300 && r.status < 400) {
      const to = r.location ? new URL(r.location, full(path)).href : null;
      const k = to ? keyOf(to) : null;
      rec.redirect = { status: r.status, to: k || to };
      if (k) enqueue(k, 'redirect', path, rec.depth);
      continue;
    }
    // The file a site writes for AI assistants is kept too, so that what it tells them can be read again.
    if (keep && path === '/llms.txt' && r.status === 200 && /^text\/plain/.test(rec.type || '') && r.body != null) keep(path, r.body);
    if (r.status !== 200 || !/html/.test(rec.type || '') || r.body == null) continue;
    if (keep) keep(path, r.body);
    Object.assign(rec, readInto(r.body, full(path), keyOf));
    for (const k of rec.linksTo) enqueue(k, 'link', path, (rec.depth ?? 0) + 1);
  }

  // What is left: addresses known but never asked for. Files that are no page would not be asked
  // for by any reading, so they are marked as such and not counted as left.
  for (const p of queue) if (NOT_PAGES.test(p.split('?')[0])) records.get(p).skipped = 'not a page';
  const unread = queue.filter((p) => !NOT_PAGES.test(p.split('?')[0])).length;

  const t1 = now();
  return {
    tool: 'old-site 0.1', startedAt, endedAt: new Date(t1).toISOString(), ms: t1 - t0, requests, delayMs: delay,
    site, robots: { status: robotsRes.status ?? robotsRes.error, text: robotsText.slice(0, 20000), sitemaps: robots.sitemaps, crawlDelay },
    sitemap: { files: sitemap.files, entries: sitemap.entries.length },
    maxPages, maxMs, capped, timedOut, unread, skipped: { robots: skipped.robots.length, robotsPaths: skipped.robots.slice(0, 200), limit: skipped.limit.length, offsite: skipped.offsite, traps: skipped.traps.length },
    addresses: [...records.values()],
  };
}
