// A sample site from a drafted brief: to see whether the generator takes what the old site gave,
// and how the new site and its redirects score. Never a client's site, and never published.
//
// The brief is a test brief (provenance.test_data). Its company, offers, buying and proof are the
// drafted facts, as they stand: unconfirmed, and said so in the brief's provenance; every line of
// proof stays "confirm_first", so a build shows none of it outside a draft. Everything the old
// site cannot give (who the audience is, the goals, the taste and the directions) is taken from
// an invented test brief and listed as simulated. The words of each page are the old site's own,
// carried over: the about and contact pages, a page per offer at its old address, and the articles.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeSite } from '../../brief-chat/src/site-folder.js';
import { carryArticles, markdownOf } from './carry.js';
import { oldKind } from './map.js';
import { squash } from './html.js';

const BASE = fileURLToPath(new URL('../../test/fixtures/minimal-site/brief.json', import.meta.url));
const pathOf = (u) => { try { return new URL(u).pathname; } catch { return null; } };

// origin: the new site's own address (https), when it is not the old one's: for an old site
// served on this machine, which a build cannot take as its address.
// otherPages: also carry every other page of words (documentation, landing pages, policies) as a
// plain page at its old address, as a move that keeps the old site's content would.
export function writeSampleSite(dir, { facts, crawl, base = BASE, updated = new Date().toISOString().slice(0, 10), otherPages = true, origin = crawl.site.origin } = {}) {
  // The folder is emptied before the site is written: only a folder that is missing, empty, or a
  // test site folder this step wrote before (its brief's id says so) is ever emptied.
  if (fs.existsSync(dir)) {
    const st = fs.statSync(dir);
    let mine = false;
    try { mine = String(JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8')).brief_id || '').startsWith('old-site-sample-'); } catch { mine = false; }
    if (!st.isDirectory() || (fs.readdirSync(dir).length && !mine)) throw new Error(`${dir} is not empty and is not a test site folder written by this step: name a new folder, or empty it yourself.`);
  }
  const draft = facts.draft;
  if (!draft.company?.name || !draft.company?.one_liner || !draft.offers?.length) throw new Error('The drafted facts lack a name, a one-line description or an offer: the generator needs all three.');
  const host = new URL(crawl.site.home).host;
  const byPath = new Map(crawl.addresses.map((a) => [a.path, a]));
  const home = byPath.get(pathOf(crawl.site.home)) || byPath.get('/');
  const pages = crawl.addresses.filter((a) => a.status === 200 && a.blocks && !a.noindex);
  const find = (re) => pages.find((a) => !['article', 'listing', 'topic'].includes(oldKind(a)) && re.test(a.path.split('?')[0]));
  const about = find(/^\/(about|about-us|who-we-are|our-story|company)(\/|\.[a-z]+)?$/i) || find(/about/i);
  const contact = find(/^\/(contact|contact-us|get-in-touch)(\/|\.[a-z]+)?$/i) || find(/contact/i);
  const firstPara = (a) => (a?.blocks || []).find((b) => !['nav', 'header', 'footer', 'aside'].includes(b.zone) && b.tag === 'p' && b.text.length > 60)?.text || '';
  // The old site's own call to action, from its header: the label of the brief's main action.
  const cta = (home?.links || []).filter((l) => ['header', 'nav'].includes(l.zone) && /^(book|get|request|schedule|start|contact|call)\b/i.test(l.text || '')).map((l) => squash(l.text.replace(/[→›»]+/g, '')))[0];

  // The brief: the drafted facts, in an invented test brief's frame.
  const brief = JSON.parse(fs.readFileSync(base, 'utf8'));
  brief.brief_id = `old-site-sample-${host.replace(/[^a-z0-9]+/gi, '-')}`;
  brief.company = { ...draft.company };
  brief.offers = draft.offers.map((o) => ({ id: o.id, name: o.name, one_liner: o.one_liner, ...(o.priority ? { priority: o.priority } : {}) }));
  if (draft.buying) brief.buying = draft.buying; else delete brief.buying;
  brief.proof = draft.proof || [];
  if (cta) {
    brief.goals = { ...brief.goals, primary_action: { ...brief.goals.primary_action, label: cta }, secondary_actions: [] };
    brief.must_haves = (brief.must_haves || []).map((m) => (m.id === 'm1' ? { ...m, text: `A way to ${cta.toLowerCase()} on every page` } : m));
  } else brief.goals = { ...brief.goals, secondary_actions: [] };
  brief.content = { ...brief.content, home_sections: [{ type: 'hero', required: true }, { type: 'offers', required: true }, { type: 'cta_band', required: true }], key_messages: [draft.company.one_liner], vocabulary: { use: [], avoid: [] }, pages: [{ type: 'home', title: 'Home' }, ...brief.offers.slice(0, 20).map((o) => ({ type: 'offer', title: o.name })), { type: 'about', title: 'About' }, { type: 'articles_index', title: 'Articles' }, { type: 'contact', title: 'Contact' }] };
  const simulated = ['/stakeholders', '/audience', '/goals', '/references', '/taste', '/must_haves', '/must_nots', '/content', '/conflicts', '/directions', '/approval'].filter((p) => brief[p.slice(1)] !== undefined);
  const sources = [];
  for (const f of facts.facts) if (!sources.some((s) => s.url === f.from.url)) sources.push({ url: f.from.url, what: `facts drawn from the old site, not yet confirmed: ${facts.facts.filter((g) => g.from.url === f.from.url).map((g) => g.pointer.replace(/\/-$/, '')).filter((v, i, a) => a.indexOf(v) === i).join(', ')}` });
  brief.provenance = {
    method: 'written_by_team_from_public_sources',
    created_at: updated,
    test_data: true,
    note: `A sample for a test build. The company, offers, buying and proof are drawn from ${crawl.site.home} by the old-site reader and are not confirmed by anyone there: each still says "From your old site, please confirm". Everything else is an invented test brief's (${path.basename(path.dirname(base))}), for the build only.`,
    simulated_parts: simulated,
    sources: sources.slice(0, 40),
  };

  // The words: the old site's own pages, carried over.
  const offerPages = brief.offers.map((o, i) => {
    const f = facts.facts.find((x) => x.pointer === '/offers/-' && x.value.id === o.id);
    const old = f && byPath.get(pathOf(f.from.url));
    let p = old ? pathOf(f.from.url).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\/?$/, '/') : `/${o.id}/`;
    if (p === '/' || /^\/(about|contact|thanks|privacy|content-licence|editorial-standards)\/$/.test(p)) p = `/${o.id}/`;
    const body = (old && markdownOf(old)) || o.one_liner;
    return { path: p.toLowerCase(), nav: i < 4 ? o.name.split(' ').slice(0, 3).join(' ') : undefined, template: 'service', title: o.name, description: o.one_liner.slice(0, 300), body };
  }).filter((p, i, all) => all.findIndex((q) => q.path === p.path) === i);
  // Articles go where most of the old ones were, so that their addresses can stay as they were.
  const folders = new Map();
  for (const a of pages) if (oldKind(a) === 'article') { const f = `/${a.path.split('/').filter(Boolean)[0]}/`; folders.set(f, (folders.get(f) || 0) + 1); }
  const top = [...folders.entries()].sort((a, b) => b[1] - a[1])[0];
  const section = top && !offerPages.some((p) => p.path === top[0]) ? top[0] : '/articles/';
  const name = brief.company.name;
  const SITE = {
    origin,
    email: draft.buying?.contact?.email || `hello@${host}`,
    updated,
    pages: offerPages,
    article: {
      section, sectionTitle: 'Articles', sectionDescription: `Articles from ${name}, carried over from the old site.`,
      topic: { slug: 'articles', name: 'Articles', description: `Every article from ${name}'s old site.` },
      slug: 'placeholder', title: 'Placeholder', description: 'Replaced by the carried articles.', body: 'Replaced.',
    },
    about: { description: (about?.description || draft.company.description || draft.company.one_liner).slice(0, 300), body: (about && markdownOf(about)) || draft.company.description || draft.company.one_liner },
    contact: { description: (contact?.description || `How to reach ${name}.`).slice(0, 300), body: (contact && markdownOf(contact)) || `Write to ${draft.buying?.contact?.email || 'us'}.` },
    home: `---
title: ${JSON.stringify(name)}
description: ${JSON.stringify(draft.company.one_liner.slice(0, 300))}
updated: ${updated}
sections:
  hero:
    eyebrow: ${JSON.stringify(name)}
    headline: ${JSON.stringify(squash((home?.headings || []).find((h) => h.level === 1)?.text || name))}
    lead: ${JSON.stringify((firstPara(home) || draft.company.one_liner).slice(0, 300))}
  offers:
    heading: What we do
  cta_band:
    heading: ${JSON.stringify(cta || 'Get in touch')}
    text: ${JSON.stringify(`Write to ${name}, and we will reply.`)}
---
`,
    settings: { organization: { ...(draft.company.legal_name ? { legal_name: draft.company.legal_name } : {}) } },
  };
  fs.rmSync(dir, { recursive: true, force: true });
  // An offer kept at a nested old address (/services/survey/) is written in a folder of its own,
  // which the site writer does not make.
  for (const p of offerPages) fs.mkdirSync(path.dirname(path.join(dir, 'content', 'pages', `${p.path.replace(/^\/|\/$/g, '')}.md`)), { recursive: true });
  writeSite(dir, brief, SITE);
  // The one article the writer makes is a placeholder: the old site's own take its place.
  fs.rmSync(path.join(dir, 'content', 'articles'), { recursive: true, force: true });
  const carried = carryArticles(crawl, dir, { topic: 'articles', folder: section });
  // Every other page of words, at its old address, as a plain page.
  const kept = [];
  if (otherPages) {
    const taken = new Set(['/', '/about/', '/contact/', '/thanks/', '/privacy/', '/content-licence/', '/editorial-standards/', section, ...offerPages.map((p) => p.path)]);
    const usedOld = new Set([home, about, contact].filter(Boolean).map((a) => a.path));
    for (const f of facts.facts) if (f.pointer === '/offers/-') usedOld.add(pathOf(f.from.url));
    for (const c of carried.carried) usedOld.add(c.old);
    for (const a of pages) {
      if (usedOld.has(a.path) || a.path.includes('?') || (a.canonical && a.canonical !== a.path)) continue;
      // Pages of words, and articles outside the main article folder (documentation, say), which keep their own address.
      const k = oldKind(a);
      if (!['page', 'service', 'buying', 'legal', 'about', 'contact', 'article'].includes(k) || (k === 'article' && a.path.startsWith(section))) continue;
      const p = a.path.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\/?$/, '/').toLowerCase();
      if (taken.has(p) || /[^a-z0-9/_-]/.test(p) || p.startsWith(section)) continue;
      const body = markdownOf(a);
      if (body.split(/\s+/).length < 40) continue;
      const title = squash((a.headings || []).find((h) => h.level === 1)?.text || String(a.title || '').split(/\s+[|–—·-]\s+/)[0]);
      if (!title) continue;
      taken.add(p);
      const file = path.join(dir, 'content', 'pages', `${p.replace(/^\/|\/$/g, '')}.md`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const description = squash(a.description || firstPara(a) || title).slice(0, 300);
      fs.writeFileSync(file, `---\ntemplate: ${oldKind(a) === 'legal' ? 'legal' : 'page'}\npath: ${p}\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\nupdated: ${updated}\n---\n\n${body}\n`);
      kept.push({ old: a.path, path: p });
    }
  }
  return { dir, brief, offers: offerPages.length, section, carried, pages: kept };
}
