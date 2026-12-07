// The changes a client can ask for, as operations on content and settings.
//
// A client's design is a theme on the generator's building blocks, so an edit
// here changes words, lists, links, pictures and a short list of settings. It
// never writes HTML, styles or script, and it cannot reach the keys that decide
// where the site lives, where its forms post, which trackers it loads or which
// addresses it forwards.
//
// Each function takes the site as read from one version and the caller's
// arguments, and returns { changes, summary, result }: the files to write, one
// sentence for the version log, and what to tell the assistant. Nothing is
// stored here; tools.js tries a build of the result first and only then makes
// the new version.
import path from 'node:path';
import { imageSize } from 'image-size';
import { InputError, plainText, markdownText, markdownFits, markdownImages, markdownLinks, altForMarkdown, slugify, pageAddress, linkTarget, LIBRARY_PATH } from './text.js';
import { postPeople, postAuthor } from './signing.js';
import { NEXT_KINDS, NEXT_WORDS } from './next-steps.js';
import { HOME, SETTINGS, LIBRARY, pageFile, postFile, archivedPageFile, archivedPostFile, composeDoc, findPage, findPost, mustFindPage, mustFindPost, knownPaths, libraryImages, sameImage, normalPath } from './content.js';

const clone = (v) => structuredClone(v);
const has = (o, k) => o != null && Object.hasOwn(o, k) && o[k] !== undefined;
const list = (v, name, max = 30) => {
  if (!Array.isArray(v)) throw new InputError(`"${name}" must be a list.`);
  if (v.length > max) throw new InputError(`"${name}" has ${v.length} entries; the most is ${max}.`);
  return v;
};
const obj = (v, name) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new InputError(`"${name}" must be an object with named fields.`);
  return v;
};
const only = (o, allowed, name) => {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length) throw new InputError(`"${name}" has ${extra.map((k) => `"${k}"`).join(', ')}, which cannot be set here. It takes: ${allowed.join(', ')}.`);
};
const settingsFile = (settings) => ({ path: SETTINGS, data: `${JSON.stringify(settings, null, 2)}\n` });

// ---- text fields ------------------------------------------------------------

const DESCRIPTION = { min: 50, max: 170 };
function description(value, name = 'description') {
  const s = plainText(value, name, { max: 400 });
  if (s.length < DESCRIPTION.min || s.length > DESCRIPTION.max) throw new InputError(`"${name}" is the line shown under the title in search results. It must be between ${DESCRIPTION.min} and ${DESCRIPTION.max} characters; this one is ${s.length}.`);
  if (/[*`[\]]/.test(s)) throw new InputError(`"${name}" is shown as plain words in search results; leave out Markdown marks such as * \` [ ].`);
  return s;
}
const TEXT = {
  title: (v, n) => plainText(v, n, { min: 3, max: 120 }),
  description,
  headline: (v, n) => plainText(v, n, { min: 3, max: 160 }),
  lead: (v, n) => plainText(v, n, { max: 400 }),
  eyebrow: (v, n) => plainText(v, n, { max: 60 }),
};
const faqItem = (it, name) => {
  obj(it, name); only(it, ['question', 'answer', 'q', 'a'], name);
  return { q: plainText(it.question ?? it.q, `${name}.question`, { min: 3, max: 200 }), a: plainText(it.answer ?? it.a, `${name}.answer`, { min: 3, max: 1200 }) };
};

// Keys whose values name things (a template, a person, a file) and are not words on a page.
const NAMES = new Set(['template', 'path', 'offer', 'updated', 'date', 'topics', 'author', 'reviewer', 'lead_offer', 'lead_offers', 'image', 'src', 'href', 'chrome', 'noindex', 'slug', 'kind', 'key', 'id', 'service_type']);

// No text on a site is longer than this (see markdownText). A find-and-replace
// is held to it at every step, before the new text is made: twenty steps that
// each multiply the text would otherwise use up the server's memory, and that
// ends the process, for every site.
const LONGEST = 60000;
const grown = (text, times, find, replace) => text.length + times * (replace.length - find.length);

function replaceInWords(value, find, replace, hits, where) {
  if (typeof value === 'string') {
    const n = value.split(find).length - 1;
    if (!n) return value;
    hits.push({ where, times: n });
    if (grown(value, n, find, replace) > 2000) throw new InputError(`"${where}" would be ${grown(value, n, find, replace)} characters long after that replacement; the most it can be is 2000.`);
    return plainText(value.split(find).join(replace), where, { max: 2000, multiline: true });
  }
  if (Array.isArray(value)) return value.map((x) => replaceInWords(x, find, replace, hits, where));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, NAMES.has(k) ? x : replaceInWords(x, find, replace, hits, where ? `${where}.${k}` : k)]));
  return value;
}

// Exact find-and-replace in one page's or post's words. Returns the new meta
// and body, and where it struck.
function replaceText(meta, body, pairs, what) {
  let m = meta, b = body;
  const report = [];
  for (const [i, pair] of list(pairs, 'replace_text', 20).entries()) {
    obj(pair, `replace_text[${i}]`); only(pair, ['find', 'replace'], `replace_text[${i}]`);
    const find = pair.find, replace = pair.replace;
    if (typeof find !== 'string' || find.length < 2) throw new InputError(`replace_text[${i}].find must be the exact words to look for (at least 2 characters).`);
    if (typeof replace !== 'string') throw new InputError(`replace_text[${i}].replace must be text (it may be empty, to delete the words).`);
    if (find.length > LONGEST || replace.length > LONGEST) throw new InputError(`replace_text[${i}] is longer than any text on the site can be (${LONGEST} characters).`);
    const hits = [];
    m = replaceInWords(m, find, replace, hits, '');
    const n = b.split(find).length - 1;
    if (n && grown(b, n, find, replace) > LONGEST) throw new InputError(`"main text" would be ${grown(b, n, find, replace)} characters long after replace_text[${i}]; the most it can be is ${LONGEST}.`);
    if (n) { b = b.split(find).join(replace); hits.push({ where: 'main text', times: n }); }
    if (!hits.length) throw new InputError(`${what} does not contain "${find.slice(0, 120)}". The words must match exactly, letter for letter, with the same punctuation and capitals. Read the text first (get_page or get_post) and copy the passage from there; find_text shows where a phrase appears across the site.`);
    report.push({ find, replaced: hits.reduce((s, h) => s + h.times, 0), in: hits.map((h) => h.where) });
  }
  return { meta: m, body: b, report };
}

// ---- links and pictures inside Markdown --------------------------------------

const FILES_ANYONE_MAY_LINK = new Set(['/feed.xml', '/feed.json', '/llms.txt', '/sitemap.xml']);
function checkInternalLink(href, known, where) {
  if (!href.startsWith('/')) return;
  const bare = href.split('#')[0].split('?')[0];
  if (FILES_ANYONE_MAY_LINK.has(bare)) return;
  if (!known.has(normalPath(bare))) throw new InputError(`${where} links to ${bare}, and the site has no page there. Its pages are: ${[...known].filter((p) => !p.includes('/topics/')).join(', ')}.`);
}

function body(value, name, site, { known = knownPaths(site), images = true } = {}) {
  const md = markdownText(value, name, { images });
  for (const l of markdownLinks(md)) checkInternalLink(l.href, known, `"${name}"`);
  const names = libraryImages(site).map((i) => i.name);
  for (const img of markdownImages(md)) {
    if (!names.some((n) => sameImage(n, img.rel))) throw new InputError(`"${name}" shows the image "${img.rel}", which is not in the site's library. The library holds: ${names.filter((n) => n.startsWith('img/')).join(', ') || '(no photos yet)'}. Add a photo with swap_image first.`);
    if (altForMarkdown(img.alt).length < 3) throw new InputError(`"${name}" shows the image "${img.rel}" without a description. Write what the picture shows between the square brackets: ![An assessor on a roof](${img.rel}).`);
  }
  return md;
}

// Takes links to `target` out of a Markdown text, keeping the words.
function unlink(md, target) {
  let out = md, n = 0;
  for (const l of markdownLinks(md)) {
    if (normalPath(l.href.split('#')[0].split('?')[0]) !== target || !l.href.startsWith('/')) continue;
    if (!out.includes(l.raw)) continue;
    out = out.split(l.raw).join(l.text);
    n += 1;
  }
  return { md: out, n };
}

// A page or post that leaves the site takes its links with it: menu, footer,
// buttons and the links inside other texts. Returns the files that change and
// what was done, so the assistant can tell the client.
function removeLinksTo(site, target, { skipFile } = {}) {
  const changes = [], notes = [];
  const settings = clone(site.settings);
  let touched = false;
  const nav = [];
  for (const entry of settings.navigation) {
    const kids = (entry.children || []).filter((c) => normalPath(c.href) !== target);
    const lostKids = (entry.children || []).length - kids.length;
    if (normalPath(entry.href) === target) {
      touched = true;
      if (kids.length) { nav.push({ ...entry, href: kids[0].href, children: kids }); notes.push(`The menu entry "${entry.label}" now leads to ${kids[0].href}.`); } else notes.push(`The menu entry "${entry.label}" was removed.`);
      continue;
    }
    if (lostKids) { touched = true; notes.push(`"${entry.label}" in the menu lost its link to ${target}.`); }
    const next = { ...entry };
    if (kids.length) next.children = kids; else delete next.children;
    nav.push(next);
  }
  if (!nav.length) throw new InputError('That would leave the menu empty. Change the menu first with update_settings.');
  settings.navigation = nav;
  if (settings.footer?.columns) {
    const cols = settings.footer.columns.map((c) => ({ ...c, links: c.links.filter((l) => normalPath(l.href) !== target) }));
    if (JSON.stringify(cols) !== JSON.stringify(settings.footer.columns)) { touched = true; notes.push(`The footer lost its link to ${target}.`); }
    settings.footer.columns = cols.filter((c) => c.links.length);
  }
  if (settings.actions?.secondary?.some((h) => normalPath(h) === target)) { settings.actions.secondary = settings.actions.secondary.filter((h) => normalPath(h) !== target); touched = true; }
  // The next steps the settings name: a kind of page stops offering it, and a topic that led to
  // it leads to the site's first service again.
  const ns = settings.next_steps;
  if (ns) {
    const isIt = (x) => typeof x === 'string' && x.startsWith('/') && normalPath(x) === target;
    for (const [kind, steps] of Object.entries(ns)) {
      if (kind === 'services' || !Array.isArray(steps) || !steps.some(isIt)) continue;
      const kept = steps.filter((x) => !isIt(x));
      if (kept.length) ns[kind] = kept; else delete ns[kind];
      touched = true; notes.push(`${kind.replace(/_/g, ' ')} pages no longer offer ${target} as their next step.`);
    }
    for (const [slug, to] of Object.entries(ns.services || {})) if (isIt(to)) { delete ns.services[slug]; touched = true; notes.push(`Articles on the topic "${slug}" now lead to the site's first service in place of ${target}.`); }
    if (ns.services && !Object.keys(ns.services).length) delete ns.services;
    if (!Object.keys(ns).length) delete settings.next_steps;
  }
  if (touched) changes.push(settingsFile(settings));

  const docs = [{ file: HOME, doc: site.home, name: 'the home page' }, ...site.pages.map((p) => ({ file: p.file, doc: p, name: `the page ${p.path}` })), ...site.posts.map((p) => ({ file: p.file, doc: p, name: `the post "${p.meta.title}"` }))];
  for (const { file, doc, name } of docs) {
    if (file === skipFile) continue;
    const meta = clone(doc.meta);
    let hit = false;
    for (const key of ['routes', 'next']) {
      if (!Array.isArray(meta[key])) continue;
      const kept = meta[key].filter((l) => normalPath(l.href) !== target);
      if (kept.length !== meta[key].length) { hit = true; if (kept.length) meta[key] = kept; else delete meta[key]; notes.push(`A link to ${target} was removed from ${name}.`); }
    }
    const { md, n } = unlink(doc.body, target);
    if (n) { hit = true; notes.push(`${name} still mentions it in its text; the link was removed and the words were kept. Read that passage (get_page or get_post) and reword it if it no longer makes sense.`); }
    if (hit) changes.push({ path: file, data: composeDoc(meta, md) });
  }
  return { changes, notes, settings };
}

// ---- pages ------------------------------------------------------------------

const NEW_PAGE_TEMPLATES = ['landing', 'service', 'legal'];
const RESERVED = /^\/(api|assets|404|topics|page)\//;

const HOME_SECTIONS = {
  hero: { eyebrow: 't60', headline: 't160', lead: 't400', stats: 'stats', image: 'picture' },
  proof_bar: { heading: 't160' },
  problem: { eyebrow: 't60', heading: 't160', lead: 't400', items: 'items' },
  offers: { eyebrow: 't60', heading: 't160', lead: 't400' },
  method: { eyebrow: 't60', heading: 't160', lead: 't400', steps: 'items' },
  results: { eyebrow: 't60', heading: 't160', lead: 't400', stats: 'stats' },
  case_studies: { eyebrow: 't60', heading: 't160', lead: 't400', items: 'items' },
  insights: { eyebrow: 't60', heading: 't160', lead: 't400', link_label: 't60' },
  about: { eyebrow: 't60', heading: 't160', lead: 't400', text: 'md', link_label: 't60' },
  team: { eyebrow: 't60', heading: 't160', lead: 't400' },
  faq: { heading: 't160', items: 'faq' },
  cta_band: { heading: 't160', text: 't400' },
  contact_form: { eyebrow: 't60', heading: 't160', lead: 't400', offer: 'offer' },
  lead_magnet: { heading: 't160', lead: 't400', offer: 'offer' },
  newsletter: { heading: 't160', text: 't400', offer: 'offer' },
};

function sectionValue(kind, value, name, site) {
  if (value === null) return undefined;
  if (kind === 'picture') {
    obj(value, name); only(value, ['src', 'alt'], name);
    if (typeof value.src !== 'string') throw new InputError(`"${name}.src" is needed: the library name of the picture, such as img/site-survey.jpg (list_images shows them). To take the picture out, give "${name}": null.`);
    return homePicture(site, value.src, value.alt, `"${name}"`);
  }
  if (kind.startsWith('t')) return plainText(value, name, { max: Number(kind.slice(1)) });
  if (kind === 'md') return body(value, name, site, { images: false });
  if (kind === 'offer') return leadOfferKey(site, value, name);
  if (kind === 'faq') return list(value, name).map((it, i) => faqItem(it, `${name}[${i}]`));
  if (kind === 'stats') return list(value, name, 6).map((it, i) => { obj(it, `${name}[${i}]`); only(it, ['value', 'label'], `${name}[${i}]`); return { value: plainText(String(it.value), `${name}[${i}].value`, { min: 1, max: 20 }), label: plainText(it.label, `${name}[${i}].label`, { min: 2, max: 120 }) }; });
  if (kind === 'items') return list(value, name, 8).map((it, i) => { obj(it, `${name}[${i}]`); only(it, ['title', 'text', 'result'], `${name}[${i}]`); return { title: plainText(it.title, `${name}[${i}].title`, { min: 2, max: 120 }), ...(has(it, 'text') ? { text: plainText(it.text, `${name}[${i}].text`, { max: 500 }) } : {}), ...(has(it, 'result') ? { result: plainText(it.result, `${name}[${i}].result`, { max: 200 }) } : {}) }; });
  throw new Error(`unknown kind ${kind}`);
}

function leadOfferKey(site, value, name = 'lead_offer') {
  const offers = site.settings.lead_offers || [];
  const key = String(value ?? '').trim();
  const found = offers.find((o) => o.key === key) || offers.find((o) => o.title.toLowerCase() === key.toLowerCase() || o.button.toLowerCase() === key.toLowerCase());
  if (!found) throw new InputError(`"${name}": the site has no form offer "${key}". It has: ${offers.map((o) => `${o.key} ("${o.title}")`).join(', ') || '(none)'}.`);
  return found.key;
}

const PAGE_ARGS = ['path', 'action', 'template', 'title', 'description', 'headline', 'lead', 'eyebrow', 'body', 'replace_text', 'add_faq', 'remove_faq', 'lead_offer', 'sections', 'redirect_to', 'note'];

export function editPage(site, args, { today }) {
  only(args, PAGE_ARGS, 'edit_page');
  const action = args.action || 'change';
  if (!['change', 'create', 'remove', 'restore'].includes(action)) throw new InputError('"action" is one of: change, create, remove, restore.');
  if (typeof args.path !== 'string') throw new InputError('"path" is needed: the page\'s address, such as /about/. The home page is /.');
  if (action === 'create') return createPage(site, args, { today });
  if (action === 'restore') return restorePage(site, args, { today });
  const found = mustFindPage(site, args.path);
  if (action === 'remove') return removePage(site, found, args);
  if (has(args, 'template')) throw new InputError('A page keeps the template it was made with; "template" is only for action "create".');
  if (has(args, 'redirect_to')) throw new InputError('"redirect_to" is only for action "remove".');
  return found.kind === 'home' ? changeHome(site, args, { today }) : changePage(site, found.doc, args, { today });
}

function applyFaq(current, args) {
  let faq = clone(current || []);
  const done = [];
  if (has(args, 'remove_faq')) {
    for (const q of list(args.remove_faq, 'remove_faq')) {
      const i = faq.findIndex((f) => f.q.trim().toLowerCase() === String(q).trim().toLowerCase());
      if (i < 0) throw new InputError(`remove_faq: there is no question "${String(q).slice(0, 100)}". The questions are: ${faq.map((f) => `"${f.q}"`).join(', ') || '(none)'}.`);
      faq.splice(i, 1); done.push('removed a question');
    }
  }
  if (has(args, 'add_faq')) {
    for (const [i, it] of list(args.add_faq, 'add_faq').entries()) {
      const item = faqItem(it, `add_faq[${i}]`);
      if (faq.some((f) => f.q.trim().toLowerCase() === item.q.toLowerCase())) throw new InputError(`add_faq: the question "${item.q}" is already there. To change its answer, use replace_text.`);
      faq.push(item); done.push(`added the question "${item.q}"`);
    }
  }
  if (faq.length > 20) throw new InputError('A page takes 20 questions at most.');
  return { faq, done };
}

function changePage(site, page, args, { today }) {
  let meta = clone(page.meta), text = page.body;
  const did = [];
  for (const k of Object.keys(TEXT)) if (has(args, k)) { meta[k] = TEXT[k](args[k], k); did.push(k === 'lead' ? 'opening lines' : k); }
  if (has(args, 'body')) { text = body(args.body, 'body', site); did.push('main text'); }
  let replaced;
  if (has(args, 'replace_text')) {
    const r = replaceText(meta, text, args.replace_text, `The page ${page.path}`);
    meta = r.meta; text = body(r.body, 'main text', site); replaced = r.report;
    if (meta.description !== page.meta.description) description(meta.description);
    did.push(`${replaced.reduce((s, x) => s + x.replaced, 0)} passage(s) reworded`);
  }
  if (has(args, 'add_faq') || has(args, 'remove_faq')) {
    if (!['service', 'about', 'contact', 'landing'].includes(meta.template)) throw new InputError(`A "${meta.template}" page shows no questions and answers.`);
    const r = applyFaq(meta.faq, args);
    if (r.faq.length) meta.faq = r.faq; else delete meta.faq;
    did.push(...r.done);
  }
  if (has(args, 'lead_offer') || args.lead_offer === null) {
    if (!['service', 'landing', 'contact'].includes(meta.template)) throw new InputError(`A "${meta.template}" page has no place for a form. A landing or service page has.`);
    if (args.lead_offer === null || args.lead_offer === '') { delete meta.lead_offers; did.push('form removed'); } else { meta.lead_offers = [leadOfferKey(site, args.lead_offer)]; did.push(`form "${meta.lead_offers[0]}"`); }
  }
  if (has(args, 'sections')) throw new InputError('"sections" is for the home page (path "/") only.');
  if (!did.length) throw new InputError('Nothing to change was given. Name at least one of: title, description, headline, lead, eyebrow, body, replace_text, add_faq, remove_faq, lead_offer.');
  meta.updated = today;
  return {
    changes: [{ path: page.file, data: composeDoc(meta, text) }],
    summary: `Changed the page ${page.path}: ${did.join(', ')}`,
    result: { page: page.path, changed: did, ...(replaced ? { replace_text: replaced } : {}) },
  };
}

function changeHome(site, args, { today }) {
  let meta = clone(site.home.meta);
  const sections = meta.sections || {};
  const did = [];
  if (has(args, 'body')) throw new InputError('The home page has no single main text. It is made of sections; get_page with path "/" lists them, and "sections" changes them.');
  if (has(args, 'lead_offer')) throw new InputError('On the home page the form belongs to the contact_form section: use sections: { "contact_form": { "offer": "..." } }.');
  if (has(args, 'title')) { meta.title = TEXT.title(args.title, 'title'); did.push('title'); }
  if (has(args, 'description')) { meta.description = description(args.description); did.push('description'); }
  // The words a client means by "the headline of the home page" are the hero's.
  const hero = {};
  for (const k of ['headline', 'lead', 'eyebrow']) if (has(args, k)) hero[k] = args[k];
  const wanted = { ...(has(args, 'sections') ? obj(args.sections, 'sections') : {}) };
  if (Object.keys(hero).length) wanted.hero = { ...(wanted.hero || {}), ...hero };
  for (const [name, fields] of Object.entries(wanted)) {
    const spec = HOME_SECTIONS[name];
    if (!spec || !has(sections, name)) throw new InputError(`The home page has no section "${name}". Its sections are: ${Object.keys(sections).join(', ')}. Which sections a home page has, and their order, is part of the design and is not changed here.`);
    obj(fields, `sections.${name}`);
    only(fields, Object.keys(spec), `sections.${name}`);
    for (const [k, v] of Object.entries(fields)) {
      const value = sectionValue(spec[k], v, `sections.${name}.${k}`, site);
      if (value === undefined) delete sections[name][k]; else sections[name][k] = value;
      did.push(`${name} ${k}`);
    }
  }
  if (!sections.hero?.headline) throw new InputError('The home page needs its headline (sections.hero.headline).');
  // The main picture is one for the whole site: a direction's own picture, or its leaving the
  // picture out, would hide the client's choice, so both go with it.
  const picture = has(wanted.hero, 'image') || wanted.hero?.image === null;
  if (picture) {
    if (!has(sections.hero, 'image') && !has(site.home.meta.sections?.hero || {}, 'image') && !directionPictures(meta)) throw new InputError('The home page has no main picture to take out.');
    clearDirectionPictures(meta);
  }
  let replaced;
  if (has(args, 'replace_text')) {
    const r = replaceText({ ...meta, sections }, '', args.replace_text, 'The home page');
    meta = r.meta; replaced = r.report;
    if (meta.description !== site.home.meta.description) description(meta.description);
    did.push(`${replaced.reduce((s, x) => s + x.replaced, 0)} passage(s) reworded`);
  } else meta.sections = sections;
  if (has(args, 'add_faq') || has(args, 'remove_faq')) {
    if (!has(meta.sections, 'faq')) throw new InputError('The home page has no questions section.');
    const r = applyFaq(meta.sections.faq.items, args);
    meta.sections.faq.items = r.faq; did.push(...r.done);
  }
  if (!did.length) throw new InputError('Nothing to change was given. For the home page name headline, lead, eyebrow, title, description, sections, replace_text, add_faq or remove_faq.');
  meta.updated = today;
  return {
    changes: [{ path: HOME, data: composeDoc(meta, site.home.body) }],
    summary: `Changed the home page: ${did.join(', ')}`.replace('hero image', 'main picture'),
    result: { page: '/', changed: did.map((d) => (d === 'hero image' ? 'main picture' : d)), ...(replaced ? { replace_text: replaced } : {}) },
    ...(picture ? { expect: { homePicture: Boolean(meta.sections.hero.image) } } : {}),
  };
}

function createPage(site, args, { today }) {
  const address = pageAddress(args.path);
  if (address === '/') throw new InputError('The home page exists already; change it with action "change".');
  if (address.startsWith(site.articlesPath)) throw new InputError(`Addresses under ${site.articlesPath} belong to posts. Use save_post to write a post.`);
  if (RESERVED.test(address) || address.split('/').filter(Boolean).length > 3) throw new InputError(`${address} is not an address a page can have. Use one short word group, such as /spring-offer/.`);
  if (knownPaths(site).has(address)) throw new InputError(`There is already a page at ${address}. Change it with action "change", or pick another address.`);
  const template = args.template || 'landing';
  if (!NEW_PAGE_TEMPLATES.includes(template)) throw new InputError(`A new page is one of: landing (words and, if you name lead_offer, a form beside them), service (a service the business sells, with a call to action below), legal (plain text). "${template}" is not one of them.`);
  for (const k of ['title', 'description']) if (!has(args, k)) throw new InputError(`A new page needs "${k}".`);
  for (const k of ['replace_text', 'remove_faq', 'sections', 'redirect_to']) if (has(args, k)) throw new InputError(`"${k}" makes no sense for a new page.`);
  const slug = address.split('/').filter(Boolean).join('-');
  if (site.pages.some((p) => p.slug === slug) || site.archivedPages.some((p) => p.slug === slug)) throw new InputError(`The name "${slug}" is taken by another page, live or removed. Pick another address${site.archivedPages.some((p) => p.slug === slug) ? ', or bring the old page back with action "restore"' : ''}.`);
  const meta = { template, path: address, title: TEXT.title(args.title, 'title'), description: description(args.description) };
  for (const k of ['eyebrow', 'headline', 'lead']) if (has(args, k)) meta[k] = TEXT[k](args[k], k);
  meta.updated = today;
  if (has(args, 'lead_offer') && args.lead_offer) {
    if (template === 'legal') throw new InputError('A legal page has no place for a form. Make it a landing page.');
    meta.lead_offers = [leadOfferKey(site, args.lead_offer)];
  }
  if (has(args, 'add_faq')) {
    if (template === 'legal') throw new InputError('A legal page shows no questions and answers.');
    meta.faq = applyFaq([], args).faq;
  }
  const text = has(args, 'body') ? body(args.body, 'body', site) : '';
  if (!text && !meta.lead) throw new InputError('A new page needs words: give "body" (Markdown), or at least "lead".');
  return {
    changes: [{ path: pageFile(slug), data: composeDoc(meta, text) }],
    summary: `Added the page ${address} ("${meta.title}")`,
    result: { page: address, created: true, template, form: meta.lead_offers?.[0] || null, note: 'The page is not in the menu. If the client wants it there, add it with update_settings (add_menu_link).' },
  };
}

function dependents(site, target) {
  const s = site.settings, why = [];
  for (const [k, v] of Object.entries(s.legal || {})) if (normalPath(v) === target) why.push(`it is the site's ${k.replace(/_/g, ' ')} page, which every page links in its footer`);
  if (normalPath(s.forms?.thanks) === target) why.push('every form sends its visitor there afterwards');
  if (normalPath(s.actions?.primary) === target) why.push('the main button of every page leads there');
  for (const o of s.lead_offers || []) if (o.page && normalPath(o.page) === target) why.push(`it is the page of the offer "${o.title}"`);
  return why;
}

function removePage(site, found, args) {
  if (found.kind === 'home') throw new InputError('The home page cannot be removed.');
  const page = found.doc;
  for (const k of PAGE_ARGS) if (!['path', 'action', 'redirect_to', 'note'].includes(k) && has(args, k)) throw new InputError(`To remove a page give only "path", "action" and, if wanted, "redirect_to". "${k}" does not belong.`);
  const why = dependents(site, page.path);
  if (why.length) throw new InputError(`The page ${page.path} cannot be removed: ${why.join('; ')}. Its words can still be changed.`);
  const { changes, notes, settings } = removeLinksTo(site, page.path, { skipFile: page.file });
  changes.push({ path: page.file, remove: true }, { path: archivedPageFile(page.slug), data: composeDoc(page.meta, page.body) });
  let forwarded = null;
  if (has(args, 'redirect_to')) {
    const to = pageAddress(args.redirect_to, 'redirect_to');
    const known = knownPaths(site); known.delete(page.path);
    if (!known.has(to)) throw new InputError(`redirect_to: the site has no page at ${to}.`);
    settings.redirects = [...(settings.redirects || []).filter((r) => r.from !== page.path), { from: page.path, to, status: 301 }];
    const at = changes.findIndex((c) => c.path === SETTINGS);
    if (at >= 0) changes[at] = settingsFile(settings); else changes.push(settingsFile(settings));
    forwarded = to;
  }
  const offer = page.meta.offer && site.brief.offers?.find((o) => o.id === page.meta.offer);
  if (offer) notes.push(`The home page still names "${offer.name}" in its list of services, now without a link. That list comes from the site's brief, which cannot be changed through this connection; tell the client it needs the studio.`);
  return {
    changes,
    summary: `Took the page ${page.path} ("${page.meta.title}") off the site`,
    result: { page: page.path, removed: true, forwards_to: forwarded, visitors: forwarded ? `Anyone who opens ${page.path} is sent to ${forwarded}.` : `Anyone who opens ${page.path} will see the "page not found" page. Give redirect_to to send them somewhere instead.`, also: notes, kept: 'The page is kept in the site\'s archive and in every earlier version; action "restore" brings it back.' },
  };
}

function restorePage(site, args, { today }) {
  const address = pageAddress(args.path);
  const old = site.archivedPages.find((p) => normalPath(p.meta.path) === address);
  if (!old) throw new InputError(`No removed page had the address ${address}. Removed pages: ${site.archivedPages.map((p) => normalPath(p.meta.path)).join(', ') || '(none)'}.`);
  if (knownPaths(site).has(address)) throw new InputError(`There is a page at ${address} now, so the old one cannot come back to that address.`);
  const settings = clone(site.settings);
  const changes = [{ path: archivedPageFile(old.slug), remove: true }, { path: pageFile(old.slug), data: composeDoc({ ...old.meta, updated: today }, old.body) }];
  if ((settings.redirects || []).some((r) => r.from === address)) { settings.redirects = settings.redirects.filter((r) => r.from !== address); changes.push(settingsFile(settings)); }
  return { changes, summary: `Brought the page ${address} back`, result: { page: address, restored: true, note: 'Its links in the menu and the footer were not put back. Add them with update_settings if the client wants them.' } };
}

// ---- posts ------------------------------------------------------------------

const POST_ARGS = ['slug', 'title', 'description', 'body', 'topics', 'author', 'reviewer', 'in_short', 'add_faq', 'remove_faq', 'lead_offer', 'image', 'image_description', 'replace_text', 'date', 'remove', 'redirect_to', 'note'];

function topicsFor(site, value) {
  const all = site.settings.topics;
  const out = list(value, 'topics', 4).map((t) => {
    const s = String(t).trim().toLowerCase();
    const found = all.find((x) => x.slug === s) || all.find((x) => x.name.toLowerCase() === s);
    if (!found) throw new InputError(`The site has no topic "${t}". Its topics are: ${all.map((x) => `${x.slug} ("${x.name}")`).join(', ')}. A new topic is added with update_settings.`);
    return found.slug;
  });
  if (!out.length) throw new InputError('A post needs at least one topic.');
  return [...new Set(out)];
}
// A person a post names: one of the settings' people, or the person the brief names, by id or
// name; or "team" for the business.
function personFor(site, value, name) {
  const s = String(value).trim();
  if (s.toLowerCase() === 'team') return 'team';
  const { people } = postPeople(site);
  const found = people.find((p) => p.id === s) || people.find((p) => p.name.toLowerCase() === s.toLowerCase());
  if (!found) throw new InputError(`"${name}": the site lists no person "${s}". It lists: ${people.map((p) => `${p.id} (${p.name})`).join(', ') || '(nobody)'}, or "team" for the editorial team.`);
  return found.id;
}
// Said beside a new post that names no author, so that the assistant can tell the client who signs it.
function signedNote(site, meta) {
  if (meta.author !== undefined) return {};
  const { signer } = postPeople(site);
  return { signed_by: signer ? `${signer.name}, ${signer.job_title}: the person the site's brief names, who signs the articles that name no author` : 'the business (no one person signs the articles)' };
}
function inShort(value) {
  obj(value, 'in_short'); only(value, ['text', 'points'], 'in_short');
  const out = { text: plainText(value.text, 'in_short.text', { min: 10, max: 400 }) };
  if (has(value, 'points')) out.points = list(value.points, 'in_short.points', 6).map((p, i) => plainText(p, `in_short.points[${i}]`, { min: 3, max: 200 }));
  return out;
}
function postImage(site, args, meta) {
  if (args.image === null || args.image === '') { delete meta.image; delete meta.image_alt; return; }
  const rel = String(args.image).replace(/^\/?(assets\/)?/, '');
  const found = libraryImages(site).find((i) => sameImage(i.name, rel));
  if (!LIBRARY_PATH.test(rel) || !found) throw new InputError(`"image": the library has no picture "${rel}". list_images shows what it holds; swap_image adds a new one.`);
  if (/\.svg$/i.test(found.name)) throw new InputError('"image": a post\'s picture for sharing must be a photo (JPEG, PNG or WebP), not an SVG drawing.');
  meta.image = found.files.includes(found.name) ? found.name : found.files.at(-1);
  meta.image_alt = plainText(args.image_description ?? meta.image_alt ?? site.library[found.name]?.description ?? '', 'image_description', { min: 3, max: 300 });
}

export function savePost(site, args, { today }) {
  only(args, POST_ARGS, 'save_post');
  if (args.remove === true) return removePost(site, args);
  if (has(args, 'redirect_to')) throw new InputError('"redirect_to" is only for removing a post.');
  const existing = has(args, 'slug') ? findPost(site, args.slug) : null;
  if (has(args, 'slug') && !existing) throw new InputError(`There is no post "${args.slug}" to change. The posts are: ${site.posts.map((p) => p.slug).join(', ') || '(none yet)'}. To write a new post, leave "slug" out: a post gets its address from its title.`);
  return existing ? changePost(site, existing, args, { today }) : createPost(site, args, { today });
}

function createPost(site, args, { today }) {
  for (const k of ['title', 'description', 'body', 'topics']) if (!has(args, k)) throw new InputError(`A new post needs "${k}".${k === 'topics' ? ` The site's topics are: ${site.settings.topics.map((x) => `${x.slug} ("${x.name}")`).join(', ')}.` : ''} (To change a post that exists, give its "slug".)`);
  for (const k of ['replace_text', 'remove_faq']) if (has(args, k)) throw new InputError(`"${k}" is for changing a post that exists; give its "slug".`);
  const meta = { title: TEXT.title(args.title, 'title'), description: description(args.description) };
  let date = today;
  if (has(args, 'date')) {
    date = String(args.date).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new InputError('"date" is a day written as 2026-03-09.');
    if (date > today) throw new InputError(`"date" is ${date}, which is after today (${today}). A post cannot be written now and appear later: whatever is published is public at once. Save it on the day, or leave "date" out to use today.`);
  }
  meta.date = date; meta.updated = today;
  meta.topics = topicsFor(site, args.topics);
  // With no author given, the post names none, and the site builder signs it by its own rule:
  // the brief's person where the client said they sign the articles, else the business. An
  // author given ("team" too) is written as given.
  if (has(args, 'author')) meta.author = personFor(site, args.author, 'author');
  if (has(args, 'reviewer')) meta.reviewer = personFor(site, args.reviewer, 'reviewer');
  if (has(args, 'lead_offer') && args.lead_offer) meta.lead_offer = leadOfferKey(site, args.lead_offer);
  if (has(args, 'in_short')) meta.in_short = inShort(args.in_short);
  if (has(args, 'add_faq')) meta.faq = applyFaq([], args).faq;
  if (has(args, 'image')) postImage(site, args, meta);
  const text = body(args.body, 'body', site);
  if (text.split(/\s+/).length < 40) throw new InputError('The post is under 40 words. Write it out: a post is an article, not a headline.');
  const taken = new Set([...site.posts.map((p) => p.slug), ...site.archivedPosts.map((p) => p.slug)]);
  const base = slugify(meta.title);
  if (!base) throw new InputError('The title must hold letters or digits, so the post can have an address.');
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
  return {
    changes: [{ path: postFile(slug), data: composeDoc(meta, text) }],
    summary: `Wrote the post "${meta.title}"`,
    result: { slug, address: `${site.articlesPath}${slug}/`, created: true, date, topics: meta.topics, author: postAuthor(site, { meta }), ...signedNote(site, meta) },
  };
}

function changePost(site, post, args, { today }) {
  let meta = clone(post.meta), text = post.body;
  const did = [];
  if (has(args, 'date')) throw new InputError('A post keeps the day it was first published; "date" is only for a new post. Its "updated" day moves to today by itself when the post changes.');
  if (has(args, 'title')) { meta.title = TEXT.title(args.title, 'title'); did.push('title'); }
  if (has(args, 'description')) { meta.description = description(args.description); did.push('description'); }
  if (has(args, 'body')) { text = body(args.body, 'body', site); did.push('main text'); }
  if (has(args, 'topics')) { meta.topics = topicsFor(site, args.topics); did.push('topics'); }
  if (has(args, 'author') || args.author === null) { if (args.author === null) delete meta.author; else meta.author = personFor(site, args.author, 'author'); did.push('author'); }
  if (has(args, 'reviewer') || args.reviewer === null) { if (args.reviewer === null) delete meta.reviewer; else meta.reviewer = personFor(site, args.reviewer, 'reviewer'); did.push('reviewer'); }
  if (has(args, 'lead_offer') || args.lead_offer === null) { if (!args.lead_offer) delete meta.lead_offer; else meta.lead_offer = leadOfferKey(site, args.lead_offer); did.push('form offer'); }
  if (has(args, 'in_short') || args.in_short === null) { if (args.in_short === null) delete meta.in_short; else meta.in_short = inShort(args.in_short); did.push('summary box'); }
  if (has(args, 'image') || args.image === null) { postImage(site, args, meta); did.push('picture'); } else if (has(args, 'image_description')) {
    if (!meta.image) throw new InputError('The post has no picture of its own to describe. Give "image" too.');
    meta.image_alt = plainText(args.image_description, 'image_description', { min: 3, max: 300 }); did.push('picture description');
  }
  let replaced;
  if (has(args, 'replace_text')) {
    const r = replaceText(meta, text, args.replace_text, `The post "${post.meta.title}"`);
    meta = r.meta; text = body(r.body, 'main text', site); replaced = r.report;
    if (meta.description !== post.meta.description) description(meta.description);
    did.push(`${replaced.reduce((s, x) => s + x.replaced, 0)} passage(s) reworded`);
  }
  if (has(args, 'add_faq') || has(args, 'remove_faq')) { const r = applyFaq(meta.faq, args); if (r.faq.length) meta.faq = r.faq; else delete meta.faq; did.push(...r.done); }
  if (!did.length) throw new InputError('Nothing to change was given.');
  meta.updated = today > String(meta.date) ? today : String(meta.date);
  return {
    changes: [{ path: post.file, data: composeDoc(meta, text) }],
    summary: `Changed the post "${post.meta.title}": ${did.join(', ')}`,
    result: { slug: post.slug, address: post.path, changed: did, published: String(meta.date), updated: meta.updated, ...(replaced ? { replace_text: replaced } : {}) },
  };
}

function removePost(site, args) {
  if (!has(args, 'slug')) throw new InputError('To remove a post, give its "slug".');
  const post = mustFindPost(site, args.slug);
  for (const k of POST_ARGS) if (!['slug', 'remove', 'redirect_to', 'note'].includes(k) && has(args, k)) throw new InputError(`To remove a post give only "slug", "remove" and, if wanted, "redirect_to". "${k}" does not belong.`);
  const { changes, notes, settings } = removeLinksTo(site, post.path, { skipFile: post.file });
  changes.push({ path: post.file, remove: true }, { path: archivedPostFile(post.slug), data: composeDoc(post.meta, post.body) });
  let forwarded = null;
  if (has(args, 'redirect_to')) {
    const to = pageAddress(args.redirect_to, 'redirect_to');
    const known = knownPaths(site); known.delete(post.path);
    if (!known.has(to)) throw new InputError(`redirect_to: the site has no page at ${to}.`);
    settings.redirects = [...(settings.redirects || []).filter((r) => r.from !== post.path), { from: post.path, to, status: 301 }];
    const at = changes.findIndex((c) => c.path === SETTINGS);
    if (at >= 0) changes[at] = settingsFile(settings); else changes.push(settingsFile(settings));
    forwarded = to;
  }
  return { changes, summary: `Took the post "${post.meta.title}" off the site`, result: { slug: post.slug, removed: true, forwards_to: forwarded, also: notes, kept: 'The post is kept in the archive and in every earlier version.' } };
}

// ---- settings ---------------------------------------------------------------

const SETTINGS_ARGS = ['contact', 'social_links', 'notice', 'navigation', 'add_menu_link', 'remove_menu_link', 'footer_columns', 'people', 'topics', 'lead_offers', 'posts_section', 'next_steps', 'note'];
const NOT_HERE = 'The site\'s address, the place its forms are sent to, its tracking tags, its forwarding rules, its legal pages, its icons and logo, and its design are not changed through this connection.';

function link(value, name, known) {
  obj(value, name); only(value, ['label', 'href'], name);
  const href = linkTarget(value.href, `${name}.href`);
  checkInternalLink(href, known, `"${name}"`);
  return { label: plainText(value.label, `${name}.label`, { min: 1, max: 40 }), href };
}

export function updateSettings(site, args) {
  only(args, SETTINGS_ARGS, 'update_settings');
  const s = clone(site.settings);
  const known = knownPaths(site);
  const did = [];
  if (has(args, 'contact')) {
    const c = obj(args.contact, 'contact');
    only(c, ['email', 'telephone', 'street', 'locality', 'region', 'postal_code', 'country', 'area_served'], 'contact');
    const org = s.organization;
    const set = (target, key, value, label) => { if (value === null || value === '') delete target[key]; else target[key] = value; did.push(label); };
    if (has(c, 'email') || c.email === null) {
      const v = c.email === null ? null : plainText(c.email, 'contact.email', { max: 120 });
      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new InputError('contact.email is not an email address.');
      set(org, 'email', v, 'email address');
    }
    if (has(c, 'telephone') || c.telephone === null) {
      const v = c.telephone === null ? null : plainText(c.telephone, 'contact.telephone', { max: 40 });
      if (v && (!/^\+?[0-9() .-]+$/.test(v) || v.replace(/\D/g, '').length < 6 || v.replace(/\D/g, '').length > 16)) throw new InputError('contact.telephone must be a phone number: digits, spaces, brackets and hyphens, with + in front for a country code.');
      set(org, 'telephone', v, 'phone number');
    }
    if (has(c, 'area_served') || c.area_served === null) set(org, 'area_served', c.area_served === null ? null : plainText(c.area_served, 'contact.area_served', { max: 160 }), 'area served');
    for (const k of ['street', 'locality', 'region', 'postal_code', 'country']) {
      if (!has(c, k) && c[k] !== null) continue;
      org.address ||= {};
      let v = c[k] === null ? null : plainText(c[k], `contact.${k}`, { max: 120 });
      if (k === 'country' && v) { v = v.toUpperCase(); if (!/^[A-Z]{2}$/.test(v)) throw new InputError('contact.country is the two-letter country code, such as GB or US.'); }
      set(org.address, k, v, `address (${k.replace('_', ' ')})`);
    }
  }
  if (has(args, 'social_links')) {
    s.organization.same_as = list(args.social_links, 'social_links', 12).map((u, i) => { const v = linkTarget(u, `social_links[${i}]`); if (!v.startsWith('https://')) throw new InputError(`social_links[${i}] must be a full web address that starts with https://.`); return v; });
    if (!s.organization.same_as.length) delete s.organization.same_as;
    did.push('social links');
  }
  if (has(args, 'notice') || args.notice === null) { if (args.notice === null || args.notice === '') delete s.notice; else s.notice = plainText(args.notice, 'notice', { max: 300 }); did.push('footer notice'); }

  const menuEntry = (e, name) => {
    obj(e, name); only(e, ['label', 'href', 'children'], name);
    const out = link({ label: e.label, href: e.href }, name, known);
    if (has(e, 'children') && e.children.length) out.children = list(e.children, `${name}.children`, 8).map((c, i) => link(c, `${name}.children[${i}]`, known));
    return out;
  };
  if (has(args, 'navigation')) {
    s.navigation = list(args.navigation, 'navigation', 7).map((e, i) => menuEntry(e, `navigation[${i}]`));
    if (!s.navigation.length) throw new InputError('The menu needs at least one entry.');
    did.push('menu');
  }
  if (has(args, 'remove_menu_link')) {
    const want = String(typeof args.remove_menu_link === 'object' ? args.remove_menu_link?.label : args.remove_menu_link).trim().toLowerCase();
    let found = false;
    s.navigation = s.navigation.filter((e) => { if (e.label.toLowerCase() === want) { found = true; return false; } return true; })
      .map((e) => { if (!e.children) return e; const kids = e.children.filter((c) => { if (c.label.toLowerCase() === want) { found = true; return false; } return true; }); const next = { ...e }; if (kids.length) next.children = kids; else delete next.children; return next; });
    if (!found) throw new InputError(`remove_menu_link: the menu has no entry "${want}". It has: ${s.navigation.flatMap((e) => [e.label, ...(e.children || []).map((c) => `${e.label} > ${c.label}`)]).join(', ')}.`);
    if (!s.navigation.length) throw new InputError('That would leave the menu empty.');
    did.push('menu entry removed');
  }
  if (has(args, 'add_menu_link')) {
    const a = obj(args.add_menu_link, 'add_menu_link');
    only(a, ['label', 'href', 'after', 'before', 'under'], 'add_menu_link');
    const entry = link({ label: a.label, href: a.href }, 'add_menu_link', known);
    const labels = (arr) => arr.map((e) => e.label.toLowerCase());
    let target = s.navigation;
    if (has(a, 'under')) {
      const parent = s.navigation.find((e) => e.label.toLowerCase() === String(a.under).trim().toLowerCase());
      if (!parent) throw new InputError(`add_menu_link.under: the menu has no entry "${a.under}". Its top entries are: ${s.navigation.map((e) => e.label).join(', ')}.`);
      parent.children ||= []; target = parent.children;
    }
    if (labels(target).includes(entry.label.toLowerCase())) throw new InputError(`The menu already has an entry "${entry.label}" there.`);
    let at = target.length;
    for (const [key, shift] of [['after', 1], ['before', 0]]) {
      if (!has(a, key)) continue;
      const i = labels(target).indexOf(String(a[key]).trim().toLowerCase());
      if (i < 0) throw new InputError(`add_menu_link.${key}: there is no entry "${a[key]}" at that level of the menu. The entries there are: ${target.map((e) => e.label).join(', ') || '(none)'}.`);
      at = i + shift;
    }
    target.splice(at, 0, entry);
    if (s.navigation.length > 7) throw new InputError('The top menu holds 7 entries at most; more will not fit on a phone. Put the link under an existing entry ("under"), or remove one first.');
    did.push(`menu entry "${entry.label}" added`);
  }
  if (has(args, 'footer_columns')) {
    s.footer ||= {};
    s.footer.columns = list(args.footer_columns, 'footer_columns', 4).map((c, i) => {
      obj(c, `footer_columns[${i}]`); only(c, ['title', 'links'], `footer_columns[${i}]`);
      const links = list(c.links, `footer_columns[${i}].links`, 8).map((l, j) => link(l, `footer_columns[${i}].links[${j}]`, known));
      if (!links.length) throw new InputError(`footer_columns[${i}] has no links.`);
      return { title: plainText(c.title, `footer_columns[${i}].title`, { min: 1, max: 40 }), links };
    });
    did.push('footer links');
  }
  if (has(args, 'people')) {
    s.people ||= [];
    for (const [i, p] of list(args.people, 'people', 12).entries()) {
      obj(p, `people[${i}]`); only(p, ['id', 'name', 'job_title', 'bio', 'remove'], `people[${i}]`);
      const id = has(p, 'id') ? String(p.id).trim() : slugify(p.name || '');
      const at = s.people.findIndex((x) => x.id === id);
      if (p.remove === true) {
        if (at < 0) throw new InputError(`people[${i}]: nobody has the id "${id}". The site lists: ${s.people.map((x) => x.id).join(', ')}.`);
        const used = site.posts.filter((post) => post.meta.author === id || post.meta.reviewer === id);
        if (used.length) throw new InputError(`${s.people[at].name} is named as author or reviewer of ${used.length} post(s) (${used.slice(0, 3).map((x) => x.slug).join(', ')}). Change those posts first with save_post.`);
        s.people.splice(at, 1); did.push(`removed ${id}`); continue;
      }
      if (!/^[a-z0-9-]+$/.test(id)) throw new InputError(`people[${i}] needs a name.`);
      const next = at >= 0 ? { ...s.people[at] } : { id };
      if (has(p, 'name') || at < 0) next.name = plainText(p.name, `people[${i}].name`, { min: 2, max: 80 });
      if (has(p, 'job_title') || at < 0) next.job_title = plainText(p.job_title, `people[${i}].job_title`, { min: 2, max: 80 });
      if (has(p, 'bio')) next.bio = plainText(p.bio, `people[${i}].bio`, { max: 400 });
      if (at >= 0) s.people[at] = next; else s.people.push(next);
      did.push(at >= 0 ? `changed ${next.name}` : `added ${next.name}`);
    }
  }
  if (has(args, 'topics')) {
    for (const [i, t] of list(args.topics, 'topics', 8).entries()) {
      obj(t, `topics[${i}]`); only(t, ['slug', 'name', 'description'], `topics[${i}]`);
      const slug = has(t, 'slug') ? String(t.slug).trim() : slugify(t.name || '');
      if (!/^[a-z0-9-]+$/.test(slug)) throw new InputError(`topics[${i}] needs a name.`);
      const at = s.topics.findIndex((x) => x.slug === slug);
      const next = at >= 0 ? { ...s.topics[at] } : { slug };
      if (has(t, 'name') || at < 0) next.name = plainText(t.name, `topics[${i}].name`, { min: 2, max: 60 });
      if (has(t, 'description') || at < 0) next.description = description(t.description, `topics[${i}].description`);
      if (at >= 0) s.topics[at] = next; else s.topics.push(next);
      did.push(at >= 0 ? `changed the topic ${next.name}` : `added the topic ${next.name}`);
    }
    if (s.topics.length > 12) throw new InputError('A site takes 12 topics at most.');
  }
  if (has(args, 'lead_offers')) {
    for (const [i, o] of list(args.lead_offers, 'lead_offers', 8).entries()) {
      obj(o, `lead_offers[${i}]`); only(o, ['key', 'title', 'text', 'button'], `lead_offers[${i}]`);
      const key = leadOfferKey(site, o.key, `lead_offers[${i}].key`);
      const cur = s.lead_offers.find((x) => x.key === key);
      if (has(o, 'title')) cur.title = plainText(o.title, `lead_offers[${i}].title`, { min: 2, max: 80 });
      if (has(o, 'text')) cur.text = plainText(o.text, `lead_offers[${i}].text`, { max: 300 });
      if (has(o, 'button')) cur.button = plainText(o.button, `lead_offers[${i}].button`, { min: 2, max: 40 });
      did.push(`wording of the offer "${key}"`);
    }
  }
  if (has(args, 'posts_section')) {
    const p = obj(args.posts_section, 'posts_section'); only(p, ['title', 'description'], 'posts_section');
    if (has(p, 'title')) s.articles.title = plainText(p.title, 'posts_section.title', { min: 2, max: 40 });
    if (has(p, 'description')) s.articles.description = description(p.description, 'posts_section.description');
    did.push('posts section heading');
  }
  if (has(args, 'next_steps')) {
    const n = obj(args.next_steps, 'next_steps');
    only(n, [...NEXT_KINDS, 'services'], 'next_steps');
    const cur = clone(s.next_steps || {});
    const pageAt = (to) => site.pages.find((p) => p.path === to);
    const step = (v, name) => {
      const w = typeof v === 'string' ? v.trim() : '';
      if (NEXT_WORDS.includes(w)) return w;
      if (!w.startsWith('/')) throw new InputError(`${name} is "${v}": a step is one of ${NEXT_WORDS.join(', ')}, or the address of a page of the site, such as /about/.`);
      const to = normalPath(w);
      if (!known.has(to)) throw new InputError(`${name} is ${to}, which is no page of the site.`);
      if (pageAt(to)?.meta.template === 'thanks') throw new InputError(`${name} is ${to}, a page that thanks a visitor for a form: nobody should be sent there from another page.`);
      return to;
    };
    for (const kind of NEXT_KINDS) {
      if (n[kind] === null) { if (cur[kind]) { delete cur[kind]; did.push(`next step of ${kind.replace(/_/g, ' ')} pages back to the usual`); } continue; }
      if (!has(n, kind)) continue;
      const steps = list(n[kind], `next_steps.${kind}`, 4).map((v, i) => step(v, `next_steps.${kind}[${i}]`));
      if (!steps.length) throw new InputError(`next_steps.${kind} is empty: give at least one step, or null for what such a page offers when nothing is set.`);
      if (new Set(steps).size !== steps.length) throw new InputError(`next_steps.${kind} names a step twice.`);
      cur[kind] = steps;
      did.push(`next step of ${kind.replace(/_/g, ' ')} pages`);
    }
    if (n.services === null) { if (cur.services) { delete cur.services; did.push('which service each topic leads to'); } }
    else if (has(n, 'services')) {
      const m = obj(n.services, 'next_steps.services');
      const out = { ...(cur.services || {}) };
      const services = site.pages.filter((p) => p.meta.template === 'service').map((p) => p.path);
      for (const [slug, v] of Object.entries(m)) {
        if (!s.topics.some((t) => t.slug === slug)) throw new InputError(`next_steps.services names the topic "${slug}", which the site does not have. Its topics are: ${s.topics.map((t) => t.slug).join(', ')}.`);
        if (v === null) { delete out[slug]; continue; }
        const to = normalPath(typeof v === 'string' ? v : '');
        if (!services.includes(to)) throw new InputError(`next_steps.services.${slug} is "${v}", which is not a service page of the site.${services.length ? ` They are: ${services.join(', ')}.` : ' It has none.'}`);
        out[slug] = to;
      }
      if (Object.keys(out).length) cur.services = out; else delete cur.services;
      did.push('which service each topic leads to');
    }
    if (Object.keys(cur).length) s.next_steps = cur; else delete s.next_steps;
  }
  if (!did.length) throw new InputError(`Nothing to change was given. update_settings takes: ${SETTINGS_ARGS.filter((k) => k !== 'note').join(', ')}. ${NOT_HERE}`);
  if (JSON.stringify(s) === JSON.stringify(site.settings)) throw new InputError('The settings already say that; nothing changes.');
  return { changes: [settingsFile(s)], summary: `Changed the settings: ${[...new Set(did)].join(', ')}`, result: { changed: [...new Set(did)] } };
}

// ---- pictures ---------------------------------------------------------------

// The home page's main picture: the one in its opening section (sections.hero.image), where the
// design keeps a place for a picture. It is the largest thing on the first screen and is fetched
// first, so it must be a photo of a size that a phone's and a wide screen's copy can be drawn from
// (the check draws them, see bin/render-assets.js), never a drawing that could carry a script.
// Whether the design shows it is known only once the site is built: jobs.js reads the first screen
// that was drawn, and refuses a picture that would not be seen.
const HOME_PICTURE_MIN_WIDTH = 640;
const PHOTO = /\.(jpe?g|png|webp)$/i;

// The width the library records, or the widest of its drawn copies, or else the file's own.
function knownWidth(site, found) {
  const w = Number(site.library?.[found.name]?.width);
  if (Number.isFinite(w) && w > 0) return w;
  const copies = found.files.map((f) => Number(/-(\d+)w\.[A-Za-z0-9]+$/.exec(f)?.[1])).filter(Number.isFinite);
  if (copies.length) return Math.max(...copies);
  try {
    // As shown: a photo stored on its side with a note to turn it (EXIF orientation 5 to 8) is as
    // wide as it is stored high, as the core states it and the image script measures it.
    const size = imageSize(site.readAsset(found.files.includes(found.name) ? found.name : found.files.at(-1)));
    const own = size.orientation >= 5 && size.orientation <= 8 ? size.height : size.width;
    return Number.isFinite(own) && own > 0 ? own : null;
  } catch { return null; }
}

// `fresh`: a photo that has just arrived (from_url, from_upload) and is not in the library yet.
function homePicture(site, src, alt, name = 'The picture', { width, fresh = false } = {}) {
  const rel = String(src).replace(/^\/?(assets\/)?/, '');
  const found = fresh ? { name: rel, files: [rel] } : LIBRARY_PATH.test(rel) ? libraryImages(site).find((i) => sameImage(i.name, rel)) : null;
  if (!found) throw new InputError(`${name}: the library has no picture "${rel.slice(0, 120)}". list_images shows what it holds; swap_image adds a new one (with page "/" it puts it straight in as the home page's main picture).`);
  const org = site.settings.organization;
  if ([org.logo, org.logo_on_dark, ...Object.values(site.settings.icons || {})].some((f) => sameImage(f, found.name)) || found.name.startsWith('social/')) throw new InputError(`${name}: "${found.name}" belongs to the design (the logo, an icon or a sharing picture) and is not shown as the home page's main picture.`);
  if (!PHOTO.test(found.name)) throw new InputError(`${name}: the home page's main picture must be a photo (JPEG, PNG or WebP). "${found.name}" is ${/\.svg$/i.test(found.name) ? 'an SVG drawing' : /\.gif$/i.test(found.name) ? 'a GIF, which would slow the first screen' : 'not one of those'}.`);
  const w = width ?? knownWidth(site, found);
  if (w == null) throw new InputError(`${name}: the size of "${found.name}" cannot be read, so it cannot be checked that it is large enough for the home page's first screen. The file may be damaged: swap_image can add a new copy.`);
  if (w < HOME_PICTURE_MIN_WIDTH) throw new InputError(`${name}: "${found.name}" is ${w} pixels wide. The home page's main picture needs at least ${HOME_PICTURE_MIN_WIDTH}, or it looks blurred on the first screen. Ask the client for a larger copy.`);
  if (alt == null || alt === '') throw new InputError(`${name}: a description is needed: one sentence that says what the picture shows, for people who cannot see it and for search engines. Ask the client if you do not know.`);
  const words = plainText(alt, 'description', { min: 5, max: 300 });
  return { src: found.name, alt: words };
}

// A direction's own words for the opening section may name a picture of their own, or leave the
// shared one out (leave_out: [image]); either would hide the client's choice.
function directionPictures(meta) {
  return Object.values(meta.directions || {}).some((d) => has(d?.sections?.hero || {}, 'image') || (d?.sections?.hero?.leave_out || []).includes('image'));
}
function clearDirectionPictures(meta) {
  for (const d of Object.values(meta.directions || {})) {
    const h = d?.sections?.hero;
    if (!h) continue;
    delete h.image;
    if (Array.isArray(h.leave_out)) { h.leave_out = h.leave_out.filter((f) => f !== 'image'); if (!h.leave_out.length) delete h.leave_out; }
  }
}

// swap_image with page "/" and no "current": the photo goes into the home page's main picture
// space, whether it is empty or holds a picture already.
function placeHomePicture(site, { name, alt, library, changes, today, fetched }) {
  const meta = clone(site.home.meta);
  meta.sections = meta.sections || {};
  if (!meta.sections.hero) throw new InputError('The home page has no opening section to put a picture in.');
  const before = meta.sections.hero.image || null;
  const pic = homePicture(site, name, alt, 'The new picture', { width: fetched?.width, fresh: Boolean(fetched) });
  if (before && sameImage(before.src, pic.src) && before.alt === pic.alt && !directionPictures(meta)) throw new InputError('That picture, with that description, is the home page\'s main picture already.');
  meta.sections.hero.image = pic;
  clearDirectionPictures(meta);
  meta.updated = today;
  changes.push({ path: HOME, data: composeDoc(meta, site.home.body) });
  changes.push({ path: LIBRARY, data: `${JSON.stringify(library, null, 2)}\n` });
  return {
    changes,
    summary: before ? `Swapped the home page's main picture ${path.posix.basename(before.src)} for ${path.posix.basename(pic.src)}` : `Put the picture ${path.posix.basename(pic.src)} in the home page's main picture space`,
    result: { image: pic.src, description: pic.alt, ...(fetched ? { width: fetched.width, height: fetched.height, added_to_library: true } : {}), home_picture: true, ...(before ? { replaced: before.src, note: 'The old picture stays in the library.' } : {}) },
    expect: { homePicture: true },
  };
}

const IMAGE_ARGS = ['current', 'page', 'from_url', 'from_library', 'from_upload', 'description', 'note'];

// `fetched` is the new picture, already fetched (from_url) or taken from what
// the client sent (from_upload) and checked, or null when one from the
// library is used.
export function swapImage(site, args, { fetched, today, by }) {
  only(args, IMAGE_ARGS, 'swap_image');
  if (['from_url', 'from_library', 'from_upload'].filter((k) => has(args, k)).length !== 1) throw new InputError('Give exactly one of "from_url" (a web address of the new photo), "from_upload" (the id of a photo the client sent through a link from request_upload) or "from_library" (the name of a picture the site already has).');
  if (!has(args, 'from_library') && !fetched) throw new InputError('The new photo did not arrive; nothing was changed.');
  if (!has(args, 'description')) throw new InputError('"description" is needed: one sentence that says what the picture shows, for people who cannot see it and for search engines. Ask the client if you do not know.');
  const alt = altForMarkdown(plainText(args.description, 'description', { min: 5, max: 300 }));
  if (alt.length < 5) throw new InputError('"description" must say what the picture shows.');
  const images = libraryImages(site);
  const library = clone(site.library);
  const changes = [];
  let name;
  if (fetched) {
    const hash = fetched.hash.slice(0, 8);
    name = `img/${slugify(alt).slice(0, 40).replace(/-+$/, '') || 'photo'}-${hash}${fetched.ext}`;
    if (!site.assets.includes(name)) changes.push({ path: `assets/${name}`, data: fetched.bytes });
    library[name] = { description: alt, width: fetched.width, height: fetched.height, bytes: fetched.bytes.length, from: fetched.url, added: today, by: by?.assistant?.name || 'unknown' };
  } else {
    const rel = String(args.from_library).replace(/^\/?(assets\/)?/, '');
    const found = images.find((i) => sameImage(i.name, rel));
    if (!found) throw new InputError(`from_library: the library has no picture "${rel}". It holds: ${images.map((i) => i.name).join(', ')}.`);
    name = found.name;
    library[name] = { ...(library[name] || {}), description: alt };
  }
  const result = { image: name, description: alt, ...(fetched ? { width: fetched.width, height: fetched.height, added_to_library: true } : {}) };
  if (!has(args, 'current')) {
    if (has(args, 'page') && findPage(site, String(args.page).trim())?.kind === 'home') return placeHomePicture(site, { name, alt, library, changes, today, fetched });
    if (has(args, 'page')) throw new InputError('"page" says where to swap; it needs "current", the picture to replace. Only the home page ("/") takes a picture without "current": it goes into its main picture space. To only add a picture to the library, leave both out.');
    if (!fetched) throw new InputError('Nothing to do: give "current", the picture to replace.');
    changes.push({ path: LIBRARY, data: `${JSON.stringify(library, null, 2)}\n` });
    return { changes, summary: `Added the picture ${name} to the library`, result: { ...result, used_on: [], note: `The picture is in the library and on no page yet. To show it in a page's or post's text, write ![${alt}](${name}) in the Markdown.` } };
  }
  const cur = String(args.current).replace(/^\/?(assets\/)?/, '');
  const old = images.find((i) => sameImage(i.name, cur));
  if (!old) throw new InputError(`current: the site has no picture "${cur}". list_images shows the pictures and the pages they are on.`);
  if (sameImage(old.name, name)) throw new InputError('The new picture is the one that is there already.');
  const org = site.settings.organization;
  if ([org.logo, org.logo_on_dark, ...Object.values(site.settings.icons || {})].some((f) => sameImage(f, old.name))) throw new InputError('The logo and the icons belong to the design and are not swapped through this connection.');
  if (/\.svg$/i.test(name)) throw new InputError('An SVG drawing cannot stand in for a photo here.');

  let scope = null;
  if (has(args, 'page')) {
    const ref = String(args.page).trim();
    const asPage = findPage(site, ref);
    const post = findPost(site, ref);
    if (asPage) scope = { file: asPage.kind === 'home' ? HOME : asPage.doc.file };
    else if (post) scope = { file: post.file };
    else throw new InputError(`"page": the site has no page or post "${ref}". Give a page's address (such as /about/, or / for the home page) or a post's slug; get_site lists both.`);
  }
  const where = [];
  const docs = [{ file: HOME, doc: site.home, name: '/' }, ...site.pages.map((p) => ({ file: p.file, doc: p, name: p.path })), ...site.posts.map((p) => ({ file: p.file, doc: p, name: p.path }))];
  for (const { file, doc, name: label } of docs) {
    if (scope && scope.file !== file) continue;
    const meta = clone(doc.meta);
    let text = doc.body, hit = false;
    for (const img of markdownImages(text)) {
      if (!sameImage(img.rel, old.name) || !text.includes(img.raw)) continue;
      text = text.split(img.raw).join(`![${alt}](${name})`); hit = true;
    }
    // The new name and description stand at every place the picture is shown,
    // so the text is held to the door's limits once more.
    if (text !== doc.body) markdownFits(text, `With the new picture and its description at every place the old one is shown, the text of ${label}`);
    const hero = meta.sections?.hero?.image;
    if (hero && sameImage(hero.src, old.name)) { meta.sections.hero.image = { src: name, alt }; hit = true; }
    if (meta.image && sameImage(meta.image, old.name)) { meta.image = name; meta.image_alt = alt; hit = true; }
    if (!hit) continue;
    meta.updated = meta.date && today < String(meta.date) ? String(meta.date) : today;
    changes.push({ path: file, data: composeDoc(meta, text) });
    where.push(label);
  }
  if (!scope) {
    const s = clone(site.settings);
    let hit = false;
    for (const p of s.people || []) if (p.image && sameImage(p.image, old.name)) { p.image = name; hit = true; }
    if (hit) { changes.push(settingsFile(s)); where.push('the team list'); }
  }
  if (!where.length) {
    const on = docs.filter(({ doc }) => markdownImages(doc.body).some((i) => sameImage(i.rel, old.name)) || sameImage(doc.meta.sections?.hero?.image?.src, old.name) || sameImage(doc.meta.image, old.name)).map((d) => d.name);
    throw new InputError(scope ? `The picture "${old.name}" is not on ${normalPath(args.page)}. It is on: ${on.join(', ') || 'no page'}.` : `The picture "${old.name}" is in the library but on no page, so there is nothing to swap.`);
  }
  changes.push({ path: LIBRARY, data: `${JSON.stringify(library, null, 2)}\n` });
  const others = docs.filter(({ file, doc }) => !changes.some((c) => c.path === file) && (markdownImages(doc.body).some((i) => sameImage(i.rel, old.name)) || sameImage(doc.meta.sections?.hero?.image?.src, old.name) || sameImage(doc.meta.image, old.name))).map((d) => d.name);
  return {
    changes,
    summary: `Swapped the picture ${path.posix.basename(old.name)} for ${path.posix.basename(name)} on ${where.join(', ')}`,
    result: { ...result, replaced: old.name, swapped_on: where, ...(others.length ? { old_picture_still_on: others } : {}), note: 'The old picture stays in the library.' },
  };
}
