// Reads one site's inputs and refuses anything a build should not start from.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import YAML from 'yaml';
import { BuildError, toDate, dayProblem, CONTROL } from './util.js';
import { pagePath } from './urls.js';
import { siteRoot, readInside, listInside } from './files.js';
import { yomliSettings } from './inbound/yomli.js';
import { briefPersonOf, authorOf } from './authors.js';

// What the lead store takes out of a line (lead-store/src/util.js): control characters but the
// line feed, and the marks that turn the text's direction.
const STORE_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const schemaDir = path.join(here, '..', 'schema');
export const tokenTable = () => readJson(path.join(schemaDir, 'taste-tokens.json'));

function newAjv() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const isUrl = (s) => { try { return Boolean(new URL(s)); } catch { return false; } };
  ajv.addFormat('uri', isUrl);
  // A day must be on the calendar: Date.parse reads 2026-02-30 as 2 March.
  ajv.addFormat('date', (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !dayProblem(s) && !Number.isNaN(Date.parse(s)));
  ajv.addFormat('date-time', (s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !dayProblem(s) && !Number.isNaN(Date.parse(s)));
  // The length is looked at first: on a very long string the pattern alone would run for minutes.
  ajv.addFormat('email', (s) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
  return ajv;
}
const validator = (schemaFile) => newAjv().compile(readJson(path.join(schemaDir, schemaFile)));

export function validate(schemaFile, data, label) {
  const v = validator(schemaFile);
  if (v(data)) return [];
  return v.errors.map((e) => `${label}${e.instancePath || ''}: ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}

// Front matter is YAML. Two things are settled here, before any template sees it:
//  - a number stays the text the author typed ("1.50" is not 1.5, "007" is not 7);
//  - a field left empty counts as left out.
// "lines" gives the line of the file on which each top-level field starts, for messages.
export function parseFrontMatter(text, file) {
  // Some editors put an unseen mark (a byte-order mark) before the first character.
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(text).replace(/^\uFEFF/, ''));
  if (!m) throw new BuildError(`${file}: no front matter (the file must open with a --- block)`);
  const lineCounter = new YAML.LineCounter();
  const doc = YAML.parseDocument(m[1], { lineCounter });
  if (doc.errors.length) throw new BuildError(`${file}: front matter is not valid YAML: ${doc.errors[0].message}`);
  YAML.visit(doc, { Scalar(_, node) { if (typeof node.value === 'number' || typeof node.value === 'bigint') node.value = typeof node.source === 'string' ? node.source : String(node.value); } });
  let meta;
  try { meta = doc.toJS() ?? {}; } catch (e) { throw new BuildError(`${file}: front matter is not valid YAML: ${e.message}`); }
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new BuildError(`${file}: front matter must be a list of named fields`);
  const dropEmpty = (v) => {
    if (Array.isArray(v)) v.forEach(dropEmpty);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (x === null || x === undefined || (typeof x === 'string' && x.trim() === '')) delete v[k]; else dropEmpty(x); }
  };
  dropEmpty(meta);
  const lines = {};
  // The block starts on the file's second line, after the opening ---.
  for (const item of YAML.isMap(doc.contents) ? doc.contents.items : []) {
    if (item.key?.range && YAML.isScalar(item.key)) lines[String(item.key.value)] ??= lineCounter.linePos(item.key.range[0]).line + 1;
  }
  return { meta, body: m[2], lines };
}

// What is in a field that should hold text, said so that the author can mend it.
function found(v) {
  if (v === null || v === undefined) return 'empty';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'object') return `a name with a value (${JSON.stringify(v).slice(0, 90)}): YAML reads a line with ": " in it that way, so put the whole line in quotes`;
  if (typeof v === 'boolean') return `the yes-or-no value ${v}; put it in quotes if it is meant as a word`;
  return `${typeof v} ${JSON.stringify(v)}`;
}
const WANT = { string: 'text', array: 'a list', object: 'a group of named fields', boolean: 'true or false', 'string,object': 'a person\'s id from site.json, "team", or the person written out (name, and optionally job_title, url and same_as)' };
const where = (pointer) => pointer.split('/').slice(1).map((s) => (/^\d+$/.test(s) ? `item ${Number(s) + 1}` : `"${s.replace(/~1/g, '/').replace(/~0/g, '~')}"`)).join(', ');

// The fields whose text must have a set form, in words an author can act on.
const short = (v) => { const t = JSON.stringify(v) ?? String(v); return t.length > 90 ? `${t.slice(0, 90)}… (${t.length} characters)` : t; };
function form(pointer) {
  const keys = pointer.split('/').slice(1).filter((k) => !/^\d+$/.test(k));
  const last = keys.at(-1);
  if (last === 'mark') return 'a short name: small letters, digits, "-" and "_", starting with a letter (for example pricing)';
  if (last === 'leave_out') return 'the name of a field, in small letters (for example eyebrow)';
  if (last === 'case') return 'the address of a case study page on this site, starting and ending with "/" (for example /case-studies/a-name/)';
  if (last === 'href' && keys.at(-2) === 'source') return 'an address on this site that starts and ends with "/" (for example /pricing/), or a full address that starts with https://';
  if (last === 'href') return 'an address on this site that starts and ends with "/" (for example /pricing/)';
  if (keys[0] === 'author' && (last === 'url' || last === 'same_as')) return 'a full address that starts with https:// (for example https://www.example.com/profile)';
  return 'the form its field takes in core/schema/content.schema.json';
}
// A fault of one of these kinds only says that a part inside did not fit: the part's own
// fault is in the list too, and is the one that is said.
const WRAPPERS = new Set(['allOf', 'anyOf', 'oneOf', 'if', 'not', '$ref']);

let contentAjv;
// Every field a template prints is typed in core/schema/content.schema.json. A field of
// the wrong type or the wrong form stops the build here, with the file and the field, before
// it can reach a page. No kind of fault is passed over: one that has no words of its own
// below is said in the checker's words.
export function frontMatterProblems(kind, meta, file) {
  if (!contentAjv) { contentAjv = newAjv(); contentAjv.addSchema(readJson(path.join(schemaDir, 'content.schema.json')), 'content'); }
  const check = contentAjv.getSchema(`content#/$defs/${kind}`);
  if (check(meta)) return [];
  const out = new Set();
  for (const e of check.errors) {
    const at = where(e.instancePath);
    const value = e.instancePath.split('/').slice(1).reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], meta);
    if (e.keyword === 'type') out.add(`${file}: front matter ${at || 'as a whole'} must be ${WANT[e.params.type] || e.params.type}, and is ${found(value)}`);
    else if (e.keyword === 'minLength') out.add(`${file}: front matter ${at} is empty`);
    else if (e.keyword === 'required') out.add(`${file}: front matter ${at ? `${at} ` : ''}needs "${e.params.missingProperty}"`);
    else if (e.keyword === 'enum') out.add(`${file}: front matter ${at} must be one of: ${e.params.allowedValues.join(', ')}`);
    else if (e.keyword === 'pattern') out.add(`${file}: front matter ${at} is ${short(value)}, and must be ${form(e.instancePath)}`);
    else if (e.keyword === 'additionalProperties') out.add(`${file}: front matter ${at ? `${at} ` : ''}has a field it does not take: "${e.params.additionalProperty}"`);
    else if (!WRAPPERS.has(e.keyword)) out.add(`${file}: front matter ${at || 'as a whole'} ${e.message}`);
  }
  return [...out];
}

// Every Markdown file under one folder of the site, by its path from the site folder.
function walk(root, relDir) {
  return listInside(root, relDir).flatMap((e) => (e.dir ? walk(root, e.rel) : e.name.endsWith('.md') ? [e.rel] : []));
}

// An author line names a person of site.json by id, the team, or a person written out in full.
// Written out, the name is all that is needed: the build never adds one.
function authorProblems(src, people) {
  const a = src.author;
  if (a === undefined || a === 'team') return [];
  if (typeof a === 'string') return people.has(a) ? [] : [`${src.source}: site.json has no person "${a}" (author). Name a person of site.json by id, write team, or write the person out: author: then name:, and optionally job_title:, url: and same_as:`];
  return a.name.trim() ? [] : [`${src.source}: front matter "author", "name" is empty`];
}

const READY = ['ready', 'directions_shown', 'approved'];
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
export const PAGE_TEMPLATES = ['service', 'about', 'contact', 'landing', 'legal', 'thanks', 'page', 'case_study', 'case_studies'];

export function loadSite(siteDir, { allowDraft = false } = {}) {
  const dir = siteRoot(siteDir);
  // No link anywhere in the folder, used or not: what is in a site's folder is the site's.
  const sweep = (rel) => { for (const e of listInside(dir, rel)) if (e.dir) sweep(e.rel); };
  sweep('.');
  const json = (f) => { const text = readInside(dir, f, 'utf8'); try { return JSON.parse(text); } catch (e) { throw new BuildError(`${f} is not valid JSON: ${e.message}`); } };
  const notes = [];
  // A control character that came in with pasted text is no part of the writing, and breaks a feed.
  const held = (n) => `held ${n} control character${n === 1 ? '' : 's'} (pasted with the text, never seen on a page); the build left ${n === 1 ? 'it' : 'them'} out`;
  const clean = (file) => {
    let n = 0;
    const walk = (v) => {
      if (typeof v === 'string') { const out = v.replace(CONTROL, ''); n += v.length - out.length; return out; }
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    const out = walk(json(file));
    if (n) notes.push(`${file} ${held(n)}`);
    return out;
  };
  const brief = clean('brief.json');
  const settings = clean('site.json');
  const problems = [...validate('brief.schema.json', brief, 'brief.json'), ...validate('site.schema.json', settings, 'site.json')];
  if (problems.length) throw new BuildError(problems);

  // The brief's own rule: no site is generated from one person's wishes, or while people still disagree.
  if (brief.kind !== 'merged') problems.push(`brief.json is a brief of kind "${brief.kind}"; a site is built only from a merged brief`);
  const open = (brief.conflicts || []).filter((c) => c.resolution.state === 'open').map((c) => c.id);
  if (open.length) problems.push(`brief.json has open conflicts (${open.join(', ')}); they must be settled or carried into directions first`);
  if (!READY.includes(brief.status) && !allowDraft && settings.draft !== true) problems.push(`brief.json has status "${brief.status}"; a build needs one of: ${READY.join(', ')} (or the draft switch)`);
  if (problems.length) throw new BuildError(problems);

  // The one person the brief names (company.person) is a person of the site, as the settings'
  // people are, unless the settings list them already: then the settings' entry stands, as it
  // does for every fact the settings confirm. The brief gives only what the client's people
  // said; nothing is added to it.
  const signer = briefPerson(brief, settings, problems);
  if (problems.length) throw new BuildError(problems);

  // Where a field stands, so that the author can go straight to it: "file, line 4".
  const lineOf = new Map();
  const at = (src, key) => { const n = lineOf.get(src)?.[key]; return n ? `${src}, line ${n}` : src; };
  // A date line that is no real day stops the build, said as what is wrong with it; null if it is a day.
  const notADate = (src, key, v) => {
    try { toDate(v, key); return null; } catch (e) { return `${at(src, key)}: "${key}" is not a date: ${e.message.replace(/^Not a date \([^)]*\): /, '')}`; }
  };
  const read = (kind) => (rel) => {
    const typedText = readInside(dir, rel, 'utf8');
    const raw = typedText.replace(CONTROL, '');
    if (raw !== typedText) notes.push(`${rel} ${held(typedText.length - raw.length)}`);
    const { meta, body, lines } = parseFrontMatter(raw, rel);
    lineOf.set(rel, lines);
    const typed = frontMatterProblems(kind, meta, rel);
    problems.push(...typed);
    for (const k of ['title', 'description', 'updated']) if (!meta[k]) problems.push(`${rel}: front matter needs "${k}"`);
    if (typeof meta.updated === 'string') { const bad = notADate(rel, 'updated', meta.updated); if (bad) problems.push(bad); }
    // "source" names the file from here on; a page's own source line (label, href) is kept beside it.
    return { ...meta, body, source: rel, sourceGiven: meta.source, raw };
  };

  const home = read('home')('content/home.md');
  const pages = walk(dir, 'content/pages').map(read('page')).map((p) => withProofFacts(p, brief));
  const articles = walk(dir, 'content/articles').map((f) => ({ ...read('article')(f), slug: path.basename(f, '.md') }))
    // The brief's person signs the company's articles only where the client said so, and only
    // an article that names no author: "team", a person named in the article and an article
    // from Yomli keep their own.
    .map((a) => { const author = authorOf(a, signer); return author === a.author ? a : { ...a, author }; });
  // A field of the wrong type is reported alone: what follows would only trip over it.
  if (problems.length) throw new BuildError(problems);

  const topics = new Set(settings.topics.map((t) => t.slug));
  const people = new Set((settings.people || []).map((p) => p.id));
  const offers = new Set((settings.lead_offers || []).map((o) => o.key));
  // The lead store keeps a site's offers by key, so two offers of one key would be one there.
  // And its download address must be one the store takes: https, with no name or password in it.
  // A title is taken as the store keeps it: no control character, no mark that turns the
  // text's direction, no line break, no blank at either end, and at most 150 long as the store
  // counts (JavaScript's length, where the schema counts letters). The store would change or
  // refuse anything else (lead-store/src/util.js, oneLine; the go-live module holds the same).
  for (const [i, o] of (settings.lead_offers || []).entries()) {
    if ((settings.lead_offers || []).findIndex((x) => x.key === o.key) < i) problems.push(`site.json: two lead offers have the key "${o.key}"; each needs its own, since the lead store knows an offer by its key alone`);
    const kept = String(o.title ?? '').replace(/\r\n?/g, '\n').replace(STORE_CONTROL, '').trim().replace(/\s*\n\s*/g, ' ');
    if (kept !== o.title || !kept || kept.length > 150) problems.push(`site.json: the title of lead offer "${o.key}" is not one the lead store keeps as it is: it needs words, at most 150 characters as the store counts them (a sign like an emoji counts two), and no control character, mark that turns the text's direction, line break or blank at either end`);
    if (o.download !== undefined) {
      let ok = false;
      try { const u = new URL(o.download); ok = u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 500; } catch { /* named below */ }
      if (!ok) problems.push(`site.json: the download of lead offer "${o.key}" is not an address the lead store takes: https, with no name or password in it, at most 500 characters`);
    }
  }
  // The home page's form and free download name an offer of the settings by its key, as a
  // page's and an article's do: a form's key that the settings lack is refused by the form's
  // function (a key not of the store's shape) or kept by the store as the sender's own word.
  const homeSections = [['', home.sections], ...Object.entries(home.directions || {}).map(([id, d]) => [` (directions: ${id})`, d?.sections])];
  for (const [where, sections] of homeSections) {
    for (const name of ['contact_form', 'lead_magnet']) {
      const k = sections?.[name]?.offer;
      if (k !== undefined && !offers.has(k)) problems.push(`content/home.md${where}: the section ${name} names the offer "${k}", and site.json has no lead offer of that key`);
    }
  }
  const seen = new Map([['/', 'content/home.md']]);
  // Words for one direction only must name a direction the brief has.
  const directionIds = (brief.directions || []).map((d) => d.id);
  // A direction's id names a folder of the draft handed over, and a disk may not tell capitals
  // apart: a plain name, and no two alike but for case.
  for (const id of directionIds) if (!PLAIN_ID.test(id)) problems.push(`brief.json: the direction id ${JSON.stringify(id)} is not a plain name. It names a folder of the drafts handed over, so it takes letters, digits, "-" and "_" alone, starts with a letter or a digit, and is at most 40 long (like "d1")`);
  for (const [i, id] of directionIds.entries()) {
    const before = directionIds.slice(0, i).find((x) => x.toLowerCase() === id.toLowerCase());
    if (before === id) problems.push(`brief.json: two directions have the id "${id}"; each needs its own`);
    else if (before !== undefined) problems.push(`brief.json: the direction ids "${before}" and "${id}" differ in capitals alone, and a disk may take them for one folder; each needs its own`);
  }
  for (const id of Object.keys(home.directions || {})) if (!directionIds.includes(id)) problems.push(`content/home.md: "directions" names "${id}", and the brief has no such direction (it has: ${directionIds.join(', ') || 'none'})`);
  for (const p of pages) {
    for (const id of Object.keys(p.directions || {})) if (!directionIds.includes(id)) problems.push(`${p.source}: "directions" names "${id}", and the brief has no such direction (it has: ${directionIds.join(', ') || 'none'})`);
    if (!PAGE_TEMPLATES.includes(p.template)) problems.push(`${p.source}: template must be one of ${PAGE_TEMPLATES.join(', ')}`);
    try { p.path = pagePath(p.path); } catch (e) { problems.push(`${p.source}: ${e.message}`); continue; }
    if (seen.has(p.path)) problems.push(`${p.source}: the address ${p.path} is already used by ${seen.get(p.path)}`);
    seen.set(p.path, p.source);
    // A case study may name the day it was first published; no other page takes one.
    if (p.date !== undefined) {
      if (p.template !== 'case_study') problems.push(`${p.source}: "date" is read on a case study alone; this page's template is ${p.template}. Leave it out`);
      else {
        const bad = notADate(p.source, 'date', p.date);
        if (bad) problems.push(bad);
        else if (p.updated && !notADate(p.source, 'updated', p.updated) && toDate(p.updated) < toDate(p.date)) problems.push(p.dateFrom ? `${p.source}: "updated" (${p.updated}) is earlier than the day ${p.dateFrom} gives as the case study's first publication (${p.date}). Set "updated" to the day the page last changed, or correct the day in the brief` : `${p.source}: "updated" is earlier than "date"`);
      }
    }
    // A case study may name who wrote it; no other page takes an author.
    if (p.author !== undefined) {
      if (p.template !== 'case_study') problems.push(`${p.source}: "author" is read on a case study alone; this page's template is ${p.template}. Leave it out`);
      else problems.push(...authorProblems(p, people));
    }
    if (p.offer && !brief.offers.some((o) => o.id === p.offer)) problems.push(`${p.source}: the brief has no offer "${p.offer}"`);
    for (const k of [].concat(p.lead_offers || [])) if (!offers.has(k)) problems.push(`${p.source}: site.json has no lead offer "${k}"`);
    if ([].concat(p.lead_offers || []).length > 10) problems.push(`${p.source}: "lead_offers" names more than ten offers, and the form's function refuses a form with more`);
    // The words of the thank-you pages the build makes for a download and a newsletter (core/foundation/next-steps.js).
    for (const k of Object.keys(p.after || {})) {
      if (p.template !== 'thanks') { problems.push(`${p.source}: "after" is read on the site's thank-you page alone; this page's template is ${p.template}`); break; }
      const o = (settings.lead_offers || []).find((x) => x.key === k);
      if (!['download', 'newsletter'].includes(k) && !(o && ['download', 'newsletter'].includes(o.kind))) problems.push(`${p.source}: "after" names "${k}", which is neither download, newsletter nor the key of a download or newsletter of site.json`);
    }
  }
  for (const a of articles) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(a.slug)) problems.push(`${a.source}: the file name must be lower-case letters, digits and hyphens`);
    if (!a.date) problems.push(`${a.source}: front matter needs "date"`);
    else {
      const bad = notADate(a.source, 'date', a.date);
      if (bad) problems.push(bad);
      else if (a.updated && !notADate(a.source, 'updated', a.updated) && toDate(a.updated) < toDate(a.date)) problems.push(`${a.source}: "updated" is earlier than "date"`);
    }
    if (!Array.isArray(a.topics) || !a.topics.length) problems.push(`${a.source}: front matter needs at least one topic`);
    for (const t of a.topics || []) if (!topics.has(t)) problems.push(`${a.source}: site.json has no topic "${t}"`);
    problems.push(...authorProblems(a, people));
    if (a.reviewer && a.reviewer !== 'team' && !people.has(a.reviewer)) problems.push(`${a.source}: site.json has no person "${a.reviewer}" (reviewer)`);
    if (a.lead_offer && !offers.has(a.lead_offer)) problems.push(`${a.source}: site.json has no lead offer "${a.lead_offer}"`);
  }
  // An article from Yomli is one file, found by Yomli's id (core/articles-in.js); the settings that take them must name what is there.
  problems.push(...yomliSettings(settings).problems);
  const fromYomli = new Map();
  for (const a of articles.filter((x) => x.yomli)) {
    const id = String(a.yomli.id);
    if (fromYomli.has(id)) problems.push(`${a.source} and ${fromYomli.get(id)} are both Yomli's article ${id}; one article is one file. Keep one`);
    else fromYomli.set(id, a.source);
  }
  if (problems.length) throw new BuildError(problems);
  return { dir, brief, settings, home, pages, articles, notes };
}

// A case study that stands on a line of the brief's proof takes the day it was first published
// (published) and who wrote it (author) from that line, where its own page gives neither. The
// client's people give them at the intake or at a review round; the page's own lines win, as
// the team wrote them on purpose. The page notes where each came from, for the build's words.
export function withProofFacts(page, brief) {
  if (page.template !== 'case_study' || page.proof == null) return page;
  const item = (brief.proof || []).find((x) => x.id === page.proof);
  if (!item || (item.published === undefined && item.author === undefined)) return page;
  const out = { ...page };
  if (page.date === undefined && item.published !== undefined) { out.date = item.published; out.dateFrom = `the brief's proof line ${item.id}`; }
  if (page.author === undefined && item.author !== undefined) {
    const a = item.author;
    out.author = { name: a.name, ...(a.job_title ? { job_title: a.job_title } : {}), ...(a.profiles?.length ? { same_as: [...a.profiles] } : {}) };
    out.authorFrom = `the brief's proof line ${item.id}`;
  }
  return out;
}

// The brief's person, joined to the settings' people. Returns the id of the person who signs
// articles that name no author, or null.
export function briefPerson(brief, settings, problems) {
  const b = briefPersonOf(brief, settings);
  if (!b) return null;
  if (b.clash) { problems.push(`brief.json: the brief's person ${b.name} would take the id "${b.id}", which is site.json's person ${b.clash.name}. Give the settings' person another id, or name the brief's person as site.json does if it is them`); return null; }
  if (!b.listed) settings.people = [...(settings.people || []), b.person];
  return b.signs ? b.person.id : null;
}
