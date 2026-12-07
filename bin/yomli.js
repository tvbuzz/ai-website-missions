#!/usr/bin/env node
// Yomli's articles on a client's site.
//
//   node bin/yomli.js import <site folder> <file.json | ->  [--no-build-check] [--no-images]
//   node bin/yomli.js release <site folder> <Yomli id>
//   node bin/yomli.js list <site folder>
//
// import    takes a file of articles in Yomli's shape (core/schema/yomli-article.schema.json),
//           "-" for what comes in on standard input, and writes each as an article file of the
//           site (core/articles-in.js): live, or held where the site waits for the client's yes
//           or where a build to publish would stop on it. Then it draws the social image of each
//           article it wrote live, where Playwright is on the machine.
// release   is the client's yes to a held article: it goes live, tried in a build first.
// list      shows every article from Yomli on the site, live and held, and why one waits.
//
// It writes into the site's folder and nowhere else. The site then goes out as every site does:
// node bin/build.js <site folder>, then the go-live module (publisher/).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { importArticles, releaseArticle, fromYomliOnSite } from '../core/articles-in.js';
import { siteRoot } from '../core/foundation/files.js';
import { BuildError } from '../core/foundation/util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const [command, siteArg, third] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flag = (f) => process.argv.includes(f);
const usage = 'Usage: node bin/yomli.js import <site folder> <file.json | -> [--no-build-check] [--no-images] | release <site folder> <id> | list <site folder>';

const LABEL = { live: 'live', updated: 'updated', held: 'held', unchanged: 'unchanged', kept: 'kept', refused: 'refused' };

function drawImages(siteDir, slugs) {
  if (!slugs.length || flag('--no-images')) return;
  try { createRequire(import.meta.url).resolve('playwright'); } catch {
    console.log(`  note: Playwright is not on this machine, so no social image was drawn for ${slugs.join(', ')}; each page shares the site's until it is: node bin/render-assets.js ${siteDir} --articles ${slugs.join(',')}`);
    return;
  }
  const run = spawnSync(process.execPath, [path.join(here, 'render-assets.js'), siteDir, '--articles', slugs.join(',')], { encoding: 'utf8' });
  if (run.status !== 0) console.log(`  note: the social images could not be drawn (${(run.stderr || run.stdout).trim().split('\n').at(-1)}); each page shares the site's until they are`);
  else console.log(`  drew the social image of ${slugs.join(', ')}`);
}

try {
  if (!command || !siteArg) throw new BuildError(usage);
  const siteDir = siteRoot(siteArg);
  if (command === 'import') {
    if (!third) throw new BuildError(usage);
    const text = third === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(third), 'utf8');
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new BuildError(`${third} is not valid JSON: ${e.message}`); }
    const { results, notes } = await importArticles({ siteDir, data, tryBuild: !flag('--no-build-check') });
    for (const r of results) {
      console.log(`${LABEL[r.state].padEnd(9)} ${r.id ?? '(no id)'}${r.file ? `  ${r.file}` : ''}${r.why ? `\n          ${r.why}` : ''}`);
      for (const n of r.notes || []) console.log(`          note: ${n}`);
    }
    for (const n of notes) console.log(`note: ${n}`);
    drawImages(siteDir, results.filter((r) => r.state === 'live' || r.state === 'updated').map((r) => r.slug));
    if (results.some((r) => r.state === 'refused')) process.exitCode = 3;
  } else if (command === 'release') {
    if (!third) throw new BuildError(usage);
    const r = await releaseArticle({ siteDir, id: third });
    console.log(`${LABEL[r.state].padEnd(9)} ${r.id}  ${r.file}${r.why ? `\n          ${r.why}` : ''}`);
    if (r.state === 'live') drawImages(siteDir, [r.slug]);
    if (r.state === 'held') process.exitCode = 3;
  } else if (command === 'list') {
    const all = [...fromYomliOnSite(siteDir).values()].sort((a, b) => String(b.meta.date).localeCompare(String(a.meta.date)));
    if (!all.length) console.log('No article from Yomli on this site.');
    for (const a of all) console.log(`${a.held ? 'held' : 'live'}  ${a.id}  ${a.meta.date}  ${a.meta.title}${a.held ? `\n      waits: ${a.meta.yomli?.held_because || 'no reason given'}` : ''}`);
  } else throw new BuildError(usage);
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
