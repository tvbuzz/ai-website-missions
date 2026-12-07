// One person's answers become one person's brief, by the pasted prompt's own rules
// (reports/intake/intake.md, section 3, "Work these out from my answers"). The brief is in the
// generator's format (core/schema/brief.schema.json), kind "individual", and is checked
// against it before it is handed in.
import { DONT_MIND, CHOICES } from './questions.js';
import { slug, quotes } from './text.js';
import { validate } from '../../core/foundation/load.js';

// The example's values, for every setting the person was not asked or did not mind: each is
// written with strength "no_view", so it is a default and never a wish (the prompt's rule).
export const DEFAULTS = {
  '/taste/tone/formality': 2, '/taste/tone/technicality': 3, '/taste/tone/assertiveness': 4, '/taste/tone/warmth': 4, '/taste/tone/person': 'we_you',
  '/taste/density': 'airy',
  '/taste/colour/scheme': 'light', '/taste/colour/saturation': 'muted', '/taste/colour/contrast': 'standard',
  '/taste/type/heading_class': 'sans_grotesque', '/taste/type/body_class': 'sans_humanist', '/taste/type/scale_ratio': 1.25, '/taste/type/heading_weight': 700, '/taste/type/heading_case': 'sentence',
  '/taste/layout/hero': 'statement', '/taste/layout/grid': 'cards', '/taste/layout/width': 'standard', '/taste/layout/align': 'left', '/taste/layout/nav': 'full',
  '/taste/shape/radius': 'small', '/taste/shape/border': 'hairline', '/taste/shape/shadow': 'none',
  '/taste/imagery/kind': ['data_visualisation', 'diagram'], '/taste/imagery/amount': 'sparse', '/taste/imagery/treatment': 'full_colour', '/taste/imagery/avoid': [],
  '/taste/motion': 'none',
};

// The settings nobody asks about, which a person's own words may still settle at the playback
// ("Headings plain and heavy, because you liked a site for its big plain headings"). The values
// each may take are the format's.
export const READABLE = {
  '/taste/tone/technicality': [1, 2, 3, 4, 5],
  '/taste/colour/contrast': ['standard', 'high'],
  '/taste/type/heading_class': ['serif_classic', 'serif_modern', 'slab', 'sans_humanist', 'sans_grotesque', 'sans_geometric', 'mono'],
  '/taste/type/body_class': ['serif_classic', 'serif_modern', 'slab', 'sans_humanist', 'sans_grotesque', 'sans_geometric', 'mono'],
  '/taste/type/scale_ratio': [1.125, 1.2, 1.25, 1.333, 1.5],
  '/taste/type/heading_weight': [300, 400, 500, 600, 700, 800, 900],
  '/taste/type/heading_case': ['sentence', 'title', 'upper'],
  '/taste/layout/grid': ['single_column', 'cards', 'ruled_columns', 'asymmetric'],
  '/taste/layout/width': ['narrow', 'standard', 'wide'],
  '/taste/layout/align': ['left', 'centre'],
  '/taste/layout/nav': ['minimal', 'full'],
  '/taste/shape/radius': ['none', 'small', 'medium', 'pill'],
  '/taste/shape/border': ['none', 'hairline', 'heavy'],
  '/taste/shape/shadow': ['none', 'soft'],
  '/taste/imagery/amount': ['none', 'sparse', 'moderate', 'rich'],
  '/taste/imagery/treatment': ['full_colour', 'duotone', 'mono'],
};
export const MAX_READINGS = 6;
// The seven settings that make two sites look different (core/schema/taste-tokens.json).
export const MAIN = ['/taste/layout/hero', '/taste/layout/grid', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/density', '/taste/imagery/kind', '/taste/tone/assertiveness'];
export const THIN_BELOW = 4;

const VOICE = { plain: { formality: 2, warmth: 4, person: 'we_you' }, businesslike: { formality: 3, warmth: 3, person: 'we_you' }, formal: { formality: 4, warmth: 2, person: 'third_person' } };
const CLAIM = { modest: 2, confident: 4, bold: 5 };
const KNOWS = { new: 1, familiar: 3, specialist: 5 };
const TECHNICAL = { new: 2, familiar: 3, specialist: 4 };
const POINTER = { scheme: '/taste/colour/scheme', density: '/taste/density', saturation: '/taste/colour/saturation', motion: '/taste/motion', hero: '/taste/layout/hero', imagery: '/taste/imagery/kind' };

// The lens from the job, where the assistant gave none: the prompt's own table.
export function lensFromRole(role) {
  const r = ` ${String(role || '').toLowerCase()} `;
  if (/\b(legal|compliance|counsel|lawyer|solicitor)\b/.test(r)) return 'legal';
  if (/\b(it|tech|technical|technology|web|website|developer|engineer|cto)\b/.test(r)) return 'technical';
  if (/\b(marketing|brand|communications|comms|content|pr)\b/.test(r)) return 'brand';
  if (/\b(sales|client services|account|business development|customer)\b/.test(r)) return 'sales';
  if (/\b(office|practice manager|operations|ops|administrator|admin|coo)\b/.test(r)) return 'operations';
  if (/\b(owner|founder|director|ceo|managing|partner|general manager|commercial|president|principal)\b/.test(r)) return 'commercial';
  return 'subject_expert';
}

const set = (taste, pointer, node) => {
  const parts = pointer.split('/').slice(2);
  let o = taste;
  for (const p of parts.slice(0, -1)) o = (o[p] ??= {});
  o[parts.at(-1)] = node;
};

// Everything the person said, in one text, for quotes to be checked against.
export const allSaid = (iv) => [iv.pasted?.text, ...Object.values(iv.answers).flatMap((a) => a.said || [])].filter(Boolean).join('\n');

// The answers, read: what the brief is made from. Returns the brief, notes for the person,
// and what is missing before a brief can be made at all.
export function individualBrief(iv, ctx) {
  const A = (n) => (iv.answers[n] && !iv.answers[n].skipped ? iv.answers[n].value : null);
  const notes = [], missing = [];
  const pid = ctx.personId;
  const today = ctx.today;

  const q1 = A(1);
  if (!q1?.name || !q1?.one_liner) missing.push('question 1: the company\'s name and what it does');
  const q3 = A(3);
  const buyers = (q3?.buyers || []).filter((b) => b.wants);
  if (!buyers.length) missing.push('question 3: one buyer, and what they want');
  const q5 = A(5);
  if (!q5?.offers?.length) missing.push('question 5: one thing the company sells');

  const q2 = A(2) || {};
  const role = q2.role || ctx.role || 'Not given';
  const lens = q2.lens || lensFromRole(role);

  // ---- the settings ----------------------------------------------------------------------
  const q11 = A(11) || {}, q12 = A(12) || {}, q7 = A(7) || {}, q13 = A(13) || { must_haves: [], must_nots: [], pictures_never: [], words_never: [], walk_away: [] };
  const walk = new Set((q13.walk_away || []).slice(0, 3));
  if ((q13.walk_away || []).length > 3) notes.push(`You named ${q13.walk_away.length} things you would walk away over; the first three are kept as such: ${q13.walk_away.slice(0, 3).join(', ')}.`);
  const fight = new Set(q11.fight_for || []);
  const strengthOf = (key) => (walk.has(key) ? 'must' : fight.has(key) ? 'strong' : 'mild');

  const taste = {};
  const given = new Set();
  for (const [p, v] of Object.entries(DEFAULTS)) set(taste, p, { value: structuredClone(v), strength: 'no_view' });
  const technical = TECHNICAL[buyers[0]?.knows];
  if (technical) set(taste, '/taste/tone/technicality', { value: technical, strength: 'no_view' });
  // From a pasted brief, each setting keeps the person's words it was read from.
  const quotesOf = (n, ...keys) => [...new Set(Object.entries(iv.answers[n]?.evidence || {}).filter(([k]) => keys.some((key) => k === key || k.startsWith(`${key}.`))).map(([, q]) => q))];
  const stated = (p, value, strength, evidence = []) => { set(taste, p, { value, strength, state: 'stated', ...(evidence.length ? { evidence } : {}) }); given.add(p); };

  for (const k of Object.keys(CHOICES)) if (q11[k] && q11[k] !== DONT_MIND) stated(POINTER[k], q11[k], strengthOf(k), quotesOf(11, k));
  if (Array.isArray(q11.imagery)) {
    stated('/taste/imagery/kind', q11.imagery, strengthOf('imagery'), quotesOf(11, 'imagery'));
    // "Almost none, let the words carry it" also says how many pictures.
    if (q11.imagery[0] === 'typographic' || q11.imagery[0] === 'none') stated('/taste/imagery/amount', q11.imagery[0] === 'none' ? 'none' : 'sparse', strengthOf('imagery'), quotesOf(11, 'imagery'));
  }
  if (q12.voice && q12.voice !== DONT_MIND) {
    const v = VOICE[q12.voice], s = walk.has('voice') ? 'must' : 'mild', e = quotesOf(12, 'voice');
    stated('/taste/tone/formality', v.formality, s, e); stated('/taste/tone/warmth', v.warmth, s, e); stated('/taste/tone/person', v.person, s, e);
  }
  if (q12.claim && q12.claim !== DONT_MIND) stated('/taste/tone/assertiveness', CLAIM[q12.claim], walk.has('claim') ? 'must' : 'mild', quotesOf(12, 'claim'));
  if (q7.brand_colours) stated('/taste/colour/brand_colours', q7.brand_colours, walk.has('brand_colours') ? 'must' : 'mild', quotesOf(7, 'brand_colours'));
  if (q13.pictures_never?.length) stated('/taste/imagery/avoid', q13.pictures_never, walk.has('pictures_never') ? 'must' : 'mild', quotesOf(13, 'pictures_never'));

  // Readings of settings nobody asks about, which the person agreed to at the playback.
  for (const r of iv.readings || []) {
    if (given.has(r.setting)) continue;
    set(taste, r.setting, { value: r.value, strength: 'mild', state: 'inferred', evidence: [r.because] });
    given.add(r.setting);
  }

  // A walk-away named on a choice the person did not mind is no setting: it is not counted.
  for (const k of walk) if (POINTER[k] && !given.has(POINTER[k])) notes.push(`"${k}" was named as something to walk away over, but no choice was given for it, so it is not counted.`);

  // ---- rules -----------------------------------------------------------------------------
  const rules = (list, prefix) => list.map((r, i) => {
    const id = `${prefix}${i + 1}`;
    const check = r.section ? { type: prefix === 'm' ? 'section_present' : 'section_absent', target: r.section } : undefined;
    return { id, text: r.text, by: [pid], kind: r.kind, ...(walk.has(id) ? { non_negotiable: true } : {}), ...(r.scope ? { scope: r.scope } : {}), ...(check ? { check } : {}) };
  });
  const mustHaves = rules(q13.must_haves || [], 'm');
  const mustNots = rules(q13.must_nots || [], 'n');
  if (q13.dropped) notes.push(`Only the first five must-haves and the first five must-nots are kept (${q13.dropped} more left out).`);

  // ---- references --------------------------------------------------------------------------
  const refs = (n, liked) => {
    const a = A(n);
    const out = [];
    for (const s of a?.sites || []) {
      if (!s.because.length) { notes.push(`${s.name || s.url || s.description || 'A site'} was left out of the ${liked ? 'liked' : 'turned-down'} sites: no reason was given for it.`); continue; }
      out.push({ ...(s.url ? { url: s.url } : {}), ...(s.name ? { name: s.name } : {}), ...(s.description ? { description: s.description } : {}), by: pid, because: s.because, ...(liked && s.not_this ? { not_this: s.not_this } : {}) });
    }
    if (a?.dropped) notes.push(`Only the first ${liked ? 'three liked sites' : 'two sites to avoid'} are kept (${a.dropped} more left out).`);
    return out;
  };
  const q10 = A(10);

  // ---- the business --------------------------------------------------------------------------
  const q4 = A(4);
  let primary;
  if (q4?.primary) primary = { type: q4.primary.type, label: q4.primary.label || 'Get in touch' };
  else { primary = { type: 'contact_form', label: 'Get in touch', note: 'Not chosen: I named no action.' }; notes.push('No main action was named, so the main button is a contact form by default: not your choice.'); }
  const secondary = (q4?.secondary || []).filter((s) => s.type !== primary.type).map((s) => ({ type: s.type, label: s.label || s.type.replace(/_/g, ' ') }));
  const q6 = A(6);
  // A case study's first day and its writer, as they gave them: what its page states for search
  // engines and AI assistants. A writer's address that is not one stays out.
  const caseStudyFacts = (p) => (p.type !== 'case_study' ? {} : {
    ...(p.published ? { published: p.published } : {}),
    ...(p.author ? { author: { name: p.author.name, ...(p.author.job_title ? { job_title: p.author.job_title } : {}), ...(p.author.profiles?.length ? { profiles: p.author.profiles } : {}) } } : {}),
  });
  const proof = (q6?.proof || []).map((p, i) => ({ id: `p${i + 1}`, type: p.type, text: p.text, may_show: p.may_show || 'confirm_first', ...(p.source_url ? { source_url: p.source_url } : {}), ...(p.note || !p.may_show ? { note: [p.note, p.may_show ? '' : 'Not answered: whether it may be shown, so it waits for a check.'].filter(Boolean).join(' ') } : {}), ...caseStudyFacts(p) }));
  if (q6?.dropped) notes.push(`Only the first five pieces of proof are kept (${q6.dropped} more left out).`);
  if (q5?.dropped) notes.push(`Only the first five offers are kept (${q5.dropped} more left out).`);
  if (q3?.dropped) notes.push(`Only the first three buyers are kept (${q3.dropped} more left out).`);

  // ---- the home page's sections, from what the answers call for -------------------------------
  const shownProof = proof.filter((p) => p.may_show !== 'no');
  const sections = new Map([['hero', true]]);
  if (shownProof.length >= 2) sections.set('proof_bar', false);
  sections.set('offers', true);
  if (proof.some((p) => p.type === 'case_study' && p.may_show !== 'no')) sections.set('case_studies', false);
  if (q7.articles_feed === 'yomli' || q7.articles_feed === 'other_feed') sections.set('insights', false);
  if (primary.type === 'download' || secondary.some((s) => s.type === 'download')) sections.set('lead_magnet', false);
  if (primary.type === 'subscribe' || secondary.some((s) => s.type === 'subscribe')) sections.set('newsletter', false);
  for (const r of mustHaves) if (r.check?.type === 'section_present') sections.set(r.check.target, true);
  sections.set('cta_band', true);
  if (primary.type === 'contact_form') sections.set('contact_form', false);
  for (const r of mustNots) if (r.check?.type === 'section_absent' && !['hero', 'offers', 'cta_band'].includes(r.check.target)) sections.delete(r.check.target);
  const order = ['hero', 'proof_bar', 'problem', 'offers', 'method', 'results', 'case_studies', 'insights', 'about', 'team', 'faq', 'pricing', 'lead_magnet', 'newsletter', 'cta_band', 'contact_form'];
  const homeSections = order.filter((t) => sections.has(t)).map((t) => ({ type: t, ...(sections.get(t) ? { required: true } : {}) }));

  // What a buyer asks first: what it costs, how it starts, how to reach the business. Only what
  // they said: a price whose showing they did not settle stays out, and says so.
  const buying = {};
  const pr = q5?.pricing;
  if (pr?.published === true && pr.line) buying.pricing = { published: true, line: pr.line, ...(pr.free_first ? { free_first: pr.free_first } : {}) };
  else if (pr?.published === false) buying.pricing = { published: false, ...(pr.line ? { line: pr.line } : {}), ...(pr.free_first ? { free_first: pr.free_first } : {}) };
  else if (pr) notes.push(pr.published ? 'The prices were not given in a line, so the site will say pricing is on request until they are.' : 'Whether the prices may be shown was not said, so the site will say pricing is on request until it is.');
  if (q4?.first_steps?.length) buying.first_steps = q4.first_steps.map((x) => ({ step: x.step, ...(x.takes ? { takes: x.takes } : {}) }));
  if (q4?.contact && Object.keys(q4.contact).length) buying.contact = { ...q4.contact };

  // The one person the site should name, and the company's own pages elsewhere: only as the
  // person answering gave them (question 7). A person with no job is left out, and said.
  const named = q7.person?.name && q7.person.job_title
    ? { name: q7.person.name, job_title: q7.person.job_title, ...(q7.person.profiles?.length ? { profiles: q7.person.profiles } : {}), ...(q7.person.signs_articles === true ? { signs_articles: true } : {}) }
    : null;
  if (q7.person?.name && !named) notes.push(`${q7.person.name} is not in the brief as the person the site names: no job was given for them. Say their job to add them.`);
  const company = { name: q1?.name || '', one_liner: q1?.one_liner || '', ...(q1?.current_site ? { current_site: q1.current_site } : {}), ...(q7.company_profiles?.length ? { profiles: q7.company_profiles } : {}), ...(named ? { person: named } : {}) };
  const keyMessages = (iv.key_messages?.length ? iv.key_messages : iv.key_messages_from_paste?.length ? iv.key_messages_from_paste : [company.one_liner]).filter(Boolean).slice(0, 3);

  const brief = {
    schema_version: '1.0',
    brief_id: `${slug(company.name || ctx.intakeLabel || 'company', 30)}-${slug(role, 30)}-${today}-${pid}`,
    kind: 'individual',
    status: 'submitted',
    provenance: { method: iv.pasted ? 'pasted_from_assistant' : 'in_app_interview', created_at: today, ...(ctx.testData || iv.pasted ? { ...(ctx.testData ? { test_data: true } : {}), note: [ctx.testData ? 'An invented company and invented people, made to try the chat intake. No client supplied any of this.' : '', iv.pasted ? pastedNote(iv) : ''].filter(Boolean).join(' ') } : {}) },
    company,
    stakeholders: [{ id: pid, role, lens, is_decider: Boolean(ctx.isDecider), ...(ctx.testData ? { simulated: true } : {}), ...(ctx.account ? { account: ctx.account } : {}) }],
    audience: buyers.map((b, i) => ({ id: `a${i + 1}`, label: b.label, primary: i === 0, wants: b.wants, ...(b.worries ? { worries: b.worries } : {}), ...(KNOWS[b.knows] ? { knows_the_field: KNOWS[b.knows] } : {}) })),
    goals: { primary_action: primary, ...(secondary.length ? { secondary_actions: secondary } : {}) },
    offers: (q5?.offers || []).map((o, i) => ({ id: `o${i + 1}`, name: o.name, one_liner: o.one_liner, priority: i + 1 })),
    ...(Object.keys(buying).length ? { buying } : {}),
    proof,
    references: { liked: refs(8, true), disliked: refs(9, false), ...(q10 && (q10.keep.length || q10.lose.length) ? { current_site: { keep: q10.keep, lose: q10.lose } } : {}) },
    taste,
    must_haves: mustHaves,
    must_nots: mustNots,
    content: {
      home_sections: homeSections,
      key_messages: keyMessages.length ? keyMessages : ['Not given.'],
      ...(q13.words_never?.length ? { vocabulary: { avoid: q13.words_never } } : {}),
      assets: { logo: q7.logo || 'unknown', photos: q7.photos || 'unknown', brand_guidelines: q7.brand_guidelines || 'unknown' },
    },
    integrations: { articles_feed: q7.articles_feed || 'not_decided', lead_delivery: q4?.lead_delivery || 'not_decided' },
  };
  return { brief, notes, missing, ownSettings: given.size, mainWithView: MAIN.filter((p) => given.has(p)).length };
}

// The checks a brief must pass before it is handed in: the format, and three non-negotiables.
export function briefProblems(brief) {
  const problems = validate('brief.schema.json', brief, 'brief');
  const leaves = [];
  const walk = (o) => { for (const v of Object.values(o)) { if (v && typeof v === 'object' && 'value' in v) leaves.push(v); else if (v && typeof v === 'object') walk(v); } };
  walk(brief.taste);
  const musts = leaves.filter((n) => n.strength === 'must').length + [...brief.must_haves, ...brief.must_nots].filter((r) => r.non_negotiable).length;
  if (musts > 3) problems.push(`brief: ${musts} non-negotiables; a person has three at most`);
  return problems;
}

// "Here is what I heard": the playback, in at most twelve plain lines, then what the person
// would likely turn down, and what is left out and why. The assistant reads it back and asks
// once what is wrong.
export function playback(iv, ctx) {
  const { brief, notes, missing, mainWithView } = individualBrief(iv, ctx);
  const heard = [];
  const t = brief.taste;
  if (brief.company.name) heard.push(`${brief.company.name}: ${brief.company.one_liner}`);
  heard.push(`You: ${brief.stakeholders[0].role}${ctx.isDecider ? ', who approves the design' : ''}.`);
  if (brief.audience[0]) heard.push(`The site must win over ${brief.audience[0].label}, who want ${lower(brief.audience[0].wants)}${brief.audience[0].worries ? ` and worry about ${lower(brief.audience[0].worries)}` : ''}.`);
  heard.push(`The one thing a visitor should do: ${brief.goals.primary_action.label}${brief.goals.primary_action.note ? ' (a default: you named none)' : ''}${brief.goals.secondary_actions?.length ? `; also ${brief.goals.secondary_actions.map((s) => s.label).join(', ')}` : ''}.`);
  if (brief.offers.length) heard.push(`What you sell: ${brief.offers.map((o) => o.name).join('; ')}.`);
  const b = brief.buying || {};
  const buyer = [
    b.pricing ? `what it costs: ${b.pricing.published ? lower(b.pricing.line) : `on request${b.pricing.line ? ` (${lower(b.pricing.line)})` : ''}`}${b.pricing.free_first ? `; free first: ${lower(b.pricing.free_first)}` : ''}` : '',
    b.first_steps ? `first steps: ${b.first_steps.map((x) => `${lower(x.step)}${x.takes ? ` (${x.takes})` : ''}`).join(', then ')}` : '',
    b.contact ? `buyers reach you at ${[b.contact.email, b.contact.phone].filter(Boolean).join(' or ') || 'the form'}${b.contact.reply_time ? `, and you reply ${b.contact.reply_time}` : ''}` : '',
  ].filter(Boolean);
  if (buyer.length) heard.push(`For a buyer: ${buyer.join('; ')}.`);
  const named = brief.company.person;
  if (named) heard.push(`The site names ${named.name}, ${named.job_title}${named.signs_articles ? ', who signs your articles' : ''}.`);
  if (brief.proof.length) heard.push(`Proof: ${brief.proof.map((p) => `${p.text} (${{ yes: 'may be shown', confirm_first: 'check first', no: 'not shown' }[p.may_show]})`).join('; ')}.`);
  const liked = brief.references.liked.map((r) => `${r.name || r.url || r.description} for ${r.because.map((b) => lower(b.note)).join(' and ')}`);
  if (liked.length) heard.push(`You like ${liked.join('; ')}.`);
  const looks = [];
  const say = (p, label) => { const n = leaf(t, p); if (n?.state === 'stated') looks.push(`${label(n.value)}${n.strength === 'must' ? ' (you would walk away over it)' : n.strength === 'strong' ? ' (you would fight for it)' : ''}`); };
  say('/taste/colour/scheme', (v) => `a ${v === 'mixed' ? 'light page with a dark top' : v} page`);
  say('/taste/density', (v) => ({ airy: 'one idea a screen', dense: 'a lot to scan', balanced: 'between one idea and a lot' }[v]));
  say('/taste/colour/saturation', (v) => `${v === 'vivid' ? 'bold' : v === 'muted' ? 'quiet' : 'moderate'} colour`);
  say('/taste/imagery/kind', (v) => `pictures: ${v.map((k) => k.replace(/_/g, ' ')).join(', ')}`);
  say('/taste/motion', (v) => (v === 'none' ? 'no movement' : `${v} movement`));
  say('/taste/layout/hero', (v) => `first screen: ${{ statement: 'one sentence', split_media: 'a picture beside a few words', data_led: 'one striking figure', editorial_lead: 'your latest article', proof_led: 'what you did for a customer' }[v]}`);
  if (looks.length) heard.push(`The look: ${looks.join('; ')}.`);
  const voice = leaf(t, '/taste/tone/formality');
  if (voice?.state === 'stated') heard.push(`Your voice: ${{ 2: 'plain and friendly', 3: 'businesslike', 4: 'formal, about the firm from outside' }[voice.value]}; claims ${{ 2: 'modest, letting the evidence speak', 4: 'confident', 5: 'bold' }[leaf(t, '/taste/tone/assertiveness').value] || 'left to us'}.`);
  const rules = [...brief.must_haves.map((r) => `must have: ${r.text}${r.non_negotiable ? ' (walk away)' : ''}`), ...brief.must_nots.map((r) => `never: ${r.text}${r.non_negotiable ? ' (walk away)' : ''}`)];
  if (rules.length) heard.push(`Rules: ${rules.join('; ')}.`);
  const turnDown = [
    ...brief.references.disliked.map((r) => `${r.name || r.url || r.description}: ${r.because.map((b) => lower(b.note)).join('; ')}`),
    ...brief.must_nots.map((r) => r.text),
    ...(leaf(t, '/taste/imagery/avoid')?.value || []).map((x) => `pictures of ${x}`),
    ...(brief.content.vocabulary?.avoid || []).map((w) => `the words "${w}"`),
    ...brief.references.liked.filter((r) => r.not_this).map((r) => r.not_this),
  ];
  return {
    heard: heard.slice(0, 12),
    would_turn_down: turnDown.slice(0, 8),
    left_out: notes,
    missing,
    readings_you_may_offer: {
      how: `Under "What I read between the lines", offer at most ${MAX_READINGS} readings of settings they were not asked about, each resting on words they actually said, quoted exactly. Only those they agree to go in, through finish_my_brief.`,
      settings: Object.fromEntries(Object.entries(READABLE).filter(([p]) => leaf(t, p)?.state !== 'stated')),
    },
    thin: mainWithView < THIN_BELOW ? `Only ${mainWithView} of the seven main look settings are your own view; the rest will be shown to you as choices rather than guessed.` : null,
    brief,
  };
}

// The readings the person agreed to: each checked against the settings nobody asked, its values,
// and their own words, which it must quote.
export function checkReadings(readings, iv, givenSettings) {
  if (readings == null) return [];
  if (!Array.isArray(readings)) throw new Error('readings must be a list');
  if (readings.length > MAX_READINGS) throw new Error(`At most ${MAX_READINGS} readings; ${readings.length} were given`);
  const said = allSaid(iv);
  return readings.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`readings[${i}] must be {setting, value, because}`);
    const extra = Object.keys(r).filter((k) => !['setting', 'value', 'because'].includes(k));
    if (extra.length) throw new Error(`readings[${i}] has a field it does not take: ${extra[0]}`);
    const allowed = READABLE[r.setting];
    if (!allowed) throw new Error(`readings[${i}].setting must be one of the settings nobody asks about: ${Object.keys(READABLE).join(', ')}`);
    if (givenSettings.has(r.setting)) throw new Error(`readings[${i}]: ${r.setting} was answered by a question already`);
    if (!allowed.some((v) => v === r.value)) throw new Error(`readings[${i}].value for ${r.setting} must be one of: ${allowed.join(', ')}`);
    if (typeof r.because !== 'string' || r.because.length > 300) throw new Error(`readings[${i}].because must be their own words, quoted, under 300 characters`);
    if (!quotes(said, r.because, 3)) throw new Error(`readings[${i}].because must quote what they said, word for word (at least three words, one of them a word that carries meaning); "${r.because.slice(0, 60)}" is not in their answers`);
    return { setting: r.setting, value: r.value, because: r.because.replace(/\s+/g, ' ').trim() };
  });
}

export function checkKeyMessages(messages, iv) {
  if (messages == null) return [];
  if (!Array.isArray(messages) || messages.length > 3) throw new Error('key_messages must be a list of at most three sentences');
  const said = allSaid(iv);
  return messages.map((m, i) => {
    if (typeof m !== 'string' || m.length > 300) throw new Error(`key_messages[${i}] must be a sentence under 300 characters`);
    if (!quotes(said, m, 3)) throw new Error(`key_messages[${i}] must be their own words, as they said them; "${m.slice(0, 60)}" is not in their answers`);
    return m.replace(/\s+/g, ' ').trim();
  });
}

export function leaf(taste, pointer) {
  return pointer.split('/').slice(2).reduce((o, k) => o?.[k], taste);
}
const lower = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1).replace(/[.!]$/, '') : '');

// Where a pasted brief's answers came from, in one line for the brief's record.
function pastedNote(iv) {
  const from = (src) => Object.entries(iv.answers).filter(([, a]) => a.source === src).map(([n]) => n);
  const pasted = from('paste'), mixed = from('paste_and_chat'), notIn = from('not_in_paste');
  const chat = Object.entries(iv.answers).filter(([, a]) => !a.source).map(([n]) => n);
  return [`Read from a brief the person pasted (read by ${iv.pasted.read_by === 'reader' ? 'the server\'s reader' : 'their assistant'}), each value checked against their words.`,
    pasted.length ? `From the paste: questions ${pasted.join(', ')}.` : '', mixed.length ? `From the paste, finished in the chat: ${mixed.join(', ')}.` : '',
    chat.length ? `Asked in the chat: ${chat.join(', ')}.` : '', notIn.length ? `Not in the paste and not asked: ${notIn.join(', ')}.` : ''].filter(Boolean).join(' ');
}
