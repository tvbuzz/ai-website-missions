// Every address of the old site, sent to a page of the new one with a permanent redirect, so
// that what search engines and other sites knew of the old address carries over to the new.
//
// An address is taken to its old page first: through the old site's own redirects, its canonical
// links and copies of the same words at another address. That page is then matched to a page of
// the new site by what it is (the home page, about, contact, an article, a service, a listing,
// the feed) and by its title and address. What has no page of its own goes to the nearest
// section that has one, else to the home page. What was dead on the old site, or only a tool
// (a search, a login, a print view), gets no rule: the new site's 404 page answers it.
//
// The rules are for a static host's redirect file (_redirects), as the go-live build serves it
// from a Worker's static assets. That file matches the path alone, never the query string, so
// addresses that differ only after "?" share one rule; the map says which of them lands
// somewhere less precise because of it. It can send no 410 ("gone for good"): an address with
// no rule gets the 404 page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { squash } from './html.js';

// What the site's settings accept for a redirect's target (core/schema/site.schema.json).
// What an old address may be as a rule's source: in the redirect file "*" matches any path and
// ":name" any part of one, so an old address that holds either would send far more than itself
// ("/* / 301" sends every address, the home page too, round and round).
const FROM_PLAIN = /^\/[A-Za-z0-9/_.~%-]*$/;
const TO_OK = /^(\/(?!\/)|https:\/\/)[A-Za-z0-9/_.~:%?#=&@+-]*$/;
// Cloudflare's limits for _redirects in a Worker's static assets.
export const LIMITS = { static: 2000, dynamic: 100, line: 1000 };

const STOP = new Set('a an and the of for to in on at by with your our you we is are be how what why when page home news blog article articles post posts index html htm php asp aspx jsp cfm'.split(' '));
const tokens = (s) => squash(String(s || '').toLowerCase().replace(/%[0-9a-f]{2}/gi, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ')).split(' ').filter((w) => w && !STOP.has(w) && !/^\d{1,2}$/.test(w));
function likeness(a, b) {
  const A = new Set(tokens(a)), B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w) || [...B].some((x) => x.length > 4 && w.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))) n += 1;
  return n / Math.max(A.size, B.size);
}
const bare = (key) => key.split('?')[0];
const lastSegment = (p) => bare(p).replace(/\/$/, '').split('/').pop().replace(/\.[a-z0-9]{2,5}$/i, '');
const isDir = (p) => bare(p).endsWith('/');

// ---- the new site ---------------------------------------------------------------------------------

// The new site, built: a built folder as it is, or a site folder built here into a temporary
// folder as a draft (so that facts still to be confirmed do not stop it). Nothing is published.
export async function readNewSite(dir) {
  let built = path.resolve(dir);
  let madeHere = false;
  if (!fs.existsSync(path.join(built, 'public', 'index.html'))) {
    if (!fs.existsSync(path.join(built, 'brief.json'))) throw new Error(`${dir} is neither a built site (public/index.html) nor a site folder (brief.json).`);
    const { buildSite } = await import('../../core/build.js');
    const out = path.join(os.tmpdir(), `old-site-new-${process.pid}-${Date.now()}`);
    await buildSite({ siteDir: built, outDir: out, draft: true, quiet: true });
    built = out;
    madeHere = true;
  }
  const record = JSON.parse(fs.readFileSync(path.join(built, 'build.json'), 'utf8'));
  const pub = path.join(built, 'public');
  const files = new Set();
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else { files.add(r); if (e.name === 'index.html') files.add(`${rel}/`); }
    }
  };
  walk(pub, '');
  const own = fs.existsSync(path.join(pub, '_redirects')) ? fs.readFileSync(path.join(pub, '_redirects'), 'utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter((x) => x.length >= 2 && !x[0].startsWith('#')).map(([from, to, status]) => ({ from, to, status: Number(status) || 301 })) : [];
  // Every page a visitor may be sent to (in a draft, all are closed to search engines alike).
  const pages = record.pages.filter((p) => !['thanks', 'notfound'].includes(p.kind)).map((p) => ({ path: p.path, kind: p.kind, title: p.title || '' }));
  return {
    dir: built,
    madeHere,
    pages,
    files,
    redirects: own,
    formPath: record.form?.path || '/api/lead',
    feed: files.has('/feed.xml') ? '/feed.xml' : null,
  };
}

// ---- what an old page is ----------------------------------------------------------------------

const UTILITY = /(^|\/)(wp-admin|wp-login\.php|wp-json|xmlrpc\.php|login|log-in|signin|sign-in|logout|register|cart|basket|checkout|my-account|account|search|search\.php|cgi-bin|admin|trackback|comments\/feed|calendar|print|print\.php|share|sharer)(\/|\.|$|\?)/i;
const FEED = /(^|\/)(feed|rss|atom)(\/|\.xml|\.rss|$)/i;
const DATED = /\/(19|20)\d{2}\/(0?[1-9]|1[0-2])\//;
const POSTS = /(^|\/)(news|blog|blogs|articles?|insights|posts?|stories|journal|updates|press|resources|learn|guides?)(\/|$)/i;
const TAXONOMY = /(^|\/)(category|categories|tag|tags|topic|topics|section)\//i;
const PAGED = /(^|\/)page\/\d+\/?$|[?&](p|page|paged|pg)=\d+/i;

export function oldKind(a, homeHash) {
  const p = a.path;
  const b = bare(p);
  if (a.skipped) return 'unread';
  if (a.redirect) return 'redirect';
  if (a.status == null || a.error) return 'unread';
  if (a.status >= 400) return 'dead';
  if (a.type && /rss|atom|xml/.test(a.type) && !/html/.test(a.type)) return 'feed';
  if (FEED.test(b) && !/html/.test(a.type || '')) return 'feed';
  if (a.type && !/html/.test(a.type)) return 'file';
  if (b === '/' || /^\/(index|home|default)\.(php|html?|aspx?|jsp)$/i.test(b) && !/\?/.test(p)) return 'home';
  if (homeHash && a.hash === homeHash && !/\?/.test(p)) return 'home';
  if (UTILITY.test(b) && !(a.canonical && a.canonical !== p)) return 'utility';
  const types = (a.jsonld || []).flatMap((j) => [].concat(j['@type'] || [], ...(j['@graph'] || []).map((g) => [].concat(g['@type'] || [])))).map(String);
  const words = `${p} ${a.title || ''}`.toLowerCase();
  if (TAXONOMY.test(b)) return 'topic';
  if (PAGED.test(p) && (POSTS.test(b) || /news|blog|articles|insights/.test(words))) return 'listing';
  if (types.some((t) => /^(Article|BlogPosting|NewsArticle|TechArticle|Report|ScholarlyArticle)$/.test(t)) || a.meta?.['og:type'] === 'article' || a.meta?.['article:published_time'] || DATED.test(b)) return 'article';
  if (POSTS.test(b) && !isDir(b.replace(/\/$/, '/x').replace(/x$/, '')) && b.split('/').filter(Boolean).length >= 2) return 'article';
  if (POSTS.test(b) && b.split('/').filter(Boolean).length === 1) return 'listing';
  if (/(^|\/|=)(about|about-us|who-we-are|our-story|company|team|people|staff|our-team|leadership|founders?)(\/|\.|$|&)/i.test(p)) return 'about';
  if (/(^|\/|=)(contact|contact-us|get-in-touch|enquir\w*|book|booking|request-a-quote|quote)(\/|\.|$|&)/i.test(p) || /^(contact us|get in touch|book a (time|call|meeting))\b/i.test(a.title || '')) return 'contact';
  if (/(^|\/|=)(prices?|pricing|fees|costs|rates|plans|how-it-works|process|how-we-work)(\/|\.|$|&)/i.test(p)) return 'buying';
  if (/(^|\/|=)(privacy|privacy-policy|cookies?|cookie-policy|terms|terms-and-conditions|legal|disclaimer|accessibility|imprint|impressum)(\/|\.|$|&)/i.test(p)) return 'legal';
  if (/(^|\/|=)(services?|solutions?|products?|what-we-do|treatments?|offerings?|capabilities|platform|features?)(\/|\.|$|&)/i.test(p)) return 'service';
  return 'page';
}

// ---- the map ---------------------------------------------------------------------------------------

export function mapAddresses(crawl, site, { formPath = site.formPath || '/api/lead' } = {}) {
  const all = crawl.addresses;
  const byKey = new Map(all.map((a) => [a.path, a]));
  const homeKey = (() => { try { const u = new URL(crawl.site.home); return u.pathname + u.search; } catch { return '/'; } })();
  const home = byKey.get(homeKey) || byKey.get('/');
  const homeHash = home?.hash || null;
  const newPaths = new Set(site.pages.map((p) => p.path));
  const pagesOf = (kind) => site.pages.filter((p) => (Array.isArray(kind) ? kind.includes(p.kind) : p.kind === kind));
  const first = (kind) => pagesOf(kind).sort((a, b) => a.path.length - b.path.length)[0] || null;
  const linkedFrom = new Map();
  for (const a of all) for (const k of a.linksTo || []) linkedFrom.set(k, (linkedFrom.get(k) || 0) + 1);

  // 1. The old page an address stands for: its old redirect's end, its canonical, or the one
  // copy of its words that the sitemap lists (else the lower-case, most linked one).
  const rank = (a) => (a.path === '/' ? 1e6 : 0) + (a.found?.includes('sitemap') ? 1000 : 0) + (!a.path.includes('?') ? 600 : 0) + (a.path === a.path.toLowerCase() ? 500 : 0) + (linkedFrom.get(a.path) || 0) - a.path.length / 1000;
  const copies = new Map();
  for (const a of all) if (a.status === 200 && a.hash && !a.noindex) { if (!copies.has(a.hash)) copies.set(a.hash, []); copies.get(a.hash).push(a); }
  const keeperOf = (a) => { const c = a.hash && copies.get(a.hash); return c && c.length > 1 ? c.slice().sort((x, y) => rank(y) - rank(x))[0] : a; };
  const resolve = (a, seen = new Set()) => {
    const via = [];
    let temporary = false;
    let cur = a;
    for (let i = 0; i < 10 && cur; i++) {
      if (seen.has(cur.path)) break;
      seen.add(cur.path);
      if (cur.redirect) {
        const to = cur.redirect.to;
        // A redirect that the old site made temporary (302, 303, 307) stays temporary on the new one.
        if (/^https?:\/\//.test(to)) return { page: null, outside: to, temporary: temporary || ![301, 308].includes(cur.redirect.status), via: [...via, `${cur.path} → ${to} (${cur.redirect.status})`] };
        const next = byKey.get(to);
        if (![301, 308].includes(cur.redirect.status)) temporary = true;
        via.push(`${cur.path} → ${to} (${cur.redirect.status})`);
        if (!next) return { page: null, lost: to, via };
        cur = next;
        continue;
      }
      if (cur.status === 200 && cur.canonical && cur.canonical !== cur.path && byKey.get(cur.canonical)?.status === 200) { via.push(`${cur.path} names ${cur.canonical} as its own address`); cur = byKey.get(cur.canonical); continue; }
      const k = keeperOf(cur);
      if (k !== cur) { via.push(`${cur.path} has the same words as ${k.path}`); cur = k; continue; }
      break;
    }
    return { page: cur, via };
  };

  // 2. A page of the new site for an old page, by what it is and what it is called.
  const titleOf = (a) => squash((a.headings || []).find((h) => h.level === 1)?.text || String(a.title || '').split(/\s+[|–—·-]\s+/)[0]);
  const best = (a, kinds, floor) => {
    let top = null;
    for (const p of pagesOf(kinds)) {
      const s = Math.max(likeness(titleOf(a), p.title), likeness(lastSegment(a.path), lastSegment(p.path)), likeness(`${titleOf(a)} ${lastSegment(a.path)}`, `${p.title} ${lastSegment(p.path)}`) * 0.9);
      if (!top || s > top.s) top = { p, s };
    }
    return top && top.s >= floor ? top : null;
  };
  const direct = (a) => {
    const kind = oldKind(a, homeHash);
    const r = (target, how, extra = {}) => ({ kind, target, how, ...extra });
    // The same address on the new site, but for its closing slash, its file ending or its capitals: the surest match.
    if (!['home', 'unread', 'dead', 'utility', 'feed', 'file', 'redirect'].includes(kind) && !a.path.includes('?')) {
      const near = bare(a.path).replace(/\/index\.(html?|php|aspx?)$/i, '/').replace(/\.(html?|php|aspx?|jsp|cfm)$/i, '').replace(/\/?$/, '/');
      const hit = [near, near.toLowerCase()].find((x) => newPaths.has(x) && x !== bare(a.path));
      if (hit) return r(hit, 'the same address on the new site, written its way (a closing slash, no file ending, small letters)');
    }
    switch (kind) {
      case 'home': return r('/', 'the old home page');
      case 'unread':
        // Known (from a link or the sitemap) but never asked for: the reading stopped first.
        if (!a.skipped && !a.error && a.status == null) return { kind, target: null, unasked: true, gone: 'the reading stopped before asking for it, so nothing is known of it yet' };
        return { kind, target: null, gone: a.skipped === 'robots' ? 'the old site asked crawlers not to read it, so search engines hold nothing for it' : `it could not be read (${a.error || a.skipped || 'no answer'})` };
      case 'dead': return { kind, target: null, gone: `the old site answered ${a.status}: it was already gone` };
      case 'utility': return { kind, target: null, gone: 'a tool of the old site (a search, a login, a print view, a calendar), with nothing of its own to carry over' };
      case 'feed': return site.feed ? r(site.feed, 'the old feed; readers who follow it get the new one') : { kind, target: null, gone: 'the new site has no feed' };
      case 'file': return { kind, target: null, file: true };
      case 'about': { const p = first('about'); return p ? r(p.path, 'the old about or team page') : null; }
      case 'contact': { const p = first('contact'); return p ? r(p.path, 'the old contact page') : null; }
      case 'buying': { const m = best(a, ['page', 'service', 'landing'], 0.6); if (m) return r(m.p.path, `a page of the same name ("${m.p.title}")`); const p = first('contact'); return p ? r(p.path, 'prices and first steps, which the new contact page states') : null; }
      case 'legal': { const m = best(a, 'legal', 0.5); return m ? r(m.p.path, `the same policy ("${m.p.title}")`) : null; }
      case 'article': {
        const m = best(a, ['article', 'case_study'], 0.5) || best(a, ['page', 'service', 'landing'], 0.7);
        return m ? r(m.p.path, `the same ${m.p.kind === 'article' ? 'article' : 'page'}, carried over ("${m.p.title}")`, { score: m.s }) : null;
      }
      case 'topic': { const m = best(a, 'topic', 0.5); if (m) return r(m.p.path, `the same topic ("${m.p.title}")`); const l = first('listing'); return l ? r(l.path, 'no such topic on the new site: the articles\' listing', { section: true, fallback: 'section' }) : null; }
      case 'listing': { const l = first('listing'); return l ? r(l.path, 'the new articles\' listing') : null; }
      default: {
        // A service, or any other page: the new page whose title or address is most like it.
        const m = best(a, ['service', 'landing', 'page', 'about', 'case_studies', 'case_study', 'listing', 'article'], 0.6);
        return m ? r(m.p.path, `a page of the same name ("${m.p.title}")`, { score: m.s }) : null;
      }
    }
  };

  // 3. Every old address, mapped: first those with a page of their own, then the fallbacks.
  const rows = [];
  const own = new Map(); // old page path -> its own target
  for (const a of all) {
    const res = resolve(a);
    const row = { old: a.path, status: a.status ?? null, found: a.found || [], via: res.via };
    if (res.outside) { Object.assign(row, { kind: 'redirect', target: null, outside: res.outside, ...(res.temporary ? { temporary: true } : {}), how: res.temporary ? 'the old site sends it to another site for now (a temporary redirect); the rule keeps that, and keeps it temporary' : 'the old site already sends it to another site; the rule keeps that' }); rows.push(row); continue; }
    if (!res.page) { Object.assign(row, { kind: 'redirect', target: null, gone: `its old redirect leads to ${res.lost}, which could not be read` }); rows.push(row); continue; }
    const d = direct(res.page);
    if (d) Object.assign(row, d, { page: res.page.path });
    else Object.assign(row, { kind: oldKind(res.page, homeHash), target: null, page: res.page.path });
    if (row.target && res.page !== a) row.how = `${row.how}; ${res.via.join('; ')}`;
    if (row.target && !row.section) own.set(res.page.path, row.target);
    rows.push(row);
  }
  for (const row of rows) {
    if (row.target || row.gone || row.outside) continue;
    const a = byKey.get(row.page || row.old);
    if (row.file) {
      // A file goes where the page that linked to it goes; better still, the file is carried over at its old address.
      const t = a?.from ? own.get(resolve(byKey.get(a.from) || a).page?.path) : null;
      Object.assign(row, { target: t || '/', fallback: t && t !== '/' ? 'section' : 'home', how: `a file (${a?.type || 'unknown type'}): it goes where the page that linked to it goes. Carry the file over at the same address to keep it` });
      continue;
    }
    // The nearest folder above it that has a page of its own on the new site.
    let t = null;
    const segs = bare(row.page || row.old).split('/').filter(Boolean);
    for (let i = segs.length - 1; i >= 1 && !t; i--) {
      const up = `/${segs.slice(0, i).join('/')}/`;
      if (own.get(up) && own.get(up) !== '/') t = { to: own.get(up), how: `nothing of its own on the new site; the nearest section above it, ${up}, goes to ${own.get(up)}` };
      else if (newPaths.has(up)) t = { to: up, how: `nothing of its own on the new site; the section ${up} exists there` };
    }
    if (t) Object.assign(row, { target: t.to, fallback: 'section', how: t.how });
    else Object.assign(row, { target: '/', fallback: 'home', how: `nothing like it on the new site (${row.kind === 'service' ? 'a service the new site does not offer' : row.kind})${row.found.length === 1 && row.found[0] === 'sitemap' ? '; no page of the old site linked to it either' : ''}` });
  }

  // 4. Rules: one per path, as the redirect file matches paths alone.
  const groups = new Map();
  for (const row of rows) { const k = bare(row.old); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(row); }
  const taken = new Set([...site.files]);
  const theirs = site.redirects.map((r) => ({ ...r, re: new RegExp(`^${r.from.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`) }));
  const redirects = [];
  for (const [from, group] of groups) {
    // The address without a query leads, unless the reading never asked for it and another was read.
    const bareRow = group.find((r) => r.old === from);
    const cut = group.some((r) => r.unasked);
    const lead = (bareRow && !(bareRow.unasked && group.some((r) => r.target || r.outside)) ? bareRow : null) || group.slice().sort((x, y) => (cut ? Number(Boolean(y.target || y.outside)) - Number(Boolean(x.target || x.outside)) : 0) || (linkedFrom.get(y.old) || 0) - (linkedFrom.get(x.old) || 0))[0];
    const to = lead.outside || lead.target;
    const set = (row, served, category, extra = {}) => Object.assign(row, { served, category, ...extra });
    // Its own address on the new site: nothing to do.
    if (taken.has(from) || newPaths.has(from)) {
      // The new site answers this address itself: no rule may stand in front of its page or file.
      for (const row of group) {
        if (row.old === from) set(row, from, 'same', row.target && row.target !== from ? { note: `the new site has its own page at this address; the old page's own match would be ${row.target}` } : {});
        else set(row, from, row.target === from ? 'same' : 'collapsed', row.target === from ? {} : { wanted: row.target, note: `the redirect file reads the path only, and the new site answers ${from} itself` });
      }
      continue;
    }
    const mine = theirs.find((r) => r.re.test(from));
    if (mine) { for (const row of group) set(row, mine.to, 'site', { note: `the new site's own rule (${mine.from} ${mine.to}) answers it` }); continue; }
    if (!to) { for (const row of group) set(row, null, 'gone'); continue; }
    const why = /[*:]/.test(from) ? 'the address holds "*" or ":", which the redirect file reads as a pattern for many addresses'
      : !FROM_PLAIN.test(from) ? 'the address has characters the redirect file cannot hold'
      : from === formPath || from.startsWith(`${formPath}/`) ? 'it is the path of the new site\'s form'
      : from.length + to.length + 6 > LIMITS.line ? 'the rule would be longer than the host allows'
      : !TO_OK.test(to) ? 'the target has characters the redirect file cannot hold'
      : to.startsWith('/') && !newPaths.has(to) && !taken.has(to) ? `its target ${to} is not on the new site`
      : null;
    if (why) { for (const row of group) set(row, null, 'unruled', { note: why }); continue; }
    const status = lead.outside && lead.temporary ? 302 : 301;
    redirects.push({ from, to, status });
    for (const row of group) {
      const own2 = row.outside || row.target;
      if (own2 && own2 !== to) set(row, to, 'collapsed', { wanted: own2, note: `the redirect file reads the path only, so this address goes with ${from} to ${to}, not to ${own2}` });
      else if (!own2) set(row, to, 'collapsed', { wanted: null, note: `the redirect file reads the path only, so this address, ${row.unasked ? 'which the reading stopped before asking for' : 'dead on the old site'}, goes with ${from} to ${to}` });
      else set(row, to, row.outside ? 'page' : row.fallback || 'page');
      if (status !== 301) row.rule_status = status;
    }
  }
  const sorted = redirects.sort((a, b) => a.from.localeCompare(b.from));
  const count = (c) => rows.filter((r) => r.category === c).length;
  // What each address now gets, in plain buckets: its own page (or the same address), a section, the home page, nothing.
  const counts = {
    addresses: rows.length,
    same: count('same'),
    page: count('page'),
    section: count('section'),
    home: count('home'),
    gone: count('gone') + count('unruled'),
    collapsed: count('collapsed'),
    site_rule: count('site'),
    rules: sorted.length,
    temporary: sorted.filter((r) => r.status !== 301).length,
    // Of `gone`, those still answered on the old site that no rule can hold (a "*" or ":" in the
    // address, a character the redirect file cannot hold...): not dead, just not ruled.
    unruled: rows.filter((r) => r.category === 'unruled' && !r.unasked).length,
    // Among those that get nothing: addresses the reading knew of but stopped before asking for
    // (with or without a rule possible). The three are apart: dead = gone - unruled - unasked.
    unasked: rows.filter((r) => r.unasked && (r.category === 'gone' || r.category === 'unruled')).length,
  };
  // Addresses that share a rule with another and land somewhere less precise: what a small Worker route could still send right.
  counts.collapsed_home = rows.filter((r) => r.category === 'collapsed' && r.served === '/').length;
  if (sorted.length > LIMITS.static) counts.over_limit = sorted.length - LIMITS.static;
  return {
    site: crawl.site.home,
    new_site: { pages: site.pages.length, form_path: formPath },
    counts,
    addresses: rows.map(({ found, ...r }) => ({ ...r, found })),
    redirects: sorted,
    redirectsFile: sorted.map((r) => `${r.from} ${r.to} ${r.status}`).join('\n') + (sorted.length ? '\n' : ''),
  };
}

// ---- the check ---------------------------------------------------------------------------------------

// Serves the new site here, with the rules added to its own, and asks it for every old address:
// a rule must answer 301 with its target, the target must be a page (200), an address that
// stays must be a page, and one with no rule must get the 404 page.
export async function checkRedirects(map, site) {
  const { startServer } = await import('../../check/server.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'old-site-check-'));
  fs.cpSync(site.dir, tmp, { recursive: true });
  const file = path.join(tmp, 'public', '_redirects');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  fs.writeFileSync(file, `${before}${before && !before.endsWith('\n') ? '\n' : ''}${map.redirectsFile}`);
  const server = await startServer({ dir: tmp, withLeadStore: false });
  const ask = async (p) => { const r = await fetch(server.url + p, { redirect: 'manual' }); await r.arrayBuffer(); return { status: r.status, location: r.headers.get('location') }; };
  const out = { asked: 0, ok: 0, wrong: [] };
  try {
    const seen = new Set();
    for (const row of map.addresses) {
      const p = bare(row.old);
      if (seen.has(p)) continue;
      seen.add(p);
      out.asked += 1;
      const got = await ask(p);
      let ok;
      if (row.category === 'same' || row.category === 'taken') ok = got.status === 200 || (got.status === 308 && got.location === `${p}/`);
      else if (row.served && row.category !== 'site') {
        ok = got.status === (row.rule_status || 301) && got.location === row.served;
        if (ok && row.served.startsWith('/')) { const t = await ask(row.served); ok = t.status === 200; if (!ok) got.target = t.status; }
      } else if (row.category === 'site') ok = got.status >= 300 && got.status < 400;
      else ok = got.status === 404;
      if (ok) out.ok += 1; else out.wrong.push({ old: p, category: row.category, served: row.served, got });
    }
  } finally {
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return out;
}

// ---- for people -------------------------------------------------------------------------------------

export function mapMarkdown(map) {
  const c = map.counts;
  const pct = (n) => `${Math.round((n / Math.max(1, c.addresses)) * 100)}%`;
  const L = [];
  L.push('# Where each old address goes');
  L.push('');
  // Those that get no rule, counted as the report counts them (counts.unruled, counts.unasked):
  // each once, so the dead are the rest. A full reading could give a rule only to a never-asked
  // address that a rule can hold; one in a group no rule can hold stays without one either way.
  const unaskedRows = map.addresses.filter((r) => r.unasked && (r.category === 'gone' || r.category === 'unruled'));
  const neverRuled = unaskedRows.filter((r) => r.category === 'unruled').length;
  const dead = c.gone - (c.unruled || 0) - (c.unasked || 0);
  const them = (n) => (n === 1 ? 'it' : 'them');
  const noRule = [];
  if (dead) noRule.push(`${dead} gone on the old site, or a tool`);
  if (c.unruled) noRule.push(`${c.unruled} that no redirect rule can hold`);
  if (c.unasked) {
    const could = c.unasked - neverRuled;
    noRule.push(`${c.unasked} that the reading stopped before asking for${!neverRuled ? `, until a full reading looks at ${them(c.unasked)}`
      : !could ? `, which no redirect rule could hold whatever a full reading finds`
        : `: a full reading may give ${could} of ${them(c.unasked)} a rule, but no redirect rule can hold the other ${neverRuled}`}`);
  }
  const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join('; ')}; and ${xs.at(-1)}` : xs[0]);
  L.push(`${c.addresses} addresses of ${map.site}: ${c.same} stay where they are, ${c.page} go to a page of their own on the new site, ${c.section} to the nearest section, ${c.home} to the home page, ${c.collapsed} share a rule with another address that differs only after "?" and land with it, and ${c.gone} get no rule (the 404 page answers them)${noRule.length ? `: ${list(noRule)}` : ''}. Together, ${pct(c.same + c.page)} keep a page of their own. ${c.rules} redirect rules, ${c.temporary ? `${c.rules - c.temporary} permanent (301) and ${c.temporary} temporary (302), as the old site had them` : 'all permanent (301)'}.`);
  L.push('');
  const groups = [
    [(r) => r.category === 'page', 'To a page of their own'], [(r) => r.category === 'same', 'Same address'], [(r) => r.category === 'section', 'To the nearest section'],
    [(r) => r.category === 'home', 'To the home page'], [(r) => r.category === 'collapsed', 'Sharing a rule (the part after "?" is not read)'], [(r) => r.category === 'site', 'Already answered by the new site\'s own rules'],
    [(r) => r.category === 'gone' && !r.unasked, 'No rule: gone on the old site, or a tool'], [(r) => r.category === 'unruled' && !r.unasked, 'No rule possible'],
    [(r) => r.unasked && (r.category === 'gone' || r.category === 'unruled'), 'No rule yet: the reading stopped before asking for them'],
  ];
  for (const [take, title] of groups) {
    const rows = map.addresses.filter(take);
    if (!rows.length) continue;
    L.push(`## ${title} (${rows.length})`);
    L.push('');
    L.push('| Old address | Goes to | Why |');
    L.push('|---|---|---|');
    for (const r of rows) {
      const why = `${r.gone || r.note || r.how || ''}${r.unasked && r.category === 'unruled' ? '; and no redirect rule can hold it, whatever a full reading finds' : ''}`;
      L.push(`| \`${r.old}\` | ${r.served ? `\`${r.served}\`` : '—'} | ${why.replace(/\|/g, '\\|')}${r.wanted ? ` (its own page would be \`${r.wanted}\`)` : ''} |`);
    }
    L.push('');
  }
  if (map.checks) {
    L.push('## Checked here');
    L.push('');
    L.push(`The new site was served on this machine with the rules added, and asked for each old path: ${map.checks.ok} of ${map.checks.asked} answered as planned.${map.checks.wrong.length ? ` Wrong: ${map.checks.wrong.map((w) => `\`${w.old}\` (${w.got.status}${w.got.location ? ` to ${w.got.location}` : ''})`).join(', ')}.` : ''}`);
    L.push('');
  }
  return `${L.join('\n')}\n`;
}

// The map's rules, written into a site folder's site.json, so that the generator's own build puts
// them in its _redirects file. A rule the site already has for the same address is kept as it is.
export function joinRedirects(siteDir, redirects) {
  const file = path.join(siteDir, 'site.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  const own = settings.redirects || [];
  const taken = new Set(own.map((r) => r.from));
  const added = redirects.filter((r) => !taken.has(r.from) && FROM_PLAIN.test(r.from) && TO_OK.test(r.to)).map((r) => ({ from: r.from, to: r.to, status: r.status || 301 }));
  settings.redirects = [...own, ...added];
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  return { kept: own.length, added: added.length, left: redirects.length - added.length };
}
