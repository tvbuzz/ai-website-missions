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
// direction that cannot be made far enough from the others is not made. When too little is
// free, fewer directions are made and the reason is given.
import { MAIN, leaf } from './brief.js';
import { same } from './merge.js';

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
  const recipe = tokens.recipes.list.find((r) => r.id === FAMILY[hero].recipe);
  const have = brief.content.home_sections.map((s) => s.type);
  const order = (recipe?.section_order || []).filter((t) => have.includes(t));
  for (const t of have) if (!order.includes(t)) order.splice(Math.max(order.indexOf('cta_band'), 0) || order.length, 0, t);
  return ['hero', ...order.filter((t) => t !== 'hero')];
}

export function makeDirections(brief, { said, packages, deciderId, tokens }) {
  const notes = [];
  const node = (p) => leaf(brief.taste, p);
  const locked = (p) => Boolean(node(p)?.locked);
  const carried = brief.conflicts.filter((c) => c.resolution.state === 'carried_into_directions');
  const carriedFields = new Set(carried.map((c) => c.field));
  const free = MAIN.filter((p) => node(p) && !locked(p));
  if (locked('/taste/layout/hero') || free.length < tokens.primary_dials.min_different) {
    notes.push(`Everyone agrees on almost everything (${MAIN.length - free.length} of the seven main settings are fixed${locked('/taste/layout/hero') ? ', the first screen among them' : ''}), so no second direction can look like a different site. One is made, and the generator builds it.`);
  }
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
  if (voice) {
    for (const c of carried) {
      const x = c.positions.find((y) => y.by.includes(voice));
      if (x) { stretch.settings[c.field] = structuredClone(x.value); kept.add(c.field); }
    }
    notes.push(`The stretch direction takes the look of the person whose strong view neither of the other two shows (the ${said.find((x) => x.id === voice)?.brief.stakeholders[0].role || 'colleague'}).`);
  }

  const all = [closest];
  if (!locked('/taste/layout/hero') && free.length >= tokens.primary_dials.min_different) all.push(other, stretch);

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
      const near = all.slice(0, i).find((e) => !farEnough(d.settings, e.settings, tokens));
      if (!near) break;
      const p = tryOrder.find((q) => movable(d, q) && (q === '/taste/layout/hero' ? all.slice(0, i).some((e) => !differs(q, d.settings[q], e.settings[q])) : !differs(q, d.settings[q], near.settings[q])));
      if (!p) break;
      const next = options(d, p).find((v) => all.slice(0, i).every((e) => differs(p, v, e.settings[p])));
      if (next === undefined) { d.stuck = true; break; }
      d.settings[p] = structuredClone(next);
    }
  }
  const made = all.filter((d, i) => i === 0 || all.slice(0, i).every((e) => farEnough(d.settings, e.settings, tokens)));
  for (const d of all) if (!made.includes(d)) notes.push(`No ${d.role.replace(/_/g, ' ')} direction was made: it could not differ from the others on four main settings without changing a locked one.`);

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
    return {
      id: `d${i + 1}`,
      name: fam.name,
      role: d.role,
      organising_idea: fam.idea,
      first_five_seconds: fam.first,
      settings: Object.fromEntries(Object.entries(d.settings).map(([p, v]) => [p, structuredClone(v)])),
      section_order: sectionOrder(hero, brief, tokens),
      ...(carries.length ? { carries } : {}),
      ...(takesFrom.length ? { takes_from: takesFrom } : {}),
      ...(setsAside.length ? { sets_aside: setsAside } : {}),
      ...(risk ? { risks: [risk] } : {}),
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
