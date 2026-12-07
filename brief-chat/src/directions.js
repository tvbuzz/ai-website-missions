// Directions: the few different sites a client chooses between, made from a merged brief with
// nothing left open (intake.md, section 6).
//
//  - closest_to_brief takes the brief's own values: the decision-maker's side of each carried
//    disagreement, whole.
//  - other_side takes, on each carried disagreement, the side of the strongest other package
//    of looks, whole. With one person, or when everyone shares one look, it takes the other
//    side of the settings the brief is least sure of: those nobody holds strongly.
//  - stretch is led by the buyer and the goal, from one of the token table's recipes whose
//    needs the brief can meet. It may leave every side of a taste disagreement, and says so.
//
// No direction changes a locked setting. Any two differ on four or more of the seven main
// settings, and always on the first screen; the generator's own check is run on them, and a
// direction that cannot be made far enough from the others is not made.
//
// Where the people agreed on too much for that (the first screen is locked, or fewer than four
// of the seven are free), two directions are still made, by the token table's rule for an
// agreed brief: the second keeps every setting they agreed on, the first screen among them, and
// takes the other side of each carried disagreement, as other_side does; and it is put together
// differently, from the core's fixed arrangements, by moving only what nobody fixed: the first
// screen where it is free and the content can fill another, the arrangement of lists, the
// alignment and the density. Its home page takes its sections in another order. Only where
// nothing free changes enough of how the pages are put together is one direction made: it says
// why (only_one), in words the review screen shows the client, and may be approved alone.
import { MAIN, leaf } from './brief.js';
import { same } from './merge.js';
import { structureApart, arrangementsOf } from '../../core/theme/resolve.js';

const ALTERNATIVES = {
  '/taste/layout/hero': ['statement', 'proof_led', 'editorial_lead', 'split_media', 'data_led'],
  '/taste/layout/grid': ['cards', 'ruled_columns', 'asymmetric', 'single_column'],
  '/taste/colour/scheme': ['light', 'dark', 'mixed'],
  '/taste/type/heading_class': ['sans_grotesque', 'serif_modern', 'sans_humanist', 'serif_classic', 'sans_geometric', 'slab'],
  '/taste/density': ['airy', 'dense', 'balanced'],
  '/taste/imagery/kind': [['data_visualisation', 'diagram'], ['photo_people'], ['typographic'], ['photo_places_things'], ['illustration']],
  '/taste/tone/assertiveness': [2, 4, 5, 1, 3],
};
const FAMILY = {
  statement: { name: 'The Statement', idea: 'It earns trust by what it believes, said plainly.', first: 'What they stand for, in one sentence, and the one thing to do next.', recipe: 'point_of_view' },
  editorial_lead: { name: 'The Journal', idea: 'It earns trust by what it has published.', first: 'These people publish serious work, and here is the newest piece.', recipe: 'published_work' },
  proof_led: { name: 'The Evidence', idea: 'It earns trust by what it has done for customers like the visitor.', first: 'This worked for a company like mine, and here is how.', recipe: 'results' },
  split_media: { name: 'The Showcase', idea: 'It earns trust by showing the thing itself.', first: 'Here is what they do, and what it looks like.', recipe: 'the_product' },
  data_led: { name: 'The Figures', idea: 'It earns trust by one figure that says what the work is worth.', first: 'A number that says what working with them changes.', recipe: 'the_product' },
};
const LABEL = {
  '/taste/layout/hero': 'the first screen', '/taste/layout/grid': 'the arrangement', '/taste/colour/scheme': 'the page colour', '/taste/type/heading_class': 'the heading type',
  '/taste/density': 'how much sits on a screen', '/taste/imagery/kind': 'the kind of pictures', '/taste/tone/assertiveness': 'how boldly it claims',
};

// Two directions differ on a main setting as the generator counts it (core/theme/resolve.js).
const differs = (p, a, b) => {
  if (p === '/taste/imagery/kind') return a?.[0] !== b?.[0];
  if (p === '/taste/tone/assertiveness') return Math.abs(a - b) >= 2;
  return JSON.stringify(a) !== JSON.stringify(b);
};

// What a first screen needs from the brief's content; an unmet need is a risk on the card.
function needsOf(hero, brief) {
  const shown = brief.proof.filter((p) => p.may_show !== 'no');
  const feed = ['yomli', 'other_feed'].includes(brief.integrations?.articles_feed);
  return {
    editorial_lead: feed ? null : 'It leads with the latest article, and no feed of articles is set up yet: the first screen would be empty until articles exist.',
    proof_led: shown.filter((p) => ['case_study', 'statistic', 'testimonial'].includes(p.type)).length >= 1 ? null : 'It leads with a customer\'s result, and the brief has no case study, figure or testimonial that may be shown.',
    data_led: shown.some((p) => p.type === 'statistic') ? null : 'It leads with one figure, and the brief has no figure that may be shown.',
    split_media: brief.content.assets?.photos === 'have_own' ? null : 'It leads with a picture, and there are no photos of your own yet: it needs some, or a drawing of the work.',
    statement: brief.content.key_messages.some((m) => m.split(/\s+/).length <= 14) ? null : 'It leads with one sentence, and no key message is short enough to stand alone yet.',
  }[hero] || null;
}

function sectionOrder(hero, brief, tokens) {
  return orderOf(tokens.recipes.list.find((r) => r.id === FAMILY[hero].recipe), brief);
}

// A recipe's order of sections, for the sections this brief's home page has.
function orderOf(recipe, brief) {
  const have = brief.content.home_sections.map((s) => s.type);
  const order = (recipe?.section_order || []).filter((t) => have.includes(t));
  for (const t of have) if (!order.includes(t)) order.splice(Math.max(order.indexOf('cta_band'), 0) || order.length, 0, t);
  return ['hero', ...order.filter((t) => t !== 'hero')];
}

// Another order of the same sections, for a direction that shares the first screen with the one
// before it: another recipe's for that first screen, where it differs; else the two sections a
// visitor meets first after the first screen change places (the proof before the offer, or the
// offer before the proof). The closing sections stay last.
const CLOSING = ['cta_band', 'contact_form', 'newsletter'];
function otherOrder(hero, brief, tokens, than) {
  for (const r of tokens.recipes.list.filter((x) => x.id !== FAMILY[hero].recipe && [].concat(x.settings['/taste/layout/hero']).includes(hero))) {
    const o = orderOf(r, brief);
    if (JSON.stringify(o) !== JSON.stringify(than)) return o;
  }
  const o = [...than];
  const at = o.map((t, i) => [t, i]).filter(([t]) => t !== 'hero' && !CLOSING.includes(t)).map(([, i]) => i);
  if (at.length >= 2) [o[at[0]], o[at[1]]] = [o[at[1]], o[at[0]]];
  return o;
}

// The settings that change how pages are put together and that a direction of an agreed brief
// may move where nobody fixed them. The menu is left as the brief has it: the smallest header
// has no menu, and a site's pages would be reached by none.
const LEVERS = {
  '/taste/layout/hero': ALTERNATIVES['/taste/layout/hero'],
  '/taste/layout/grid': ALTERNATIVES['/taste/layout/grid'],
  '/taste/layout/align': ['left', 'centre'],
  '/taste/density': ALTERNATIVES['/taste/density'],
};

// Words for how a direction is put together, to tell two of one family apart on the screen.
const SAY = {
  first_screen: { 'statement-drawing': 'one sentence set to the left, with a drawing beside it where the words name one', statement: 'one sentence alone, centred', split: 'the picture beside the words', stacked: 'the picture under the words', panel: 'its figures in a panel beside the words', band: 'its figures in a band under the words', front: 'a front page of articles', side: 'the lead article beside the words', row: 'its newest articles side by side under centred words', result: 'one result first', quote: 'a customer\'s words first', names: 'customers\' names first', 'quote-wide': 'a customer\'s words wide under centred words', 'names-wide': 'the names behind it in a row under centred words' },
  offers: { cards: 'what it offers in cards', ruled: 'what it offers in ruled columns', rows: 'what it offers in rows', feature: 'one offer large, then the rest' },
  case_studies: { cards: 'case studies in cards', results: 'case studies with the result first', ruled: 'case studies in ruled columns', table: 'case studies as a table', feature: 'one case study large' },
  insights: { cards: 'articles in cards', ruled: 'articles in ruled columns', list: 'articles as a list' },
  method: { steps: 'the method as steps', timeline: 'the method as a timeline', split: 'the method beside its heading' },
  header: { full: 'the full menu', masthead: 'its name large over the menu', minimal: 'a logo and one button' },
  proof_bar: { band: 'the proof in a band', ruled: 'the proof between rules' },
};
const PART = { first_screen: 'the first screen', header: 'the header', offers: 'the offers', case_studies: 'the case studies', method: 'the method', insights: 'the articles', proof_bar: 'the proof', inside_pages: 'the inside pages', section_order: 'the order of the home page' };
const SECTION = { proof_bar: 'the proof', problem: 'the problem', offers: 'what it offers', method: 'the method', results: 'the results', case_studies: 'the case studies', insights: 'the articles', about: 'who they are', team: 'the team', faq: 'the questions', pricing: 'the prices', lead_magnet: 'the guide' };
const SHORT = {
  first_screen: { 'statement-drawing': 'set left', statement: 'centred', split: 'side by side', stacked: 'stacked', panel: 'with a panel of figures', band: 'with a band of figures', front: 'as a front page', side: 'with a lead article', row: 'the newest side by side', result: 'result first', quote: 'in a customer\'s words', names: 'by name', 'quote-wide': 'a customer\'s words first', 'names-wide': 'names first' },
  offers: { cards: 'offers in cards', ruled: 'offers in ruled columns', rows: 'offers in rows', feature: 'one offer large' },
  case_studies: { cards: 'cases in cards', results: 'results first', ruled: 'cases ruled', table: 'cases in a table', feature: 'one case large' },
  insights: { cards: 'articles in cards', ruled: 'articles ruled', list: 'articles listed' },
  method: { steps: 'in steps', timeline: 'as a timeline', split: 'method beside' },
};

export function makeDirections(brief, { said, packages, deciderId, tokens }) {
  const notes = [];
  const node = (p) => leaf(brief.taste, p);
  const locked = (p) => Boolean(node(p)?.locked);
  const carried = brief.conflicts.filter((c) => c.resolution.state === 'carried_into_directions');
  const carriedFields = new Set(carried.map((c) => c.field));
  const free = MAIN.filter((p) => node(p) && !locked(p));
  // Agreed on too much for the dials rule: two directions are held to the token table's rule
  // for an agreed brief instead (when_agreed), as the core checks them.
  const rule = tokens.primary_dials.when_agreed;
  const agreed = locked('/taste/layout/hero') || free.length < tokens.primary_dials.min_different;
  const fixed = `${MAIN.length - free.length} of the seven main settings are fixed${locked('/taste/layout/hero') ? ', the first screen among them' : ''}`;
  const base = Object.fromEntries([...MAIN, ...carriedFields].map((p) => [p, structuredClone(node(p).value)]));

  // The people whose look is carried, and the side each takes.
  const opposing = new Set(packages.opposing);
  const sideOf = (c, prefer) => c.positions.find((x) => x.by.some((id) => prefer.has(id)));
  const nonDeciderSide = (c) => sideOf(c, opposing) || c.positions.find((x) => !x.by.includes(deciderId) && !same(c.field, x.value, base[c.field])) || null;

  const closest = { role: 'closest_to_brief', settings: { ...base } };
  const other = { role: 'other_side', settings: { ...base } };
  for (const c of carried) { const s = nonDeciderSide(c); if (s) other.settings[c.field] = structuredClone(s.value); }
  // Least sure: free main settings with no strong view behind them.
  const unsure = free.filter((p) => !carriedFields.has(p) && !['strong', 'must'].includes(strongestOn(p, said)));
  const stretch = { role: 'stretch', settings: { ...base } };

  // The stretch starts from the recipe the buyer and the brief's content can feed best.
  const recipes = tokens.recipes.list;
  const fit = recipes.map((r) => {
    const hero = [].concat(r.settings['/taste/layout/hero'])[0];
    return { r, hero, ok: !needsOf(hero, brief) };
  });
  // A person who holds a side strongly that neither of the first two directions shows is not
  // left out: the stretch takes their look, on every carried disagreement where they hold a side.
  const shown = (c, x) => [closest, other].some((d) => same(c.field, x.value, d.settings[c.field]));
  const unheard = carried.flatMap((c) => c.positions.filter((x) => ['strong', 'must'].includes(x.strength) && !shown(c, x)).flatMap((x) => x.by));
  const voice = unheard[0];
  const kept = new Set();
  const theirHero = voice && carried.find((c) => c.field === '/taste/layout/hero')?.positions.find((x) => x.by.includes(voice))?.value;
  const pick = (theirHero && fit.find((x) => x.hero === theirHero && x.ok)) || fit.find((x) => x.ok && x.hero !== base['/taste/layout/hero']) || fit.find((x) => x.hero !== base['/taste/layout/hero']);
  for (const [p, v] of Object.entries(pick.r.settings)) if (MAIN.includes(p) && !locked(p)) stretch.settings[p] = structuredClone(Array.isArray(v) && p !== '/taste/imagery/kind' ? v[0] : v);
  if (voice && !agreed) {
    for (const c of carried) {
      const x = c.positions.find((y) => y.by.includes(voice));
      if (x) { stretch.settings[c.field] = structuredClone(x.value); kept.add(c.field); }
    }
    notes.push(`The stretch direction takes the look of the person whose strong view neither of the other two shows (the ${said.find((x) => x.id === voice)?.brief.stakeholders[0].role || 'colleague'}).`);
  }

  // Far enough apart: the dials rule; or, for an agreed brief, put together differently enough.
  const orderOfD = (d) => d.order ?? sectionOrder(d.settings['/taste/layout/hero'], brief, tokens);
  const asDirection = (d) => ({ id: d.role, settings: d.settings, section_order: orderOfD(d) });
  const apartOn = (d, e) => structureApart(brief, tokens, asDirection(e), asDirection(d)).on;
  const distance = (d, e) => structureApart(brief, tokens, asDirection(e), asDirection(d)).distance;
  const apart = (d, e) => farEnough(d.settings, e.settings, tokens) || (agreed && Boolean(rule) && distance(d, e) >= rule.min_different);

  const all = [closest];
  if (!agreed) all.push(other, stretch);
  else if (rule) {
    // The second direction of an agreed brief: other_side's settings, then, of what nobody fixed,
    // the values that put its pages together most differently from the first, moving as little
    // as that allows. A first screen it moves to is one the content can fill.
    const levers = Object.keys(LEVERS).filter((p) => node(p) && !locked(p)).map((p) => {
      const now = other.settings[p] ?? node(p).value;
      const pool = carriedFields.has(p) ? carried.find((c) => c.field === p).positions.map((x) => x.value) : LEVERS[p];
      const ok = pool.filter((v) => JSON.stringify(v) !== JSON.stringify(now) && (p !== '/taste/layout/hero' || !needsOf(v, brief)));
      return [p, [now, ...ok]];
    });
    let best = null;
    const walk = (i, settings, moved) => {
      if (i < levers.length) {
        levers[i][1].forEach((v, k) => walk(i + 1, k ? { ...settings, [levers[i][0]]: structuredClone(v) } : settings, moved + (k ? 1 : 0)));
        return;
      }
      const hero = settings['/taste/layout/hero'];
      const d = { role: 'other_side', settings, ...(hero === closest.settings['/taste/layout/hero'] ? { order: otherOrder(hero, brief, tokens, sectionOrder(hero, brief, tokens)) } : {}) };
      const n = distance(d, closest);
      if (!best || n > best.n || (n === best.n && moved < best.moved)) best = { n, moved, d };
    };
    walk(0, { ...other.settings }, 0);
    if (best && best.n >= rule.min_different) {
      all.push(best.d);
      notes.push(`Everyone agrees on almost everything (${fixed}), so no two directions can differ on four of them. The second keeps every setting they agreed on${carried.length ? ', takes the other side of each look they disagreed on,' : ''} and is put together differently: ${apartOn(best.d, closest).map((k) => PART[k]).join(', ')}.`);
    } else {
      notes.push(`Everyone agrees on almost everything (${fixed}), and what nobody fixed changes too little of how the pages are put together (${best?.n ?? 0} of the ${rule.min_different} needed, a wholly different first screen counting twice). One is made, and the generator builds it; it can be approved as the one version.`);
      // Said to the client on the review screen, in their words: why there is one to look at.
      const agreedOn = MAIN.filter(locked).map((p) => LABEL[p]);
      closest.onlyOne = `Everyone who gave their view agreed on ${agreedOn.length > 1 ? `${agreedOn.slice(0, -1).join(', ')} and ${agreedOn.at(-1)}` : agreedOn[0]}${agreedOn.length < MAIN.length ? ', and what was left open would change too little of how the pages are put together' : ''}. A second version would only repeat this one, so there is one: approve it, or mark what to change.`;
    }
  }

  // Make each later direction far enough from every earlier one, moving only what it may move:
  // never a locked setting, and on a carried disagreement only to a side somebody asked for,
  // except in the stretch.
  const asked = (p) => carried.find((c) => c.field === p)?.positions.map((x) => x.value);
  const movable = (d, p) => !locked(p) && (d.role === 'stretch' ? !kept.has(p) : !carriedFields.has(p));
  // The first screen first, which must differ; then what nobody holds strongly; then the rest.
  const tryOrder = [...new Set(['/taste/layout/hero', ...unsure, ...MAIN])];
  const options = (d, p) => (d.role !== 'stretch' && asked(p) ? asked(p) : ALTERNATIVES[p]);
  for (let i = 1; i < all.length; i++) {
    const d = all[i];
    for (let guard = 0; guard < 20; guard++) {
      const near = all.slice(0, i).find((e) => !apart(d, e));
      if (!near) break;
      const p = tryOrder.find((q) => movable(d, q) && (q === '/taste/layout/hero' ? all.slice(0, i).some((e) => !differs(q, d.settings[q], e.settings[q])) : !differs(q, d.settings[q], near.settings[q])));
      if (!p) break;
      const next = options(d, p).find((v) => all.slice(0, i).every((e) => differs(p, v, e.settings[p])));
      if (next === undefined) { d.stuck = true; break; }
      d.settings[p] = structuredClone(next);
    }
  }
  const made = all.filter((d, i) => i === 0 || all.slice(0, i).every((e) => apart(d, e)));
  for (const d of all) if (!made.includes(d)) notes.push(`No ${d.role.replace(/_/g, ' ')} direction was made: it could not differ from the others on four main settings without changing a locked one.`);
  // Two of one family (an agreed brief's first screen) are told apart by how they are put together.
  const shape = new Map(made.map((d) => [d, arrangementsOf(brief, tokens, asDirection(d))]));
  const told = new Map();
  for (const d of made) {
    const kin = made.filter((e) => e !== d && FAMILY[e.settings['/taste/layout/hero']] === FAMILY[d.settings['/taste/layout/hero']]);
    if (!kin.length) continue;
    const mine = shape.get(d);
    const on = orderOfD(d);
    const shown = (k) => k === 'first_screen' || on.includes({ offers: 'offers', case_studies: 'case_studies', insights: 'insights', method: 'method', proof_bar: 'proof_bar' }[k]);
    const own = Object.keys(SAY).filter((k) => shown(k) && kin.every((e) => JSON.stringify(shape.get(e)[k]) !== JSON.stringify(mine[k])));
    const key = own.find((k) => SHORT[k]?.[[].concat(mine[k])[0]]);
    const first = on.find((t) => t !== 'hero');
    const theirs = orderOfD(kin[0]).find((t) => t !== 'hero');
    const orderSaid = first !== theirs && SECTION[first] && SECTION[theirs] ? `${SECTION[first]} before ${SECTION[theirs]}` : null;
    told.set(d, {
      name: key ? `${FAMILY[d.settings['/taste/layout/hero']].name}, ${SHORT[key][[].concat(mine[key])[0]]}` : null,
      how: [...own.slice(0, 3).map((k) => SAY[k][[].concat(mine[k])[0]]).filter(Boolean), orderSaid].filter(Boolean),
    });
  }

  // Dress each one: name, idea, sections, what it carries, takes and sets aside, its risks.
  const out = made.map((d, i) => {
    const hero = d.settings['/taste/layout/hero'];
    const fam = FAMILY[hero];
    const carries = carried.map((c) => ({ conflict: c.id, side: c.positions.filter((x) => same(c.field, x.value, d.settings[c.field])).flatMap((x) => x.by) })).filter((c) => c.side.length);
    const takesFrom = [];
    for (const s of said) {
      const hits = MAIN.filter((p) => { const v = leaf(s.brief.taste, p); return v && v.strength !== 'no_view' && same(p, v.value, d.settings[p]); });
      if (hits.length) takesFrom.push({ by: s.id, what: `${hits.slice(0, 3).map((p) => LABEL[p]).join(', ')}` });
    }
    // What it leaves out: each other side once, with everyone who holds it, however strongly.
    const setsAside = carried.flatMap((c) => {
      const sides = [];
      for (const x of c.positions.filter((y) => !same(c.field, y.value, d.settings[c.field]))) {
        const s = sides.find((y) => same(c.field, y.value, x.value));
        if (s) s.by.push(...x.by); else sides.push({ value: x.value, by: [...x.by] });
      }
      return sides.map((x) => `${c.question || c.field}: ${JSON.stringify(x.value)} (${x.by.join(', ')})`);
    });
    const risk = needsOf(hero, brief);
    const t = told.get(d);
    return {
      id: `d${i + 1}`,
      name: t?.name || (t ? `${fam.name} ${i + 1}` : fam.name),
      role: d.role,
      organising_idea: t?.how.length ? `${fam.idea.replace(/\.$/, '')}: ${t.how.join('; ')}.` : t ? `${fam.idea.replace(/\.$/, '')} (direction ${i + 1}).` : fam.idea,
      first_five_seconds: fam.first,
      settings: Object.fromEntries(Object.entries(d.settings).map(([p, v]) => [p, structuredClone(v)])),
      section_order: orderOfD(d),
      ...(carries.length ? { carries } : {}),
      ...(takesFrom.length ? { takes_from: takesFrom } : {}),
      ...(setsAside.length ? { sets_aside: setsAside } : {}),
      ...(risk ? { risks: [risk] } : {}),
      ...(d.onlyOne && made.length === 1 ? { only_one: { why: d.onlyOne } } : {}),
    };
  });
  return { directions: out, notes };
}

function farEnough(a, b, tokens) {
  const dials = tokens.primary_dials;
  const diff = dials.dials.filter((p) => differs(p, a[p], b[p]));
  return diff.length >= dials.min_different && dials.must_differ.every((p) => diff.includes(p));
}

function strongestOn(p, said) {
  const s = said.map((x) => leaf(x.brief.taste, p)?.strength).filter(Boolean);
  return s.includes('must') ? 'must' : s.includes('strong') ? 'strong' : s.includes('mild') ? 'mild' : 'no_view';
}
