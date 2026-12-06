// The writer: what an invented person says in the brief interview, from their hidden taste.
//
// It answers the questions about taste (2, 8, 9, 11, 12, 13) in words, the way people do: a
// liked site or two with what they like about it, a kind of site they would hate to resemble,
// six quick choices, a voice, and a few rules. Some people are vague ("it's so clean") until
// asked again; some answer a quick choice one way and describe a liked site the other; some
// leave things as "don't mind". The facts about the business (questions 1, 3 to 7 and 10) are
// the panel's own, written by hand, and the same for everyone in it.
//
// Only words come out of here. What the product makes of them is the stand-in assistant's job
// (reader.js), which never sees the taste.
import { PHRASES, PART_WORDS, CHOICE_WORDS, PICTURE_WORDS, DONT_MIND_WORDS, FIGHT_WORDS, BARE, pick } from './words.js';
import { DIALS, SECTIONS } from './taste.js';

const POINTER = { scheme: '/taste/colour/scheme', density: '/taste/density', saturation: '/taste/colour/saturation', hero: '/taste/layout/hero' };
// The order a person reaches for when describing a site they like: what no quick choice asks first.
const REASONS = ['/taste/type/heading_class', '/taste/layout/grid', '/taste/shape/radius', '/taste/type/heading_weight', '/taste/type/heading_case', '/taste/layout/align', '/taste/imagery/amount', '/taste/density', '/taste/colour/saturation', '/taste/colour/scheme', '/taste/layout/hero'];
const ASPECT = {
  '/taste/type/heading_class': 'typography', '/taste/type/heading_case': 'typography', '/taste/type/heading_weight': 'typography',
  '/taste/layout/grid': 'layout', '/taste/layout/align': 'layout', '/taste/layout/hero': 'layout', '/taste/shape/radius': 'overall_feel',
  '/taste/imagery/amount': 'imagery', '/taste/density': 'density', '/taste/colour/saturation': 'colour', '/taste/colour/scheme': 'colour',
};
// Invented kinds of site a person might have seen. None is a real site.
const SITES = ['A small museum\'s site I keep going back to', 'A tea merchant\'s site', 'A ferry company\'s timetable site', 'An architect\'s site a friend showed me', 'A bike shop\'s site', 'A local theatre\'s site', 'A seed catalogue\'s site', 'A boatyard\'s site', 'A violin maker\'s site', 'A hill-walking club\'s site'];
// What would feel wrong with their own name on a liked site, when no setting they hate comes to mind.
const NOT_THIS = ['their prices on the first screen', 'the stock photos', 'the pop-up asking for an email', 'the jargon in the headings'];
const HATED = ['Big consultancy sites', 'Those template sites everybody uses', 'Supermarket-style sites', 'Agency sites that try too hard', 'Start-up sites'];

// How this person says a value: the plain way, the oblique way, or one of them by their name.
export function say(person, pointer, value) {
  const list = PHRASES[pointer]?.[value];
  if (!list) return null;
  const o = person.style?.oblique;
  return o === true ? list[1] ?? list[0] : o === 'some' ? pick(list, person.who, pointer) : list[0];
}

const careOf = (person, p) => person.taste[p]?.care ?? 0;
const likeOf = (person, p) => person.taste[p]?.like?.[0];

// Question 11's value for one of the six keys, as this person gives it.
export function choiceOf(person, key) {
  const s = person.style || {};
  if (s.says?.[key] !== undefined) return s.says[key];
  if ((s.dont_mind || []).includes(key)) return 'dont_mind';
  if (key === 'imagery') return person.pictures ?? 'dont_mind';
  if (key === 'motion') return person.motion ?? 'dont_mind';
  const p = POINTER[key];
  return careOf(person, p) >= 1 && likeOf(person, p) !== undefined ? likeOf(person, p) : 'dont_mind';
}

export function fightFor(person) {
  return Object.keys(POINTER).filter((k) => careOf(person, POINTER[k]) >= 3 && choiceOf(person, k) !== 'dont_mind').slice(0, 2);
}

// The reasons a person gives for liking a site: what they care for most, by the order above.
function reasons(person) {
  return REASONS.filter((p) => careOf(person, p) >= 2 && likeOf(person, p) !== undefined)
    .sort((a, b) => careOf(person, b) - careOf(person, a) || REASONS.indexOf(a) - REASONS.indexOf(b))
    .map((p) => ({ pointer: p, aspect: ASPECT[p], words: say(person, p, likeOf(person, p)) }));
}
function hates(person) {
  return Object.keys(DIALS).filter((p) => careOf(person, p) >= 2 && person.taste[p]?.hate?.length)
    .sort((a, b) => careOf(person, b) - careOf(person, a) || REASONS.indexOf(a) - REASONS.indexOf(b))
    .map((p) => ({ pointer: p, aspect: ASPECT[p] ?? 'overall_feel', words: say(person, p, person.taste[p].hate[0]) }));
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// The liked sites, as the person first describes them, and as they describe them when asked
// again. Each site: { site, reasons: [{pointer, aspect, words}], not_this }.
export function likedSites(person) {
  const r = reasons(person);
  const h = hates(person);
  const n = Math.max(1, Math.min(person.style?.likes_sites ?? (r.length > 3 ? 2 : 1), 3));
  const sites = [];
  for (let i = 0; i < n; i++) {
    const mine = i === 0 ? r.slice(0, 3) : r.slice(3 + (i - 1) * 2, 5 + (i - 1) * 2);
    if (!mine.length && i > 0) break;
    sites.push({ site: pick(SITES.filter((s) => !sites.some((x) => x.site === s)), person.who, 'site', String(i)), reasons: mine, not_this: h[i]?.words ?? pick(NOT_THIS, person.who, 'not_this', String(i)) });
  }
  return sites;
}

// What the person says, question by question. `again` is the follow-up the interview asked, if any.
export function said(person, panel, n, again = null) {
  if (n === 2) return `${person.role}.`;
  if (n === 8) {
    const sites = likedSites(person);
    if (again) {
      // Asked what on the screen makes it so, or what would feel wrong: the concrete words now.
      return sites.map((s) => `${s.site}: ${listOf(s.reasons.map((x) => x.words))}.${s.not_this ? ` With our name on it, ${s.not_this} would feel wrong.` : ''}`).join(' ');
    }
    if (person.style?.vague) {
      const s = sites[0];
      return `${s.site}, it is ${pick(BARE, person.who)}.`;
    }
    return sites.map((s) => `${s.site}: ${listOf(s.reasons.map((x) => x.words))}.${s.not_this ? ` With our name on it, ${s.not_this} would feel wrong.` : ''}`).join(' ');
  }
  if (n === 9) {
    const h = hates(person).slice(0, 2);
    if (!h.length) return 'Sites full of stock photos of people shaking hands.';
    return `${pick(HATED, person.who, 'hated')}, with ${listOf(h.map((x) => x.words))}.`;
  }
  if (n === 11) {
    const parts = [];
    for (const k of ['scheme', 'density', 'saturation', 'imagery', 'motion', 'hero']) {
      const v = choiceOf(person, k);
      if (v === 'dont_mind') parts.push(DONT_MIND_WORDS[k]);
      else if (k === 'imagery') parts.push(`${cap(listOf([].concat(v).map((x) => PICTURE_WORDS[x])))}.`);
      else parts.push(CHOICE_WORDS[k][v]);
    }
    const f = fightFor(person);
    if (f.length) parts.push(`I would fight for ${listOf(f.map((k) => FIGHT_WORDS[k]))}.`);
    else parts.push('Nothing I would fight for.');
    return parts.join(' ');
  }
  if (n === 12) {
    const voice = { plain: 'Plain and friendly', businesslike: 'Businesslike', formal: 'Formal and reserved' }[person.voice] ?? 'Don\'t mind the voice';
    const a = likeOf(person, '/taste/tone/assertiveness');
    const claim = a == null ? 'don\'t mind how bold' : a <= 2 ? 'modest, let the evidence speak' : a >= 5 ? 'bold' : 'confident';
    return `${voice}, and ${claim}.`;
  }
  if (n === 13) {
    const s = person.taste[SECTIONS] || {};
    const haves = (s.high || []).map((x) => `${PART_WORDS[x] ?? x} high on the home page`);
    const nots = (s.never || []).map((x) => `${PART_WORDS[x] ?? x} on the home page`);
    const out = [];
    if (haves.length) out.push(`Must have ${listOf(haves)}.`);
    if (nots.length) out.push(`Never ${listOf(nots)}.`);
    if (person.pictures_never?.length) out.push(`No pictures of ${listOf(person.pictures_never)}.`);
    if (!out.length) out.push('Nothing in particular.');
    const walk = fightFor(person).filter((k) => careOf(person, POINTER[k]) >= 3);
    if (walk.length) out.push(`I would walk away over ${listOf(walk.map((k) => FIGHT_WORDS[k]))}.`);
    return out.join(' ');
  }
  return null;
}

// A pasted brief: the panel's facts and this person's taste, in one text, the way a person
// writes one down for the web people. Questions it leaves out are asked in the chat.
export function pasteOf(person, panel) {
  const f = panel.facts;
  const lines = [
    `Website brief for ${panel.company}, from the ${person.role.toLowerCase()}.`,
    '',
    `What we are: ${f[1].said}`,
    `Who it is for: ${f[3].said}`,
    `What visitors should do: ${f[4].said}`,
    `What we sell: ${f[5].said}`,
    `Proof: ${f[6].said}`,
    `What we have: ${f[7].said}`,
    '',
    `Look and feel: ${said(person, panel, 11)}`,
    `Sites I like: ${said(person, panel, 8, { key: 'because' })}`,
    `Sites I would hate to look like: ${said(person, panel, 9)}`,
    `Voice: ${said(person, panel, 12)}`,
    `Rules: ${said(person, panel, 13)}`,
  ];
  return lines.join('\n');
}

// The questions a pasted brief answers in words that are the person's own, by its labels.
export const PASTE_LABELS = { 1: 'What we are', 3: 'Who it is for', 4: 'What visitors should do', 5: 'What we sell', 6: 'Proof', 7: 'What we have', 11: 'Look and feel', 8: 'Sites I like', 9: 'Sites I would hate to look like', 12: 'Voice', 13: 'Rules' };
