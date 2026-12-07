// Whether each page of a built site offers a next step that fits where the page stands in a
// buyer's path, and each form a fitting one after it is sent; and whether those steps are the
// same for every visitor. It reads the built folder alone: the manifest's account of the steps
// (build.json, next_steps) and the pages themselves, where every step must be shown inside an
// element of the class "next-step". The stages are the core's (core/foundation/next-steps.js).
//
//   node bin/next-steps.js <built folder> [--json]
//
// What fits, by the stage of the page:
//   learn    (an article, the list of articles, a topic): its first step leads on, to a service,
//            a case study, the method, pricing, an offer's form or the main action; never to
//            more reading alone.
//   compare  (a service, a case study and their list, the company's page, a plain page): its
//            first step is the main action, pricing or an offer's form.
//   decide   (pricing): its first step is the main action.
//   after    (the thank-you page of a form, and the line the form shows in place): a step, and
//            none that asks again for what that form asked for.
// The home page offers the main action; the contact page and an offer's own page offer their
// form; a legal page and the not-found page stand outside the path.
// No step's link may carry a query (?...), and no next-step element may hold a script or an
// event handler: a step remembers nothing and tells nothing about who follows it.
import fs from 'node:fs';
import path from 'node:path';
import { STAGES } from '../core/foundation/next-steps.js';

const stageOf = (kind) => Object.entries(STAGES).find(([, kinds]) => kinds.includes(kind))?.[0] || null;
const FORM_PAGES = ['contact', 'landing'];
const OUTSIDE = ['legal', 'notfound'];
const ASKS_OF_FORM = { contact: 'enquiry', download: 'download', newsletter: 'newsletter' };

// The elements of a page that hold next steps, and the links in each.
export function nextStepElements(html) {
  const out = [];
  const open = /<(aside|p|ul)\b([^>]*\bclass="([^"]*\bnext-step\b[^"]*)"[^>]*)>/g;
  for (const m of html.matchAll(open)) {
    const end = html.indexOf(`</${m[1]}>`, m.index);
    const inner = end < 0 ? '' : html.slice(m.index + m[0].length, end);
    out.push({ tag: m[1], cls: m[3], hidden: /\bhidden\b/.test(m[2]), html: m[0] + inner, links: linksIn(inner) });
  }
  return out;
}
const linksIn = (html) => [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({ href: /\bhref="([^"]*)"/.exec(m[1])?.[1] ?? '', label: m[2].replace(/<[^>]+>/g, '').trim(), action: /\bdata-action="([^"]*)"/.exec(m[1])?.[1] || null }));

// The forms of a page: what each asks for, the thank-you page it leads to, the steps it shows in place.
export function formsOf(html) {
  return [...html.matchAll(/<form\b[^>]*data-lead-form[^>]*>[\s\S]*?<\/form>/g)].map((m) => {
    const f = m[0];
    const kind = /\bdata-form="([^"]*)"/.exec(f)?.[1] || 'contact';
    const inPlace = nextStepElements(f).find((e) => /\blead-form__next\b/.test(e.cls));
    return { asks: ASKS_OF_FORM[kind] || kind, offers: /name="offers" value="([^"]*)"/.exec(f)?.[1] || '', thanks: /name="thanks" value="([^"]*)"/.exec(f)?.[1] || null, inPlace: inPlace ? { hidden: inPlace.hidden, links: inPlace.links } : null };
  });
}

const bare = (href) => href.split('#')[0];
const internal = (href) => href.startsWith('/') && !href.startsWith('//');

export function checkNextSteps(outDir) {
  const pub = path.join(outDir, 'public');
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8'));
  const plan = manifest.next_steps || null;
  const byPath = new Map(manifest.pages.map((p) => [p.path, p]));
  const htmlOf = new Map(manifest.pages.map((p) => [p.path, fs.readFileSync(path.join(pub, p.file), 'utf8')]));
  const formsAt = new Map(manifest.pages.map((p) => [p.path, formsOf(htmlOf.get(p.path))]));
  // What a step's address asks for, when it is a page whose purpose is a form.
  const asksAt = (href) => { const p = byPath.get(bare(href)); return p && FORM_PAGES.includes(p.kind) ? formsAt.get(p.path)[0]?.asks || null : null; };
  const kindAt = (href) => byPath.get(bare(href))?.kind || null;
  const isAction = (s, which) => s.step === which;
  const problems = [];
  const pages = [];

  // Whether one step of a page leads somewhere a visitor may go, and tells nothing of them.
  const sound = (where, href) => {
    if (href.includes('?')) return `${where}: the step ${href} carries a query`;
    if (internal(href)) {
      const p = byPath.get(bare(href));
      if (!p) return `${where}: the step ${href} leads to no page of the site`;
      if (p.kind === 'thanks' || p.kind === 'notfound') return `${where}: the step ${href} leads to a page that nobody should be sent to`;
    } else if (!/^https:\/\//.test(href) && !/^(mailto|tel):/.test(href)) return `${where}: the step ${href} is not an address a visitor can open`;
    return null;
  };
  const firstFits = (stage, s) => {
    if (stage === 'learn') return isAction(s, 'primary') || isAction(s, 'secondary') || ['service', 'case_study', 'case_studies', 'page', 'about', 'landing', 'contact'].includes(kindAt(s.href)) || Boolean(s.asks) || !internal(s.href);
    if (stage === 'compare') return isAction(s, 'primary') || s.step === 'pricing' || FORM_PAGES.includes(kindAt(s.href)) || Boolean(s.asks);
    if (stage === 'decide') return isAction(s, 'primary') || FORM_PAGES.includes(kindAt(s.href));
    return true;
  };
  const asksAgain = (after, s) => s.asks === after || asksAt(s.href) === after;

  for (const p of manifest.pages) {
    const html = htmlOf.get(p.path);
    const shown = nextStepElements(html);
    for (const e of shown) {
      if (/<script\b|\son[a-z]+=/i.test(e.html)) problems.push(`${p.path}: a next-step element holds a script or an event handler`);
      for (const l of e.links) if (l.href.includes('?')) problems.push(`${p.path}: the link ${l.href} of a next-step element carries a query`);
    }
    const row = { path: p.path, kind: p.kind, stage: null, steps: [], fits: true, why: '' };
    pages.push(row);
    if (p.kind === 'home') {
      const main = linksIn(html).find((l) => l.action === 'primary');
      Object.assign(row, { stage: 'all', steps: main ? [{ step: 'primary', href: main.href }] : [], fits: Boolean(main), why: main ? 'the main action' : 'no main action' });
      continue;
    }
    if (FORM_PAGES.includes(p.kind)) {
      Object.assign(row, { stage: 'decide', fits: p.forms > 0, why: p.forms > 0 ? 'its form is the step' : 'no form' });
      continue;
    }
    if (OUTSIDE.includes(p.kind)) { Object.assign(row, { stage: 'outside', why: 'outside the path' }); continue; }
    const kind = plan?.kinds?.[p.path] || (p.kind === 'thanks' ? 'after_enquiry' : p.kind);
    const stage = stageOf(kind);
    const steps = plan?.pages?.[p.path] || [];
    row.stage = stage;
    row.kind = kind;
    row.steps = steps;
    const said = [];
    if (!steps.length) said.push('no next step');
    const links = shown.filter((e) => !/\blead-form__next\b/.test(e.cls)).flatMap((e) => e.links.map((l) => bare(l.href)));
    for (const s of steps) {
      const bad = sound(p.path, s.href);
      if (bad) said.push(bad);
      if (!links.includes(bare(s.href))) said.push(`the step ${s.href} is not shown in a next-step element`);
      if (bare(s.href) === p.path) said.push(`the step ${s.href} is the page itself`);
    }
    if (steps.length && !firstFits(stage, steps[0])) said.push(`its first step, ${steps[0].step} (${steps[0].href}), does not lead on from the ${stage} stage`);
    if (stage === 'after') for (const s of steps) if (asksAgain(kind.slice(6), s)) said.push(`it offers ${s.href}, which asks again for what the form just asked for`);
    row.fits = !said.length;
    row.why = said.join('; ') || steps.map((s) => s.step).join(', ');
    for (const s of said) problems.push(`${p.path}: ${s}`);
  }

  // Each form: the thank-you page it leads to follows its kind, and the steps it shows in place are that page's.
  const forms = [];
  for (const p of manifest.pages) {
    for (const f of formsAt.get(p.path)) {
      const t = f.thanks && byPath.get(bare(f.thanks));
      const after = t ? plan?.kinds?.[t.path] || null : null;
      const thanksSteps = t ? (plan?.pages?.[t.path] || []).map((s) => bare(s.href)) : [];
      const inPlace = f.inPlace ? f.inPlace.links.map((l) => bare(l.href)) : [];
      const said = [];
      if (!t || t.kind !== 'thanks') said.push(`its thank-you page ${f.thanks} is not a thank-you page of the site`);
      else if (after !== `after_${f.asks}`) said.push(`it asks for ${f.asks}, and its thank-you page ${t.path} follows ${after ? after.slice(6) : 'any form'}`);
      if (!f.inPlace) said.push('it shows no next step in place once sent');
      else {
        if (!f.inPlace.hidden) said.push('its next step shows before the form is sent');
        if (JSON.stringify(inPlace) !== JSON.stringify(thanksSteps)) said.push(`it shows ${inPlace.join(', ') || 'nothing'} in place, and its thank-you page offers ${thanksSteps.join(', ') || 'nothing'}`);
        for (const href of inPlace) if (asksAt(href) === f.asks) said.push(`it offers ${href} in place, which asks again for ${f.asks}`);
      }
      forms.push({ page: p.path, offers: f.offers, asks: f.asks, thanks: f.thanks, inPlace, fits: !said.length, why: said.join('; ') });
      for (const s of said) problems.push(`${p.path}, the form for ${f.offers || f.asks}: ${s}`);
    }
  }
  return { core: manifest.core?.version || manifest.core || null, planned: Boolean(plan), pages, forms, problems };
}

// The same, as lines a person reads.
export function sayNextSteps(r) {
  const lines = [];
  lines.push('Pages:');
  for (const p of r.pages) lines.push(`  ${p.fits ? 'ok  ' : 'MISS'} ${p.path.padEnd(48)} ${String(p.kind).padEnd(16)} ${String(p.stage).padEnd(8)} ${p.steps.map((s) => s.href).join(' , ') || '-'}   ${p.why}`);
  lines.push('Forms:');
  for (const f of r.forms) lines.push(`  ${f.fits ? 'ok  ' : 'MISS'} ${f.page.padEnd(48)} ${f.asks.padEnd(10)} -> ${String(f.thanks).padEnd(26)} in place: ${f.inPlace.join(' , ') || '-'}${f.why ? `   ${f.why}` : ''}`);
  lines.push(r.problems.length ? `${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}.` : 'Every page and every form offers a fitting next step.');
  return lines.join('\n');
}
