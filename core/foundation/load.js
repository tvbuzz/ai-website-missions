// Reads one site's inputs and refuses anything a build should not start from.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import YAML from 'yaml';
import { BuildError, toDate } from './util.js';
import { pagePath } from './urls.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const schemaDir = path.join(here, '..', 'schema');
export const tokenTable = () => readJson(path.join(schemaDir, 'taste-tokens.json'));

function validator(schemaFile) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const isUrl = (s) => { try { return Boolean(new URL(s)); } catch { return false; } };
  ajv.addFormat('uri', isUrl);
  ajv.addFormat('date', (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)));
  ajv.addFormat('date-time', (s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)));
  ajv.addFormat('email', (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
  return ajv.compile(readJson(path.join(schemaDir, schemaFile)));
}

export function validate(schemaFile, data, label) {
  const v = validator(schemaFile);
  if (v(data)) return [];
  return v.errors.map((e) => `${label}${e.instancePath || ''}: ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}

export function parseFrontMatter(text, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new BuildError(`${file}: no front matter (the file must open with a --- block)`);
  let meta;
  try { meta = YAML.parse(m[1]) || {}; } catch (e) { throw new BuildError(`${file}: front matter is not valid YAML: ${e.message}`); }
  return { meta, body: m[2] };
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
}

const READY = ['ready', 'directions_shown', 'approved'];
export const PAGE_TEMPLATES = ['service', 'about', 'contact', 'landing', 'legal', 'thanks'];

export function loadSite(siteDir, { allowDraft = false } = {}) {
  const dir = path.resolve(siteDir);
  const need = (f) => { const p = path.join(dir, f); if (!fs.existsSync(p)) throw new BuildError(`${f} is missing in ${dir}`); return p; };
  const brief = readJson(need('brief.json'));
  const settings = readJson(need('site.json'));
  const problems = [...validate('brief.schema.json', brief, 'brief.json'), ...validate('site.schema.json', settings, 'site.json')];
  if (problems.length) throw new BuildError(problems);

  // The brief's own rule: no site is generated from one person's wishes, or while people still disagree.
  if (brief.kind !== 'merged') problems.push(`brief.json is a brief of kind "${brief.kind}"; a site is built only from a merged brief`);
  const open = (brief.conflicts || []).filter((c) => c.resolution.state === 'open').map((c) => c.id);
  if (open.length) problems.push(`brief.json has open conflicts (${open.join(', ')}); they must be settled or carried into directions first`);
  if (!READY.includes(brief.status) && !allowDraft) problems.push(`brief.json has status "${brief.status}"; a build needs one of: ${READY.join(', ')} (or the draft switch)`);
  if (problems.length) throw new BuildError(problems);

  const contentDir = path.join(dir, 'content');
  const read = (file) => {
    const rel = path.relative(dir, file);
    const { meta, body } = parseFrontMatter(fs.readFileSync(file, 'utf8'), rel);
    for (const k of ['title', 'description', 'updated']) if (!meta[k]) problems.push(`${rel}: front matter needs "${k}"`);
    if (meta.updated) try { toDate(meta.updated); } catch { problems.push(`${rel}: "updated" is not a date`); }
    return { ...meta, body, source: rel };
  };

  const home = read(need('content/home.md'));
  const pages = walk(path.join(contentDir, 'pages')).map(read);
  const articles = walk(path.join(contentDir, 'articles')).map((f) => ({ ...read(f), slug: path.basename(f, '.md') }));

  const topics = new Set(settings.topics.map((t) => t.slug));
  const people = new Set((settings.people || []).map((p) => p.id));
  const offers = new Set((settings.lead_offers || []).map((o) => o.key));
  const seen = new Map([['/', 'content/home.md']]);
  for (const p of pages) {
    if (!PAGE_TEMPLATES.includes(p.template)) problems.push(`${p.source}: template must be one of ${PAGE_TEMPLATES.join(', ')}`);
    try { p.path = pagePath(p.path); } catch (e) { problems.push(`${p.source}: ${e.message}`); continue; }
    if (seen.has(p.path)) problems.push(`${p.source}: the address ${p.path} is already used by ${seen.get(p.path)}`);
    seen.set(p.path, p.source);
    if (p.offer && !brief.offers.some((o) => o.id === p.offer)) problems.push(`${p.source}: the brief has no offer "${p.offer}"`);
    for (const k of [].concat(p.lead_offers || [])) if (!offers.has(k)) problems.push(`${p.source}: site.json has no lead offer "${k}"`);
  }
  for (const a of articles) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(a.slug)) problems.push(`${a.source}: the file name must be lower-case letters, digits and hyphens`);
    if (!a.date) problems.push(`${a.source}: front matter needs "date"`);
    else try { toDate(a.date); } catch { problems.push(`${a.source}: "date" is not a date`); }
    if (!Array.isArray(a.topics) || !a.topics.length) problems.push(`${a.source}: front matter needs at least one topic`);
    for (const t of a.topics || []) if (!topics.has(t)) problems.push(`${a.source}: site.json has no topic "${t}"`);
    for (const k of ['author', 'reviewer']) if (a[k] && a[k] !== 'team' && !people.has(a[k])) problems.push(`${a.source}: site.json has no person "${a[k]}" (${k})`);
    if (a.lead_offer && !offers.has(a.lead_offer)) problems.push(`${a.source}: site.json has no lead offer "${a.lead_offer}"`);
  }
  if (problems.length) throw new BuildError(problems);
  return { dir, brief, settings, home, pages, articles };
}
