#!/usr/bin/env node
// The scorecard: speed, schema, feeds and links, each 0 to 100 with its parts shown, for one
// or more sites side by side, with page basics as a fifth number beside them.
//
//   node bin/scorecard.js [label=]<target> ... [--direction <id>] [--draft] [--max-pages N]
//                         [--speed-pages N] [--runs N] [--json <file>] [--md <file>]
//
// A target is one of:
//   - a site folder with a brief.json: built with the generator into a temporary folder, then served here;
//   - a built site (a folder with public/index.html): served here through its Worker, as `npm run serve` does;
//   - any folder of static files with an index.html: served here as plain files, compressed;
//   - a full https address of a live site. This is the one kind that reaches outside this machine;
//     it goes through HTTPS_PROXY when that is set. No script in package.json passes one.
//     A site served here asks no other host: an address elsewhere that it names (in robots, the
//     sitemap, a canonical, the feed or a redirect) is not asked, and the report lists it.
//
// The way each score is made is written in check/scorecard.js, next to each scoring function,
// and summarised at the foot of the report this prints.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { buildSite } from '../core/index.js';
import { startServer } from '../check/server.js';
import { scoreSite, siteTotals, SPEED_CURVES, THROTTLE } from '../check/scorecard.js';

const require = createRequire(import.meta.url);
const USAGE = 'Usage: node bin/scorecard.js [label=]<site folder | built folder | static folder | https address> ... [--direction <id>] [--draft] [--max-pages N] [--speed-pages N] [--runs N] [--json <file>] [--md <file>]';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.avif': 'image/avif',
};

// A plain static server for a folder that is not a build of this generator: a folder answers
// with its index.html (and without its slash, a 308 to it), anything else missing with 404.html.
// Text is compressed with Brotli at level 5, as check/server.js does.
export function serveFolder(dir) {
  const root = path.resolve(dir);
  const server = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { p = '/'; }
    const target = path.join(root, path.normalize(p));
    const send = (file, status = 200) => {
      let body = fs.readFileSync(file);
      const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const headers = { 'content-type': type };
      if (/^(text\/|application\/(json|xml)|image\/svg)/.test(type) && body.length > 256 && /\bbr\b/.test(req.headers['accept-encoding'] || '')) {
        body = zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
        headers['content-encoding'] = 'br';
      }
      headers['content-length'] = body.length;
      res.writeHead(status, headers).end(req.method === 'HEAD' ? undefined : body);
    };
    const notFound = () => (fs.existsSync(path.join(root, '404.html')) ? send(path.join(root, '404.html'), 404) : res.writeHead(404).end());
    if (!target.startsWith(root)) return notFound();
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      if (!p.endsWith('/')) return res.writeHead(308, { location: `${p}/` }).end();
      return fs.existsSync(path.join(target, 'index.html')) ? send(path.join(target, 'index.html')) : notFound();
    }
    return fs.existsSync(target) ? send(target) : notFound();
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((c) => { server.closeAllConnections?.(); server.close(c); }) })));
}

// Turns a target into a running site: { home, close, kind }.
// The pages a build of this generator holds, from its build.json: in a draft, the ones it would
// list (`listed`), else the ones open to indexing. The links part measures orphans against them
// when the sitemap lists nothing, as a draft's does. Null when there is no such file.
function pagesOf(out) {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(out, 'build.json'), 'utf8'));
    return (b.pages || []).filter((p) => (p.listed ?? p.indexed) === true).map((p) => p.path);
  } catch { return null; }
}

async function open(target, { direction, draft }) {
  if (/^https:\/\//.test(target)) return { home: new URL(target).href, close: async () => {}, kind: 'live' };
  if (/^http:\/\//.test(target)) throw new Error(`${target}: a live site is read over https only`);
  const dir = path.resolve(target);
  if (!fs.existsSync(dir)) throw new Error(`${target}: no such folder`);
  if (fs.existsSync(path.join(dir, 'brief.json'))) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-build-'));
    await buildSite({ siteDir: dir, outDir: out, direction, draft, quiet: true });
    const s = await startServer({ dir: out, withLeadStore: false });
    return { home: `${s.url}/`, close: s.close, listed: pagesOf(out), kind: `built here from ${path.basename(dir)}${direction ? `, direction ${direction}` : ''}${draft ? ', as a draft' : ''}` };
  }
  if (fs.existsSync(path.join(dir, 'public', 'index.html'))) {
    const s = await startServer({ dir, withLeadStore: false });
    return { home: `${s.url}/`, close: s.close, listed: pagesOf(dir), kind: 'a build of this generator, served through its Worker' };
  }
  if (fs.existsSync(path.join(dir, 'index.html'))) {
    const s = await serveFolder(dir);
    return { home: `${s.url}/`, close: s.close, kind: 'a folder of static files, served as files' };
  }
  throw new Error(`${target}: not a site folder, a build, a folder with index.html, or an https address`);
}

const fmt = (v, unit) => {
  if (!Number.isFinite(v)) return '-';
  if (unit === 'ms') return `${Math.round(v)} ms`;
  if (unit === 'B') return `${(v / 1024).toFixed(0)} KB`;
  if (unit === '') return v.toFixed(3);
  return String(v);
};
function table(head, rows) {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map((c) => String(c ?? '').replace(/\r\n?|\n/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`)].join('\n');
}

// The raw speed figures beside the score: the median largest paint across the pages measured, and
// the range of bytes those pages sent. The score saturates for small pages (see the method below);
// these show the difference it does not.
export function speedFigures(r) {
  const pages = r.speed?.pages || [];
  const lcp = pages.map((p) => p.metrics.lcp).filter(Number.isFinite).sort((a, b) => a - b);
  const kb = pages.map((p) => p.metrics.bytes / 1024).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = lcp.length ? (lcp.length % 2 ? lcp[(lcp.length - 1) / 2] : (lcp[lcp.length / 2 - 1] + lcp[lcp.length / 2]) / 2) : NaN;
  return { lcp: Number.isFinite(mid) ? `${Math.round(mid)} ms` : '-', weight: kb.length ? (Math.round(kb[0]) === Math.round(kb[kb.length - 1]) ? `${Math.round(kb[0])} KB` : `${Math.round(kb[0])} to ${Math.round(kb[kb.length - 1])} KB`) : '-' };
}

export function renderMarkdown(results) {
  const L = [];
  L.push('# Scorecard: speed, schema, feeds and links, with page basics beside them');
  L.push('');
  // The two totals sit after the four parts they sum, and before page basics, which is in neither.
  L.push(table(['Site', 'Speed', 'Schema', 'Feeds', 'Links', 'Total of 400', 'Publishable total', 'Page basics', 'Largest paint (median)', 'Page weight', 'Pages read', 'How it was served'],
    results.map((r) => (r.error ? [r.label, '-', '-', '-', '-', '-', '-', '-', '-', '-', '-', `not scored: ${r.error}`]
      : [r.label, r.scores.speed, r.scores.schema, r.scores.feeds, r.scores.links, siteTotals(r)?.plain ?? '-', siteTotals(r)?.publishable ?? '-', r.scores.basics ?? '-', speedFigures(r).lcp, speedFigures(r).weight, `${r.pages}${r.capped ? ' (limit reached)' : ''}`, r.kind]))));
  L.push('');
  const units = Object.values(SPEED_CURVES).map((c) => c.unit);
  for (const r of results.filter((x) => !x.error)) {
    L.push(`## ${r.label}`);
    L.push('');
    L.push(`Read ${r.readAt} from ${r.home}. ${r.pages} pages crawled, ${r.articles} of them read as articles.${r.homeRedirect ? ` The address given answered ${r.homeRedirect.statuses.join(', then ')} to ${r.homeRedirect.to}, so that site was read.` : ''}${r.aliases.length ? ` Addresses on ${r.aliases.map((a) => a.from).join(', ')} (the site's own future address) were read as this site.` : ''}${r.draft ? ' **This site closes itself to search engines (a draft):** ' + `${r.links.draftGatePoints} of its links points are lost to that alone.` : ''}`);
    L.push('');
    const t = siteTotals(r);
    if (t) {
      L.push(t.lockPoints ? `Total ${t.plain} of 400 as served; publishable total ${t.publishable}, with the ${t.lockPoints} points the draft lock costs set aside.`
        : `Total ${t.plain} of 400; publishable total the same${r.draft ? ': the draft lock costs nothing here' : ', since the site is open to search'}.`);
      L.push('');
    }
    if (r.capped) { L.push(`**The crawl stopped at its limit of ${r.maxPages} pages:** pages beyond it were not read, and the orphan part counts half.`); L.push(''); }
    if (r.targetsSkipped) { L.push(`**${r.targetsSkipped} internal link targets beyond the limit of ${r.maxTargets} were not checked:** the links part counts only those checked.`); L.push(''); }
    if (r.notAsked?.length) { L.push(`Addresses on other hosts, not asked, since a site on this machine is scored without leaving it (${r.notAsked.length}): ${r.notAsked.slice(0, 10).join(', ')}${r.notAsked.length > 10 ? ', ...' : ''}. Each counts as not answering.`); L.push(''); }
    for (const [key, title] of [['speed', 'Speed'], ['schema', 'Schema'], ['feeds', 'Feeds'], ['links', 'Links'], ['basics', 'Page basics']]) {
      const s = r[key];
      if (!s) continue;
      L.push(`### ${title}: ${s.score} of 100`);
      L.push('');
      L.push(table(['Part', 'Points', 'Of', 'Found', 'How'], s.parts.map((p, i) => [p.name, p.na ? 'n/a' : p.points, p.max, key === 'speed' ? fmt(p.value, units[i]) : p.value, p.note || ''])));
      L.push('');
    }
    L.push('Speed by page (median of the runs):');
    L.push('');
    L.push(table(['Page', 'Score', 'FCP', 'LCP', 'TBT', 'CLS', 'Bytes', 'Requests', 'Other hosts asked for (stopped)'],
      r.speed.pages.map((p, i) => [new URL(p.url).pathname, p.score, fmt(p.metrics.fcp, 'ms'), fmt(p.metrics.lcp, 'ms'), fmt(p.metrics.tbt, 'ms'), fmt(p.metrics.cls, ''), fmt(p.metrics.bytes, 'B'), r.speed.requests[i]?.requests ?? '-', (p.thirdParty || []).join(', ') || 'none'])));
    L.push('');
    if (r.links.broken.length) { L.push(`Broken internal links (${r.links.broken.length}): ${r.links.broken.slice(0, 15).map((b) => `${new URL(b.url).pathname} (${b.status})`).join(', ')}${r.links.broken.length > 15 ? ', ...' : ''}`); L.push(''); }
    if (r.links.orphans.length) { L.push(`Orphan pages (${r.links.orphans.length}): ${r.links.orphans.slice(0, 10).map((u) => new URL(u).pathname).join(', ')}${r.links.orphans.length > 10 ? ', ...' : ''}`); L.push(''); }
    const faulty = r.schema.pages.filter((p) => p.faults.length);
    if (faulty.length) {
      const counts = {};
      for (const p of faulty) for (const f of p.faults) counts[f.replace(/https?:\/\/\S+/g, '<address>')] = (counts[f.replace(/https?:\/\/\S+/g, '<address>')] || 0) + 1;
      L.push(`Schema faults, with the number of pages that have each: ${Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([f, n]) => `${f} (${n})`).join('; ')}`);
      L.push('');
    }
    if (r.schema.richness) {
      const rich = Object.entries(r.schema.richness).filter(([, v]) => v > 0);
      L.push(`Richer data, counted, not scored (pages that carry each type): ${rich.length ? rich.map(([t, v]) => `${t} ${v}`).join(', ') : 'none of these types'}.`);
      L.push('');
    }
    if (r.feed) { L.push(`Feed read: ${r.feed.url} (${r.feed.kind || 'unreadable'}, ${r.feed.items} items, ${(r.feed.bytes / 1024).toFixed(0)} KB). JSON Feed named on the home page: ${r.jsonFeed ? 'yes (not scored)' : 'no'}.`); L.push(''); }
  }
  L.push('## How each score is made');
  L.push('');
  L.push(`- **Speed**: up to six pages (home, then the first page of each other top-level folder, and one article), each loaded ${3} times in headless Chromium as a phone (412 pixels wide) with an empty cache, under Lighthouse's mobile setting as Lighthouse applies it through Chromium: ${THROTTLE.latency} ms added to each request, 1.44 Mbit/s down, a processor slowed four times. Each metric is the median of the runs, scored on Lighthouse's own curves and weights (FCP 10, LCP 25, TBT 30, CLS 25); the 10 points Lighthouse gives the Speed Index go to the bytes sent, on Lighthouse's own byte-weight curve. The curves are kept as Lighthouse sets them, so that a speed score here means what it means there; the cost is that any page that paints within Lighthouse's "good" bands and sends well under 2.6 MB scores 100, so the score parts only sites that are slow by that standard. The largest paint and the page weight are therefore shown beside the score, in the table above, where small differences can be read. Layout shift is the largest session window, as Chrome defines it. Blocking time counts long tasks from first paint until the page has settled (Lighthouse stops at "time to interactive"). Requests to other hosts are stopped and listed, since this network does not let them through: a site that loads fonts, tags or pictures from elsewhere is faster here than for a real visitor. A live site's numbers also carry the real network's delay through this machine's proxy, which a site served on this machine does not.`);
  L.push('- **Schema**: every crawled page\'s JSON-LD, as the server hands it out, without running scripts. Microdata and RDFa are counted but not scored. Parts: pages that carry it (10); pages whose data has no fault (15: valid JSON, schema.org named, every @id reference defined on some page of the site, every date an ISO 8601 date, the properties Google requires of breadcrumbs, questions and organisations); the business as an organisation, or a more specific type, with name, address, logo, profiles, contact and description (20); a WebSite node (5); each page typed (5); breadcrumbs on inner pages (5); articles with headline, both dates as real ISO 8601 dates, author and image (10); article authors who are people, with a name and a url or sameAs (10; a name only counts half); each page\'s data leading back to the business by @id (15); one @id for the business everywhere (5). The two article parts are left out on a site with no articles. Other rich types (questions and answers, video, products, events) are counted, not scored: they suit some sites and not others, and Google has shown FAQ results only for well-known government and health sites since 2023.');
  L.push('- **Page basics** (a fifth number, kept apart so that it cannot dilute the four): each crawled page\'s head and headings, as served. Parts, each the share of pages that have it: a title (20); a meta description (15); exactly one main heading, with text (15); an alt attribute on every picture, empty for one that only decorates (15); a share card, title a third and picture two thirds, from Open Graph or Twitter tags (15); a language tag on the page (10); titles that no other page repeats (5); descriptions that no other page repeats (5). These are the page-level checks of Lighthouse\'s SEO audit, with its language check and a share card added for previews in chat and social apps.');
  L.push('- **Feeds**: the RSS or Atom feed the home page names (else the first any page names, else one at a usual address). Parts: named in the home page\'s head (20) and in other pages\' heads (10); answers and parses (10); channel title, address and description (5); each item complete with a readable date (10); each item\'s address answers with no redirect (15); the newest dated posts of the site are in it (10: a post is a page whose Open Graph type is article, or that sits one level under the feed\'s own listing; a page that types itself otherwise, such as a case study typed "website", is not one, whatever its data holds); full text (5), authors (5), categories (5); its own address, language and last update (5). A JSON Feed is noted, not scored: search engines and feed readers use RSS and Atom.');
  L.push('- **Links**: a breadth-first crawl from the home page through every internal link, as files are handed out (no scripts run), addresses compared without fragment or tracking tags (any other query is kept). A site served on this machine is read without asking any other host. Each part is the share found; a part shows all its points, and a score 100, only when nothing was lost (speed keeps Lighthouse\'s rounding). Parts: internal link targets that answer (30; every 1% broken costs 5% of these); a sitemap that parses (5), whose entries answer without a redirect and are indexable and canonical (5), that lists the indexable pages (5), with last-modified dates (5, present: their accuracy is not checked); a robots file that answers (3), lets in Googlebot, Bingbot, GPTBot, OAI-SearchBot, ClaudeBot and PerplexityBot (4), and names the sitemap (3); self-canonical pages whose address answers (10); no sitemap page that no link reaches (10; unmeasured counts half; a build of this generator whose sitemap lists nothing, as a draft\'s, is measured against the pages its build.json lists); pages within three clicks of home (5); three or more links in a page\'s own text (5); pages open to indexing (10). A draft that closes itself on purpose (its robots file shuts every crawler out, or its home page or most of its pages say noindex) keeps every part in its score, and the report says how many of the points lost are the gate\'s: the robots file\'s way in for crawlers, pages open to indexing and the sitemap\'s cover of them; and, when its sitemap lists no address, the parts only a listed address can earn (entries that answer, their dates, the robots file naming the sitemap, and the orphan count, unless the build\'s own list of pages measured it).');
  L.push('- **Totals**: the total of 400 is speed, schema, feeds and links added up, as served; page basics are in neither total. The publishable total is the same sum with only the links parts that a draft loses by closing itself to search on purpose (the parts named just above as the gate\'s) counted at full points. Whether a site is such a draft is read from the site itself, as it is served: its robots file, and its pages\' noindex. Nothing else is set aside, so a fault of the site\'s own still costs it in both. A site open to search gets the same number twice.');
  L.push('- Judgements in these choices: the weights within schema, feeds and links are this script\'s, not a published standard; what counts as an article is read from Open Graph, the data, or a blog-like address, and what counts as a post the feed should carry from Open Graph or the feed\'s own listing; a page\'s "own text" is its main element without nav, header and footer; a score is the points won out of the points that apply.');
  return L.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        direction: { type: 'string' }, draft: { type: 'boolean', default: false },
        'max-pages': { type: 'string', default: '600' }, 'speed-pages': { type: 'string', default: '6' }, runs: { type: 'string', default: '3' },
        json: { type: 'string' }, md: { type: 'string' }, help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (e) { console.error(`${e.message}\n${USAGE}`); process.exit(2); }
  if (values.help || !positionals.length) { console.log(USAGE); process.exit(values.help ? 0 : 2); }
  // Each count is a whole number of 1 or more: "abc" or "0" would quietly lift the limit or measure nothing.
  for (const k of ['max-pages', 'speed-pages', 'runs']) {
    if (!/^\d+$/.test(values[k]) || Number(values[k]) < 1) { console.error(`--${k} takes a whole number of 1 or more, not "${values[k]}"\n${USAGE}`); process.exit(2); }
  }
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { console.error('The scorecard needs Playwright with its Chromium. It is not installed here.'); process.exit(2); }
  const results = [];
  for (const arg of positionals) {
    const eq = arg.indexOf('=');
    const [label, target] = eq > 0 && !/^https?:/.test(arg.slice(0, eq)) ? [arg.slice(0, eq), arg.slice(eq + 1)] : [arg, arg];
    let site;
    try {
      site = await open(target, values);
      const r = await scoreSite({
        chromium, home: site.home, label, listed: site.listed, proxy: process.env.HTTPS_PROXY || process.env.https_proxy,
        maxPages: Number(values['max-pages']), speedPages: Number(values['speed-pages']), runs: Number(values.runs), log: (s) => console.error(s),
      });
      results.push({ ...r, kind: site.kind });
    } catch (e) {
      console.error(`${label}: ${String(e.message).split('\n')[0]}`);
      results.push({ label, error: String(e.message).split('\n')[0] });
    } finally {
      await site?.close();
    }
  }
  const md = renderMarkdown(results);
  console.log(md);
  if (values.md) fs.writeFileSync(values.md, md);
  if (values.json) fs.writeFileSync(values.json, JSON.stringify(results, (k, v) => (v instanceof Map ? Object.fromEntries(v) : v), 2));
}
