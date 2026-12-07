// Several people's briefs become one, by the intake's merge rules
// (reports/intake/merge-rules.json, and section 5 of intake.md). Nothing is averaged: a
// difference is agreed, adopted, yielded by a mild view to a strong one, or made a card.
// Each card is of one of six kinds, and the kind names who settles it. Pure taste is never
// settled in words: it is carried whole into different directions.
//
// The merge is a pure function of the people's own briefs, the decisions taken on the cards so
// far, and today's date. It is run again whenever any of those changes, so a decision is kept
// under a stable key and applied again, and a card keeps the day it was first opened.
import { fold, numbersIn } from './text.js';
import { MAIN, leaf } from './brief.js';
import { WORKING_DAYS, workingDaysBetween } from './days.js';
import { makeDirections } from './directions.js';

const FREE_TEXT = new Set(['/taste/imagery/avoid', '/taste/colour/palette']);
const AUDIENCE_ANSWERS = ['/taste/tone/formality', '/taste/tone/technicality', '/taste/tone/warmth', '/taste/tone/person', '/taste/colour/contrast', '/taste/layout/nav'];
export const LENS_FOR = {
  '/company': ['commercial', 'brand'], '/audience': ['sales', 'commercial'], '/offers': ['commercial', 'sales'], '/proof': ['subject_expert', 'legal'],
  '/content/pages': ['operations', 'commercial'], '/content/assets': ['brand', 'operations'], '/integrations': ['technical', 'operations'],
  '/buying': ['commercial', 'sales'],
};
const SECTION_ORDER = ['hero', 'proof_bar', 'problem', 'offers', 'method', 'results', 'case_studies', 'insights', 'about', 'team', 'faq', 'pricing', 'lead_magnet', 'newsletter', 'cta_band', 'contact_form'];

// Two values of one setting are the same choice: imagery by its first kind (what shows),
// brand colours by what is to be done with them (the check's own rule).
export function same(p, a, b) {
  if (p === '/taste/imagery/kind') return Array.isArray(a) && Array.isArray(b) && a[0] === b[0];
  if (p === '/taste/colour/brand_colours') return a?.policy === b?.policy;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function tasteLeaves(taste, base = '/taste', out = []) {
  for (const [k, v] of Object.entries(taste)) {
    const p = `${base}/${k}`;
    if (v && typeof v === 'object' && 'value' in v) out.push([p, v]);
    else if (v && typeof v === 'object') tasteLeaves(v, p, out);
  }
  return out;
}
const setLeaf = (taste, p, node) => { const parts = p.split('/').slice(2); let o = taste; for (const k of parts.slice(0, -1)) o = (o[k] ??= {}); o[parts.at(-1)] = node; };
const view = (brief, p) => { const n = leaf(brief.taste, p); return n && n.strength && n.strength !== 'no_view' ? { value: n.value, strength: n.strength, evidence: n.evidence } : null; };
const fieldOf = (p) => Object.keys(LENS_FOR).find((f) => p === f || p.startsWith(`${f}/`));

// People whose views on the seven main settings agree on five or more form one package; a
// direction carries a package whole. The decision-maker's is always carried; then the one most
// people share. Returns the packages and who is carried.
export function packagesOf(said, deciderId) {
  const look = (b) => Object.fromEntries(MAIN.map((p) => [p, view(b, p)]).filter(([, v]) => v));
  const sameLook = (a, b) => MAIN.filter((p) => a[p] && b[p] && same(p, a[p].value, b[p].value)).length >= 5;
  const people = said.map((s) => ({ id: s.id, look: look(s.brief) }));
  const packages = [];
  const order = [...people.filter((p) => p.id === deciderId), ...people.filter((p) => p.id !== deciderId)];
  for (const p of order) {
    const home = packages.find((g) => sameLook(g.lead.look, p.look));
    if (home) home.members.push(p.id); else packages.push({ lead: p, members: [p.id] });
  }
  const mine = packages.find((g) => g.members.includes(deciderId)) || packages[0];
  const rest = packages.filter((g) => g !== mine).sort((a, b) => b.members.length - a.members.length);
  const carried = [mine, rest[0]].filter(Boolean);
  return { packages: packages.map((g) => g.members), deciderPackage: mine?.members || [], opposing: rest[0]?.members || [], carried: new Set(carried.flatMap((g) => g.members)) };
}

// The system's recommendation on a question the buyer answers. It is always one value that
// somebody asked for, and says why.
function recommend(p, positions, merged) {
  const buyer = merged.audience.find((a) => a.primary) || merged.audience[0];
  const knows = buyer?.knows_the_field;
  const vals = positions.map((x) => x.value);
  const who = buyer ? `${buyer.label}${knows ? `, who rate their own knowledge of the field at ${knows} of 5` : ''}` : 'the main buyer';
  let value, why;
  if (p === '/taste/tone/technicality') {
    const target = knows == null ? 3 : knows <= 2 ? 2 : knows >= 4 ? 4 : 3;
    value = vals.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) || (Math.abs(b - target) === Math.abs(a - target) && b < a) ? b : a));
    why = `The site is written for ${who}; ${value} of 5 is closest to what they know. A deeper page can serve the specialist.`;
  } else if (p === '/taste/tone/formality') {
    value = knows >= 4 ? Math.max(...vals) : Math.min(...vals);
    why = `${who}: ${knows >= 4 ? 'specialists read a measured, formal voice as care' : 'a buyer who is not a specialist reads a plainer voice faster'}.`;
  } else if (p === '/taste/tone/warmth') {
    value = knows >= 4 ? Math.min(...vals) : Math.max(...vals);
    why = `${who}: ${knows >= 4 ? 'specialists look for the work before the people' : 'a buyer new to the field wants to know who they would deal with'}.`;
  } else if (p === '/taste/tone/person') {
    value = vals.includes('we_you') ? 'we_you' : vals[0];
    why = `The site speaks to ${who}; "we" and "you" says who does what for whom.`;
  } else if (p === '/taste/colour/contrast') {
    value = vals.includes('high') ? 'high' : vals[0];
    why = 'Higher contrast costs no reader anything, and helps those who read on a phone outdoors or with weaker sight.';
  } else if (p === '/taste/layout/nav') {
    const many = merged.offers.length >= 4;
    value = vals.includes(many ? 'full' : 'minimal') ? (many ? 'full' : 'minimal') : vals[0];
    why = `${merged.offers.length} offers: ${many ? 'a full menu lets a buyer find theirs' : 'few enough to reach from the page itself, so a short menu keeps the one action in view'}.`;
  } else {
    value = vals[0];
    why = 'No rule of the buyer\'s points elsewhere.';
  }
  return { value, why, basis: 'audience' };
}

// ---------------------------------------------------------------------------------------------
// The merge.
//   people: [{ id, role, lens, is_decider, status, invited_at, answered_at, passed_over_at, brief }]
//   decisions: { [card key]: { value, by, method, at, reason } }
//   opened: { [card key]: date }   (kept by the caller; filled here for new cards, with since:
//                                    the day the last brief it waited for came in)
// ---------------------------------------------------------------------------------------------
// The words on showing a piece of proof, the most careful first.
const CAREFUL = ['no', 'confirm_first', 'yes'];

export function merge({ people, decisions = {}, opened = {}, today, since = today, intakeId, testData = false, tokens }) {
  const decider = people.find((p) => p.is_decider);
  const said = people.filter((p) => p.status === 'answered' && p.brief);
  const late = people.filter((p) => p.status === 'answered_late' && p.brief);
  const lead = said.find((p) => p.id === decider?.id) || said[0];
  if (!lead) throw new Error('No brief has been handed in yet');
  const B = (p) => p.brief;
  const byId = Object.fromEntries(people.map((p) => [p.id, p]));
  const cards = [];
  const notes = [];
  const lensOwners = (field) => {
    const lenses = LENS_FOR[fieldOf(field)] || [];
    return said.filter((p) => lenses.includes(p.lens)).sort((a, b) => lenses.indexOf(a.lens) - lenses.indexOf(b.lens));
  };

  // ---- the people -----------------------------------------------------------------------------
  // The job a person gave is shown beside the one they were invited as, when the two differ.
  const roleOf = (p) => (p.invited_as && fold(p.invited_as) !== fold(p.role || '') ? `${p.role || 'Not given'} (invited as ${p.invited_as})` : p.role || 'Not given');
  const stakeholders = people.map((p) => ({
    id: p.id, role: roleOf(p), lens: p.lens || 'commercial', is_decider: Boolean(p.is_decider),
    ...(testData ? { simulated: true } : {}),
    status: p.status,
    ...(p.invited_at ? { invited_at: p.invited_at } : {}),
    ...(p.answered_at ? { answered_at: p.answered_at } : {}),
    ...(p.passed_over_at ? { passed_over_at: p.passed_over_at } : {}),
    ...(p.brief ? { brief_id: p.brief.brief_id } : {}),
    ...(p.account ? { account: p.account } : {}),
  }));

  // ---- the business: union, the decision-maker's first ------------------------------------------
  const ordered = [lead, ...said.filter((p) => p !== lead)];
  const audience = [];
  const audienceOf = new Map(); // person id -> merged id of their main buyer
  for (const p of ordered) {
    for (const a of B(p).audience) {
      let hit = audience.find((x) => fold(x.label) === fold(a.label));
      if (!hit) { hit = { id: `a${audience.length + 1}`, label: a.label, wants: a.wants, ...(a.worries ? { worries: a.worries } : {}), ...(a.knows_the_field ? { knows_the_field: a.knows_the_field } : {}) }; audience.push(hit); }
      if (a.primary && !audienceOf.has(p.id)) audienceOf.set(p.id, hit.id);
    }
  }
  // Two people name one offer in more or fewer words: "Private dining" and "Private dining for up
  // to 14 people", "Team" and "Rotaquill Team". An offer whose every word is in another's name is
  // that offer: the first wording stands (the decision-maker's, then by priority), and a fuller
  // line about it is kept where the first had only its name.
  const offers = [];
  const named = (o) => new Set(fold(o.name).split(' ').filter(Boolean).map(stem));
  const within = (x, y) => x.size > 0 && [...x].every((w) => y.has(w));
  for (const p of ordered) for (const o of [...B(p).offers].sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9))) {
    const hit = offers.find((x) => within(named(x), named(o)) || within(named(o), named(x)));
    if (!hit) { offers.push({ id: `o${offers.length + 1}`, name: o.name, one_liner: o.one_liner, priority: offers.length + 1 }); continue; }
    if (o.one_liner && fold(hit.one_liner) === fold(hit.name) && fold(o.one_liner) !== fold(o.name)) hit.one_liner = o.one_liner;
  }
  // Two pieces of proof are one claim when they are of one type and say the same thing: the
  // same words, or a figure in common ("Over 300 classrooms" and "More than 300 classrooms").
  // That holds for one person's own repeats as for two people's, so rewording a figure, or
  // saying it twice, never gets round a "no" on it. The first wording stands; each other
  // wording is kept on record in the item's note. A person counts once on a claim: where they
  // gave it twice with different words on showing it, their more careful word stands.
  const proof = [];
  const proofSays = []; // per merged item: [{ by, may_show, text }]
  const proofKey = []; // per merged item: a key for its card that does not change with wording
  const sameClaim = (a, b) => a.type === b.type && (fold(a.text) === fold(b.text) || numbersIn(a.text).some((n) => numbersIn(b.text).includes(n)));
  for (const p of ordered) for (const item of B(p).proof) {
    let i = proof.findIndex((x) => sameClaim(x, item));
    if (i < 0) {
      i = proof.length;
      proof.push({ id: `p${i + 1}`, type: item.type, text: item.text, may_show: item.may_show, ...(item.source_url ? { source_url: item.source_url } : {}), ...(item.note ? { note: item.note } : {}), ...(item.published ? { published: item.published } : {}), ...(item.author ? { author: structuredClone(item.author) } : {}) });
      proofSays.push([]);
      const nums = numbersIn(item.text);
      proofKey.push(`proof:${item.type}:${nums.length ? nums.join(',') : fold(item.text)}`);
    } else {
      if (!proof[i].source_url && item.source_url) proof[i].source_url = item.source_url;
      // A case study's day and writer: the first person's who gave them; another's, if it
      // differs, is kept on record in the note.
      if (item.published) {
        if (!proof[i].published) proof[i].published = item.published;
        else if (proof[i].published !== item.published) proof[i].note = [proof[i].note, `Also said to be first published on ${item.published} (${p.id}).`].filter(Boolean).join(' ');
      }
      if (item.author) {
        if (!proof[i].author) proof[i].author = structuredClone(item.author);
        else if (fold(proof[i].author.name) !== fold(item.author.name)) proof[i].note = [proof[i].note, `Also said to be written by ${item.author.name} (${p.id}).`].filter(Boolean).join(' ');
      }
      if (fold(proof[i].text) !== fold(item.text)) proof[i].note = [proof[i].note, `Also said as "${item.text}" (${p.id}).`].filter(Boolean).join(' ');
    }
    const own = proofSays[i].find((w) => w.by === p.id);
    if (!own) proofSays[i].push({ by: p.id, may_show: item.may_show });
    else if (CAREFUL.indexOf(item.may_show) < CAREFUL.indexOf(own.may_show)) own.may_show = item.may_show;
  }

  const merged = {
    schema_version: '1.0',
    brief_id: `${intakeId}-merged`,
    kind: 'merged',
    status: 'conflicts_open',
    provenance: { method: 'merged_by_system', created_at: today, ...(testData ? { test_data: true, note: 'An invented company and invented people, made to try the chat intake. No client supplied any of this.' } : {}) },
    company: structuredClone(B(lead).company),
    stakeholders,
    audience,
    goals: null,
    offers,
    proof,
    references: { liked: said.flatMap((p) => B(p).references.liked), disliked: said.flatMap((p) => B(p).references.disliked) },
    taste: {},
    must_haves: [],
    must_nots: [],
    content: null,
    integrations: {},
    conflicts: [],
  };
  // The person the site names: the lead's, else the first who named one. The company's own
  // pages elsewhere: every address anyone gave, once each, five at most. Nothing is made up.
  const person = B(lead).company.person || said.map((p) => B(p).company.person).find(Boolean);
  if (person) merged.company.person = structuredClone(person);
  const profiles = [...new Set(said.flatMap((p) => B(p).company.profiles || []))].slice(0, 5);
  if (profiles.length) merged.company.profiles = profiles;
  const keeps = said.map((p) => B(p).references.current_site).filter(Boolean);
  if (keeps.length) merged.references.current_site = { keep: [...new Set(keeps.flatMap((k) => k.keep))], lose: [...new Set(keeps.flatMap((k) => k.lose))] };

  // ---- a card: one record of a disagreement --------------------------------------------------
  const card = ({ key, field, kind, positions, question, impact, recommendation, rules }) => {
    const c = { key, field, kind, positions, question, impact, recommendation, rules, opened_at: opened[key] ??= since };
    cards.push(c);
    return c;
  };
  const groupsOf = (p, views) => {
    const groups = [];
    for (const [id, v] of views) {
      const g = groups.find((x) => same(p, x.value, v.value));
      if (g) { g.by.push(id); g.strengths.push(v.strength); g.evidence.push(...(v.evidence || [])); } else groups.push({ value: v.value, by: [id], strengths: [v.strength], evidence: [...(v.evidence || [])] });
    }
    return groups;
  };
  const strongest = (strengths) => (strengths.includes('must') ? 'must' : strengths.includes('strong') ? 'strong' : 'mild');

  // ---- the settings, one by one --------------------------------------------------------------
  const pk = packagesOf(said, decider?.id);
  const leaves = tasteLeaves(B(lead).taste).map(([p]) => p);
  for (const p of new Set([...leaves, ...said.flatMap((s) => tasteLeaves(B(s).taste).map(([q]) => q))])) {
    if (p === '/taste/colour/palette') continue;
    const views = said.map((s) => [s.id, view(B(s), p)]).filter(([, v]) => v);
    const base = leaf(B(lead).taste, p) ?? said.map((s) => leaf(B(s).taste, p)).find(Boolean);
    if (p === '/taste/imagery/avoid') {
      const all = [...new Set(views.flatMap(([, v]) => v.value))];
      const strong = views.some(([, v]) => v.strength !== 'mild');
      setLeaf(merged.taste, p, views.length ? { value: all, state: views.length > 1 ? 'agreed' : 'adopted', locked: views.length > 1 || strong, confidence: 'high', by: views.map(([id]) => id) } : { value: [], state: 'inferred', locked: false, confidence: 'low' });
      continue;
    }
    if (!views.length) { if (base) setLeaf(merged.taste, p, { value: structuredClone(base.value), state: 'inferred', locked: false, confidence: 'low' }); continue; }
    const groups = groupsOf(p, views);
    if (groups.length === 1) {
      const g = groups[0];
      const locked = g.by.length > 1 || g.strengths.some((s) => s !== 'mild');
      setLeaf(merged.taste, p, { value: structuredClone(g.value), state: g.by.length > 1 ? 'agreed' : 'adopted', locked, confidence: g.by.length > 1 ? 'high' : 'medium', by: g.by, ...(g.evidence.length ? { evidence: g.evidence } : {}) });
      continue;
    }
    const musts = groups.some((g) => g.strengths.includes('must'));
    // A mild view yields to others who agree and hold theirs strongly. On a main setting it does
    // not while a direction carries that person's look: there it travels with the look.
    if (!musts) {
      const strongGroups = groups.filter((g) => g.strengths.some((s) => s !== 'mild'));
      const losers = groups.filter((g) => !strongGroups.includes(g));
      const carriedLoser = MAIN.includes(p) && losers.some((g) => g.by.some((id) => pk.carried.has(id)));
      if (strongGroups.length === 1 && losers.length && losers.every((g) => g.strengths.every((s) => s === 'mild')) && !carriedLoser) {
        const w = strongGroups[0];
        const lost = losers.flatMap((g) => g.by.map((id) => `${id} held ${JSON.stringify(g.value)}, mildly, and yielded`));
        setLeaf(merged.taste, p, { value: structuredClone(w.value), state: 'yielded', locked: true, confidence: 'medium', by: w.by, evidence: [...w.evidence, ...lost] });
        continue;
      }
    }
    const kind = musts ? 'hard_clash' : AUDIENCE_ANSWERS.includes(p) ? 'audience_answerable' : 'pure_taste';
    // One position for each side and strength: a card says how strongly each person holds it,
    // as their own brief does, so two people on one side with different strengths are two lines.
    const positions = groups.flatMap((g) => [...new Set(g.strengths)].map((st) => {
      const who = g.by.filter((id, i) => g.strengths[i] === st);
      const ev = views.filter(([id]) => who.includes(id)).flatMap(([, v]) => v.evidence || []);
      return { by: who, value: structuredClone(g.value), strength: st, ...(ev.length ? { evidence: ev } : {}) };
    }));
    // While open, and when carried, the brief holds the decision-maker's own side whole.
    const mine = groups.find((g) => g.by.includes(decider?.id)) || [...groups].sort((a, b) => b.by.length - a.by.length)[0];
    const c = card({ key: p, field: p, kind, positions, question: QUESTION[p] || `Which value for ${p.split('/').slice(2).join(' ')}?`, impact: MAIN.includes(p) ? 'high' : 'medium' });
    if (kind === 'audience_answerable') c.recommendation = recommend(p, positions, merged);
    setLeaf(merged.taste, p, { value: structuredClone(mine.value), state: kind === 'pure_taste' ? 'varies_by_direction' : 'open', locked: false, confidence: 'low', by: mine.by, card: c.key });
  }
  // Palette: nobody is asked it; the synthesis fills it later, from the other settings.

  // ---- the one action ---------------------------------------------------------------------------
  const chose = said.filter((s) => !(B(s).goals.primary_action.note || '').startsWith('Not chosen'));
  const actionGroups = [];
  for (const s of chose) { const a = B(s).goals.primary_action; const g = actionGroups.find((x) => x.value === a.type); if (g) g.by.push(s.id); else actionGroups.push({ value: a.type, label: a.label, by: [s.id] }); }
  const secondaryAll = [];
  for (const s of ordered) for (const a of B(s).goals.secondary_actions || []) if (!secondaryAll.some((x) => x.type === a.type)) secondaryAll.push(a);
  let actionCard = null;
  if (actionGroups.length > 1) {
    actionCard = card({ key: '/goals/primary_action', field: '/goals/primary_action', kind: 'priority', positions: actionGroups.map((g) => ({ by: g.by, value: g.value, reason: `"${g.label}"` })), question: 'What is the one thing a visitor should do?', impact: 'high' });
  }
  const pickAction = (type) => {
    const g = actionGroups.find((x) => x.value === type) || actionGroups[0];
    const primary = g ? { type: g.value, label: g.label } : structuredClone(B(lead).goals.primary_action);
    const others = [...actionGroups.filter((x) => x !== g).map((x) => ({ type: x.value, label: x.label })), ...secondaryAll].filter((a, i, all) => a.type !== primary.type && all.findIndex((b) => b.type === a.type) === i).slice(0, 2);
    return { primary_action: primary, ...(others.length ? { secondary_actions: others } : {}) };
  };
  const deciderAction = actionGroups.find((g) => g.by.includes(decider?.id))?.value ?? actionGroups.sort((a, b) => b.by.length - a.by.length)[0]?.value;
  merged.goals = pickAction(deciderAction);

  // ---- the main buyer --------------------------------------------------------------------------
  const buyerGroups = [];
  for (const s of said) { const id = audienceOf.get(s.id); if (!id) continue; const g = buyerGroups.find((x) => x.value === id); if (g) g.by.push(s.id); else buyerGroups.push({ value: id, by: [s.id] }); }
  if (buyerGroups.length > 1) card({ key: '/audience', field: '/audience', kind: 'fact', positions: buyerGroups.map((g) => ({ by: g.by, value: g.value, reason: audience.find((a) => a.id === g.value).label })), question: 'Who is the main buyer the site must win over?', impact: 'high' });
  const setBuyer = (id) => { for (const a of audience) a.primary = a.id === id; };
  setBuyer(buyerGroups.find((g) => g.by.includes(decider?.id))?.value ?? buyerGroups[0]?.value ?? audience[0]?.id);
  // The recommendations above read the main buyer: they are made again now that it is known.
  for (const c of cards) if (c.kind === 'audience_answerable') c.recommendation = recommend(c.field, c.positions, merged);

  // ---- whether each piece of proof may be shown: a fact ------------------------------------------
  proof.forEach((item, i) => {
    const vals = [...new Set(proofSays[i].map((x) => x.may_show))];
    // One word on it (a person's more careful one, where they gave it twice): that word stands.
    if (vals.length < 2) { item.may_show = vals[0] ?? item.may_show; return; }
    const positions = vals.map((v) => ({ by: proofSays[i].filter((x) => x.may_show === v).map((x) => x.by), value: v }));
    card({ key: proofKey[i], field: `/proof/${i}/may_show`, kind: 'fact', positions, question: `May "${item.text}" be shown?`, impact: 'low' });
    // While open, the most careful side stands: nothing is shown on a word not yet given.
    item.may_show = vals.includes('no') ? 'no' : 'confirm_first';
  });

  // ---- what exists, and where things go: facts --------------------------------------------------
  const factFrom = (path, get, unknown) => {
    const views = said.map((s) => [s.id, get(B(s))]).filter(([, v]) => v != null && v !== unknown);
    const vals = [...new Set(views.map(([, v]) => v))];
    if (vals.length > 1) card({ key: path, field: path, kind: 'fact', positions: vals.map((v) => ({ by: views.filter(([, x]) => x === v).map(([id]) => id), value: v })), question: QUESTION[path], impact: 'low' });
    return views.find(([id]) => id === decider?.id)?.[1] ?? views[0]?.[1] ?? unknown;
  };
  const assets = {
    logo: factFrom('/content/assets/logo', (b) => b.content.assets?.logo, 'unknown'),
    photos: factFrom('/content/assets/photos', (b) => b.content.assets?.photos, 'unknown'),
    brand_guidelines: factFrom('/content/assets/brand_guidelines', (b) => b.content.assets?.brand_guidelines, 'unknown'),
  };
  merged.integrations = {
    articles_feed: factFrom('/integrations/articles_feed', (b) => b.integrations?.articles_feed, 'not_decided'),
    lead_delivery: factFrom('/integrations/lead_delivery', (b) => b.integrations?.lead_delivery, 'not_decided'),
  };

  // ---- what a buyer asks first: what it costs, how it starts, how to reach the business: facts ----
  // Each part as one person gave it whole; two people who gave it differently open a card.
  const factOf = (path, get) => {
    const views = said.map((s) => [s.id, get(B(s))]).filter(([, v]) => v != null);
    const keys = [...new Set(views.map(([, v]) => JSON.stringify(v)))];
    if (keys.length > 1) card({ key: path, field: path, kind: 'fact', positions: keys.map((k) => ({ by: views.filter(([, x]) => JSON.stringify(x) === k).map(([id]) => id), value: JSON.parse(k) })), question: QUESTION[path], impact: 'low' });
    const pick = views.find(([id]) => id === decider?.id)?.[1] ?? views[0]?.[1];
    return pick == null ? undefined : structuredClone(pick);
  };
  const buying = {};
  for (const part of ['pricing', 'first_steps', 'contact']) { const v = factOf(`/buying/${part}`, (b) => b.buying?.[part]); if (v !== undefined) buying[part] = v; }
  if (Object.keys(buying).length) {
    // In the brief's own order: after what the company sells.
    const inOrder = {};
    for (const [k, v] of Object.entries(merged)) { inOrder[k] = v; if (k === 'offers') inOrder.buying = buying; }
    for (const k of Object.keys(merged)) delete merged[k];
    Object.assign(merged, inOrder);
  }

  // ---- rules: each person's, as they gave them, each with a test --------------------------------
  for (const s of ordered) {
    for (const r of B(s).must_haves) merged.must_haves.push({ ...structuredClone(r), id: `m${merged.must_haves.length + 1}`, check: r.check || { type: 'human_review' } });
    for (const r of B(s).must_nots) merged.must_nots.push({ ...structuredClone(r), id: `n${merged.must_nots.length + 1}`, check: r.check || { type: 'human_review' } });
  }

  // ---- one person's must-have section is another's must-not: the decision-maker settles it ---------
  // A walk-away on either side makes it a hard clash; otherwise it is a priority. Both are the
  // decision-maker's, before any direction is made.
  const sectionClash = new Map();
  for (const r of merged.must_haves) if (r.check?.type === 'section_present') (sectionClash.get(r.check.target) || sectionClash.set(r.check.target, { haves: [], nots: [] }).get(r.check.target)).haves.push(r);
  for (const r of merged.must_nots) if (r.check?.type === 'section_absent' && sectionClash.has(r.check.target)) sectionClash.get(r.check.target).nots.push(r);
  for (const [t, { haves, nots }] of sectionClash) {
    if (!nots.length) continue;
    const side = (rules, value) => ({ by: [...new Set(rules.flatMap((r) => r.by))], value, strength: rules.some((r) => r.non_negotiable) ? 'must' : 'strong', reason: rules.map((r) => r.text).join(' ') });
    const positions = [side(haves, 'include'), side(nots, 'leave_out')];
    card({ key: `section:${t}`, field: '/content/home_sections', kind: positions.some((x) => x.strength === 'must') ? 'hard_clash' : 'priority', positions, question: `Must the home page have a ${t.replace(/_/g, ' ')} section? One person must have it, another must not.`, impact: 'high', rules: { haves, nots, section: t } });
  }
  // ---- one person's must-have is another's must-not on the same subject, said in words --------------
  // "An online shop for the teas" and "No online shop: we sell through stockists": not a home-page
  // section, so the check above does not see it. When everything the one rule is about is in the
  // other (its words, joining and generic words aside; the rule's first clause, not its reason), it is the same subject, and the
  // decision-maker settles it as above. A wider overlap ("photos of our team" and "no stock
  // photos") is left to the decision-maker's reading of the rules in words.
  const subject = (text) => new Set(fold(text).split(' ').filter((w) => w.length >= 3 && !RULE_GENERIC.has(w)).map(stem));
  // A rule's own subject is its first clause: "No online shop: we sell through cafés" is about an
  // online shop; what follows the colon is the reason.
  const head = (text) => text.split(/[:;,.(]| - | – | — /)[0];
  const inSection = (r) => r.check?.type === 'section_present' || r.check?.type === 'section_absent';
  for (const h of merged.must_haves) {
    for (const n of merged.must_nots) {
      if (inSection(h) && inSection(n) && h.check.target === n.check.target) continue;
      if (h.by.some((id) => n.by.includes(id))) continue;
      const a = subject(h.text), b = subject(n.text);
      const a1 = subject(head(h.text)), b1 = subject(head(n.text));
      if (!a1.size || !b1.size) continue;
      const within = (x, y) => [...x].every((w) => y.has(w));
      if (!within(b1, a) && !within(a1, b)) continue;
      const side = (r, value) => ({ by: [...r.by], value, strength: r.non_negotiable ? 'must' : 'strong', reason: r.text });
      const positions = [side(h, 'include'), side(n, 'leave_out')];
      card({ key: `rule:${fold(h.text).slice(0, 60)}|${fold(n.text).slice(0, 60)}`, field: '/must_haves', kind: positions.some((x) => x.strength === 'must') ? 'hard_clash' : 'priority', positions, question: `One person says the site must have "${h.text}"; another says it must never have "${n.text}". Which stands?`, impact: 'high', rules: { haves: [h], nots: [n], section: null } });
    }
  }
  const rulesInWords = [...merged.must_haves.map((r) => ({ rule: `must have: ${r.text}`, by: r.by })), ...merged.must_nots.map((r) => ({ rule: `never: ${r.text}`, by: r.by }))]
    .filter((x, i) => ![...merged.must_haves, ...merged.must_nots][i].check?.type?.startsWith('section_'))
    .map((x) => ({ rule: x.rule, who: x.by.map((id) => roleOf(byId[id] || { role: id })) }));

  // ---- content ----------------------------------------------------------------------------------
  const sections = new Map();
  for (const s of said) for (const h of B(s).content.home_sections) sections.set(h.type, sections.get(h.type) || Boolean(h.required));
  const avoid = [...new Set(said.flatMap((s) => B(s).content.vocabulary?.avoid || []))];
  const messages = [];
  const messagesOf = new Map();
  for (const s of ordered) for (const m of B(s).content.key_messages) {
    if (!messages.some((x) => fold(x) === fold(m))) { messages.push(m); messagesOf.set(s.id, [...(messagesOf.get(s.id) || []), m]); }
  }
  // The site takes five key messages. With more, which come first is a priority: each person's
  // own messages are one side, the decision-maker chooses whose lead, and none is lost: every
  // message stays on the card's record.
  let messageCard = null;
  if (messages.length > 5) {
    messageCard = card({ key: '/content/key_messages', field: '/content/key_messages', kind: 'priority', positions: [...messagesOf].map(([id, list]) => ({ by: [id], value: list })), question: `${messages.length} key messages were given, and the site takes five. Whose come first?`, impact: 'medium' });
  }
  const pickMessages = (first) => [...(first || []), ...messages.filter((m) => !(first || []).includes(m))].slice(0, 5);
  merged.content = {
    home_sections: SECTION_ORDER.filter((t) => sections.has(t)).map((t) => ({ type: t, ...(sections.get(t) ? { required: true } : {}) })),
    key_messages: pickMessages(messagesOf.get(lead.id)),
    ...(avoid.length ? { vocabulary: { avoid } } : {}),
    assets,
  };

  // ---- decisions taken, and the time limits --------------------------------------------------
  const deciderSide = (c) => c.positions.find((x) => x.by.includes(decider?.id));
  // A question of fact on which the person whose field it is took a side in their own brief is
  // settled by that answer, at once: their word is the fact, and silence afterwards changes
  // nothing. The decision-maker may overrule. Among people whose lens covers it, the lens
  // listed first goes first; if those disagree among themselves, the card stays open.
  const ownersAnswer = (c) => {
    if (c.kind !== 'fact') return null;
    const lenses = LENS_FOR[fieldOf(c.field)] || [];
    const parties = c.positions.flatMap((x) => x.by.map((id) => ({ id, value: x.value }))).filter((x) => lenses.includes(byId[x.id]?.lens));
    if (!parties.length) return null;
    const rank = Math.min(...parties.map((x) => lenses.indexOf(byId[x.id].lens)));
    const first = parties.filter((x) => lenses.indexOf(byId[x.id].lens) === rank);
    if (first.some((x) => x.id === decider?.id) || new Set(first.map((x) => JSON.stringify(x.value))).size > 1) return null;
    return { value: structuredClone(first[0].value), by: first[0].id, method: 'lens_owner', at: c.opened_at, own_brief: true };
  };
  for (const c of cards) {
    let d = decisions[c.key];
    if (d && !c.positions.some((x) => same(c.field, x.value, d.value)) && d.method !== 'left_off' && d.method !== 'rule') d = null; // the sides changed since
    if (!d) d = ownersAnswer(c);
    // A question of fact that waits on someone other than the decision-maker: after five working
    // days of silence the decision-maker's side stands; with no side of theirs, the claim is left off.
    if (!d && c.kind === 'fact' && workingDaysBetween(c.opened_at, today) >= WORKING_DAYS) {
      const owners = lensOwners(c.field);
      if (owners.length && owners[0].id !== decider?.id) {
        const mine = deciderSide(c);
        d = mine ? { value: mine.value, by: decider.id, method: 'silence', at: today } : { value: c.field.startsWith('/proof/') ? 'no' : c.positions[0].value, by: 'time_limit', method: 'left_off', at: today };
      }
    }
    if (d) c.decision = d;
  }

  // ---- the cards, numbered, and what each decision does to the brief ----------------------------
  const conflicts = [];
  cards.forEach((c, i) => {
    const id = `c${i + 1}`;
    c.id = id;
    const carried = c.kind === 'pure_taste' && !c.decision;
    const resolution = carried
      ? { state: 'carried_into_directions', method: 'shown_as_directions' }
      : c.decision
        ? { state: 'settled', method: c.decision.method, value: structuredClone(c.decision.value), settled_by: c.decision.by, settled_at: c.decision.at, ...(c.decision.reason ? { note: c.decision.reason } : c.decision.own_brief ? { note: 'Their own brief answers it, as the person whose field it is. The decision-maker may overrule.' } : {}) }
        : { state: 'open' };
    conflicts.push({ id, field: c.field, kind: c.kind, impact: c.impact, question: c.question, positions: c.positions, ...(c.recommendation ? { recommendation: c.recommendation } : {}), resolution, opened_at: c.opened_at });
    if (c.field.startsWith('/taste/')) {
      const node = leaf(merged.taste, c.field);
      delete node.card;
      node.conflict = id;
      if (c.decision) Object.assign(node, { value: structuredClone(c.decision.value), state: 'settled', locked: true, confidence: 'high', by: c.positions.filter((x) => same(c.field, x.value, c.decision.value)).flatMap((x) => x.by) });
    } else if (c.decision) {
      if (c.field === '/goals/primary_action') merged.goals = pickAction(c.decision.value);
      else if (c.field === '/audience') setBuyer(c.decision.value);
      else if (c.field.startsWith('/proof/')) merged.proof[Number(c.field.split('/')[2])].may_show = c.decision.value;
      else if (c.field.startsWith('/content/assets/')) merged.content.assets[c.field.split('/').pop()] = c.decision.value;
      else if (c.field.startsWith('/integrations/')) merged.integrations[c.field.split('/').pop()] = c.decision.value;
      else if (c.field.startsWith('/buying/')) merged.buying[c.field.split('/').pop()] = structuredClone(c.decision.value);
      else if (c.field === '/content/key_messages') merged.content.key_messages = pickMessages(c.decision.value);
      else if (c.rules) {
        // The side that lost stays on this card's record; its rules leave the brief's lists.
        const { haves, nots, section } = c.rules;
        const lost = new Set((c.decision.value === 'include' ? nots : haves).map((r) => r.id));
        merged.must_haves = merged.must_haves.filter((r) => !lost.has(r.id));
        merged.must_nots = merged.must_nots.filter((r) => !lost.has(r.id));
        const has = !section || merged.content.home_sections.some((x) => x.type === section);
        if (!section) { /* a rule in words: only the lists change */ } else if (c.decision.value === 'leave_out') merged.content.home_sections = merged.content.home_sections.filter((x) => x.type !== section);
        else if (!has) merged.content.home_sections = SECTION_ORDER.filter((x) => x === section || merged.content.home_sections.some((h) => h.type === x)).map((x) => merged.content.home_sections.find((h) => h.type === x) || { type: x, required: true });
      }
    }
  });
  merged.conflicts = conflicts;

  // ---- late briefs: kept and compared, never let in by the back door --------------------------------
  const lateViews = [];
  for (const s of late) {
    for (const [p, n] of tasteLeaves(B(s).taste)) {
      if (FREE_TEXT.has(p) || !n.strength || n.strength === 'no_view') continue;
      const m = leaf(merged.taste, p);
      if (!m || same(p, m.value, n.value)) continue;
      lateViews.push({ by: s.id, field: p, value: n.value, strength: n.strength, received_at: s.answered_at, reopened: false, note: 'Came in after this person was passed over. It reopens the point only if the decision-maker agrees.' });
    }
  }
  if (lateViews.length) merged.late_views = lateViews;

  // ---- directions, once nothing is open ----------------------------------------------------------
  const open = conflicts.filter((c) => c.resolution.state === 'open');
  if (!open.length) {
    merged.status = 'ready';
    const made = makeDirections(merged, { said, packages: pk, deciderId: decider?.id, tokens });
    if (made.directions.length) merged.directions = made.directions;
    notes.push(...made.notes);
  }
  merged.approval = { state: 'brief_confirmed', brief_confirmed_by: said.map((s) => s.id) };

  // ---- the board, as people see it ----------------------------------------------------------------
  const board = cards.map((c) => {
    const auto = Boolean(c.decision?.own_brief);
    const owners = c.kind === 'fact' ? (auto ? [byId[c.decision.by]] : lensOwners(c.field)) : [];
    const settles = auto ? `${roleOf(byId[c.decision.by])}, whose field it is, answered it in their own brief; the decision-maker may overrule`
      : c.kind === 'pure_taste' ? 'nobody: each direction takes one side, and choosing a direction settles it'
      : c.kind === 'fact' && owners.length && owners[0].id !== decider?.id ? `${byId[owners[0].id].role}, whose field it is; the decision-maker may overrule. After five working days of silence the decision-maker's side stands`
        : 'the decision-maker';
    return {
      card: c.id,
      question: c.question,
      kind: c.kind,
      sides: c.positions.map((x) => ({ value: x.value, who: x.by.map((id) => (byId[id] ? roleOf(byId[id]) : id)), how_strongly: x.strength, ...(x.reason ? { reason: x.reason } : {}) })),
      ...(c.recommendation ? { recommended: c.recommendation } : {}),
      who_settles: settles,
      state: conflicts.find((x) => x.id === c.id).resolution.state,
      may_settle: c.kind === 'pure_taste' ? [] : c.kind === 'fact' ? [...new Set([...(owners.length ? [owners[0].id] : []), decider?.id].filter(Boolean))] : [decider?.id].filter(Boolean),
      ...(auto ? { overrulable: true } : {}),
      key: c.key,
      ...(owners.length ? { lens_owner: owners[0].id } : {}),
    };
  });
  return { brief: merged, board, opened, notes, packages: pk, rulesInWords };
}

// A word's stem, for telling that two people speak of one thing: "order", "orders", "ordering"
// and "ordered" are one word; so are "price", "prices" and "pricing". Light by design: plural s,
// -ing, -ed and a final e come off, and a doubled last letter is made single ("shopping", "shop").
export function stem(w) {
  let s = w;
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 5 && s.endsWith('ed')) s = s.slice(0, -2);
  if (s.length > 4 && /([b-df-hj-np-tv-z])\1$/.test(s) && !/(ll|ss|ff|zz)$/.test(s)) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

// Words that say nothing of what a rule is about.
const RULE_GENERIC = new Set(['the', 'and', 'for', 'our', 'any', 'all', 'with', 'site', 'website', 'page', 'pages', 'home', 'homepage', 'every', 'must', 'never', 'have', 'has', 'show', 'shows', 'shown', 'showing', 'should', 'clear', 'clearly', 'always', 'thing', 'things', 'anything', 'about', 'more', 'less', 'make', 'look', 'feel', 'want', 'need', 'would', 'could', 'also', 'just', 'like', 'them', 'their', 'they', 'there', 'where', 'which', 'what', 'when', 'that', 'this', 'those', 'these', 'from', 'into', 'over', 'very', 'much', 'many', 'some', 'such', 'only', 'each', 'other', 'use', 'using', 'used', 'being', 'been', 'were', 'will', 'your', 'you', 'ours', 'not', 'don', 'dont', 'no', 'nor', 'without', 'any', 'kind', 'sort', 'way', 'one', 'two', 'its', 'are', 'can', 'get', 'see', 'put', 'top', 'via', 'but', 'than', 'too', 'out', 'who', 'how', 'why']);

const QUESTION = {
  '/taste/colour/scheme': 'A light page, or a dark one?',
  '/taste/density': 'One idea a screen, or a lot to scan?',
  '/taste/colour/saturation': 'Quiet colour, or bold?',
  '/taste/imagery/kind': 'What kind of pictures first?',
  '/taste/motion': 'Movement on the page, or none?',
  '/taste/layout/hero': 'What should a stranger see first?',
  '/taste/tone/formality': 'How formal should the words be?',
  '/taste/tone/warmth': 'How personal should the voice be?',
  '/taste/tone/person': '"We" and "you", or the firm described from outside?',
  '/taste/tone/assertiveness': 'How boldly should the site claim?',
  '/taste/tone/technicality': 'How technical should the words be?',
  '/taste/colour/brand_colours': 'What to do with the brand colours?',
  '/taste/colour/contrast': 'Standard contrast, or high?',
  '/taste/layout/nav': 'A short menu, or a full one?',
  '/content/assets/logo': 'Is there a logo to use?',
  '/content/assets/photos': 'Are there photos of your own?',
  '/content/assets/brand_guidelines': 'Are there brand guidelines?',
  '/integrations/articles_feed': 'Should articles published elsewhere appear on the site by themselves?',
  '/integrations/lead_delivery': 'Where should enquiries from the site land?',
  '/buying/pricing': 'What does it cost, and may the prices be shown?',
  '/buying/first_steps': 'What are a buyer\'s first steps, and how long does each take?',
  '/buying/contact': 'Which email address and phone number should a buyer use?',
};
