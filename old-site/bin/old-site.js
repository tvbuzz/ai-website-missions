#!/usr/bin/env node
// Reads a client's old site and plans its move.
//
//   node bin/old-site.js crawl <https address> --out <folder> [--delay-ms 1000] [--max-pages 3000]
//   node bin/old-site.js reread <folder>                   reads the kept pages again with this version of the reader (asks the site nothing)
//   node bin/old-site.js facts <folder>                    drafts the brief's facts from the crawl
//   node bin/old-site.js map <folder> --site <site folder | built folder> [--form-path /api/lead]
//   node bin/old-site.js carry <folder> --site <site folder> [--topic <slug>]   the old articles, as the site's article files
//   node bin/old-site.js confirm <folder> --answers <file> --by <stakeholder id> [--out <file>]
//   node bin/old-site.js sample <folder> --out <site folder> [--brief-only]   a test site folder from the drafted facts
//   node bin/old-site.js join <folder> --site <site folder>   the map's rules into the site folder's site.json, for its build
//
// <folder> holds what one reading made: crawl.json, then facts.json and facts.md, then
// map.json, redirects.json and _redirects. Nothing here publishes, deploys or sends anything;
// the crawl is the one step that reaches outside this machine, and only the address given.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = `Usage:
  node bin/old-site.js crawl <https address> --out <folder> [--delay-ms 1000] [--max-pages 3000]
  node bin/old-site.js reread <folder>
  node bin/old-site.js facts <folder>
  node bin/old-site.js map <folder> --site <site folder | built folder> [--form-path /api/lead]
  node bin/old-site.js carry <folder> --site <site folder> [--topic <slug>]
  node bin/old-site.js confirm <folder> --answers <file> --by <stakeholder id> [--out <file>]
  node bin/old-site.js sample <folder> --out <site folder> [--brief-only]
  node bin/old-site.js join <folder> --site <site folder>`;

const { values: opt, positionals: [cmd, target] } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' }, 'delay-ms': { type: 'string' }, 'max-pages': { type: 'string' }, 'max-per-path': { type: 'string' },
    site: { type: 'string' }, 'form-path': { type: 'string' }, topic: { type: 'string' }, answers: { type: 'string' }, by: { type: 'string' }, help: { type: 'boolean' }, 'brief-only': { type: 'boolean' },
  },
});
const fail = (msg) => { console.error(msg); process.exit(1); };
if (opt.help || !cmd || !target) fail(USAGE);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => fs.writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

if (cmd === 'crawl') {
  if (!/^https?:\/\//.test(target)) fail('crawl takes a full address, such as https://example.com/');
  if (!opt.out) fail('crawl needs --out <folder>');
  fs.mkdirSync(opt.out, { recursive: true });
  const { crawlSite } = await import('../src/crawl.js');
  const zlib = await import('node:zlib');
  const crypto = await import('node:crypto');
  // Each page's HTML as it came, so that it can be read again without asking the site twice.
  fs.mkdirSync(path.join(opt.out, 'pages'), { recursive: true });
  const kept = {};
  const keep = (p, html) => {
    const name = `${crypto.createHash('sha1').update(p).digest('hex').slice(0, 20)}.html.gz`;
    fs.writeFileSync(path.join(opt.out, 'pages', name), zlib.gzipSync(html));
    kept[p] = name;
  };
  const crawl = await crawlSite({
    keep,
    start: target,
    delayMs: Number(opt['delay-ms'] ?? 1000),
    maxPages: Number(opt['max-pages'] ?? 3000),
    maxPerPath: Number(opt['max-per-path'] ?? 25),
    log: (m) => console.error(m),
  });
  writeJson(path.join(opt.out, 'crawl.json'), crawl);
  writeJson(path.join(opt.out, 'pages', 'index.json'), kept);
  const pages = crawl.addresses.filter((a) => a.status === 200 && /html/.test(a.type || '')).length;
  console.log(`${crawl.addresses.length} addresses known, ${crawl.requests} requests, ${pages} pages read, in ${Math.round(crawl.ms / 1000)} s${crawl.capped ? `; stopped at the cap of ${crawl.maxPages} with ${crawl.unread} unread` : ''}.`);
} else if (cmd === 'reread') {
  const { rereadCrawl } = await import('../src/crawl.js');
  const zlib = await import('node:zlib');
  const crawl = readJson(path.join(target, 'crawl.json'));
  const kept = readJson(path.join(target, 'pages', 'index.json'));
  rereadCrawl(crawl, (p) => (kept[p] ? zlib.gunzipSync(fs.readFileSync(path.join(target, 'pages', kept[p]))).toString('utf8') : null));
  writeJson(path.join(target, 'crawl.json'), crawl);
  console.log(`${crawl.reread.pages} kept pages read again; the site was not asked for anything.`);
} else if (cmd === 'facts') {
  const { draftFacts, factsMarkdown } = await import('../src/facts.js');
  const crawl = readJson(path.join(target, 'crawl.json'));
  const t0 = Date.now();
  const facts = draftFacts(crawl);
  facts.ms = Date.now() - t0;
  writeJson(path.join(target, 'facts.json'), facts);
  fs.writeFileSync(path.join(target, 'facts.md'), factsMarkdown(facts));
  console.log(`${facts.facts.length} facts drafted from the old site, each marked to confirm; ${facts.missing.length} parts of the brief not found.`);
} else if (cmd === 'map') {
  if (!opt.site) fail('map needs --site <site folder | built folder>');
  const { readNewSite, mapAddresses, checkRedirects, mapMarkdown } = await import('../src/map.js');
  const crawl = readJson(path.join(target, 'crawl.json'));
  const t0 = Date.now();
  const site = await readNewSite(opt.site);
  const map = mapAddresses(crawl, site, { formPath: opt['form-path'] || site.formPath || '/api/lead' });
  map.ms = Date.now() - t0;
  // Served here with the rules added, and asked for every old path.
  map.checks = await checkRedirects(map, site);
  if (site.madeHere) fs.rmSync(site.dir, { recursive: true, force: true });
  writeJson(path.join(target, 'map.json'), map);
  writeJson(path.join(target, 'redirects.json'), map.redirects);
  fs.writeFileSync(path.join(target, '_redirects'), map.redirectsFile);
  fs.writeFileSync(path.join(target, 'map.md'), mapMarkdown(map));
  const c = map.counts;
  console.log(`${c.addresses} old addresses: ${c.same} stay where they are, ${c.page} go to their own new page, ${c.section} to the nearest section, ${c.home} to the home page, ${c.collapsed} share a rule with another address, ${c.gone} get no rule (not found). ${map.redirects.length} redirect rules. Checked here: ${map.checks.ok} of ${map.checks.asked} paths answered as planned.`);
} else if (cmd === 'carry') {
  if (!opt.site) fail('carry needs --site <site folder>');
  const { carryArticles } = await import('../src/carry.js');
  const crawl = readJson(path.join(target, 'crawl.json'));
  const out = carryArticles(crawl, opt.site, { topic: opt.topic });
  writeJson(path.join(target, 'carried.json'), out);
  console.log(`${out.carried.length} articles carried into ${opt.site}/content/articles; ${out.skipped.length} left.`);
} else if (cmd === 'confirm') {
  if (!opt.answers || !opt.by) fail('confirm needs --answers <file> and --by <stakeholder id>');
  const { confirmFacts } = await import('../src/confirm.js');
  const facts = readJson(path.join(target, 'facts.json'));
  const out = confirmFacts(facts, readJson(opt.answers), { by: opt.by });
  writeJson(opt.out || path.join(target, 'confirmed.json'), out);
  console.log(`${out.taken.length} facts confirmed or corrected by ${opt.by}; ${out.dropped.length} dropped; ${out.open.length} not answered, left out.`);
} else if (cmd === 'sample') {
  if (!opt.out) fail('sample needs --out <site folder>');
  const { writeSampleSite } = await import('../src/sample.js');
  const r = writeSampleSite(opt.out, { facts: readJson(path.join(target, 'facts.json')), crawl: readJson(path.join(target, 'crawl.json')), otherPages: !opt['brief-only'] });
  console.log(`A test site folder in ${opt.out}: ${r.offers} offer pages, ${r.carried.carried.length} articles under ${r.section}, ${r.pages.length} other pages at their old addresses. Its facts are unconfirmed: build it as a draft (node bin/build.js <site folder> --draft).`);
} else if (cmd === 'join') {
  if (!opt.site || !fs.existsSync(path.join(opt.site, 'site.json'))) fail('join needs --site <site folder> (one with a site.json)');
  const { joinRedirects } = await import('../src/map.js');
  const r = joinRedirects(opt.site, readJson(path.join(target, 'redirects.json')));
  console.log(`${r.added} redirect rules added to ${opt.site}/site.json (${r.kept} of its own kept, ${r.left} left out as already there or unfit). Build the site again to write them to its _redirects.`);
} else {
  fail(USAGE);
}
