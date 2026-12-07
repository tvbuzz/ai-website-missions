// The stand-in for a person's own assistant: it reads what the person said into the interview's
// fields, and at the playback offers what it read "between the lines", as the brief tool asks.
//
// It reads words only. It never sees a hidden taste, and it does not import the writer's
// phrasebook: its lexicon is the plain design vocabulary any assistant would follow ("serif",
// "rounded corners", "cards", "centred"). Words it has no entry for, it misses, as a weak
// assistant would; a strong one would catch more. The other reader here, exactReader, is the
// upper bound (oracle.js): it knows every phrase the writer can use, which no real assistant does.

export const READABLE = new Set(['/taste/type/heading_class', '/taste/type/heading_case', '/taste/type/heading_weight', '/taste/layout/grid', '/taste/layout/align', '/taste/imagery/amount', '/taste/shape/radius']);

// --- the lexicon: plain design words, and what they say about a setting ----------------------
// Ordered: the first that matches in a clause wins for its setting.
export const LEXICON = [
  ['/taste/type/heading_class', 'slab', /\bslab\b|blocky feet|square feet/],
  ['/taste/type/heading_class', 'mono', /\bmonospace|typewriter|\bcode\b/],
  ['/taste/type/heading_class', 'sans_geometric', /\bgeometric|\bcircles\b|round letters/],
  ['/taste/type/heading_class', 'sans_humanist', /\bhumanist|hand-?drawn|friendly, open sans|open sans-serif/],
  ['/taste/type/heading_class', 'serif_modern', /\bhairline|fashion magazine|elegant serif|didone/],
  ['/taste/type/heading_class', 'sans_grotesque', /\bsans-?serif|helvetica|no-nonsense lettering/],
  ['/taste/type/heading_class', 'serif_classic', /\bserif\b|old book|traditional (letters|type)/],
  ['/taste/type/heading_case', 'upper', /\ball in capitals|upper ?case|\bcapital letters/],
  ['/taste/type/heading_case', 'title', /every word capitali[sz]ed|title case|like book titles/],
  ['/taste/type/heading_case', 'sentence', /like (ordinary )?sentences|sentence case/],
  ['/taste/type/heading_weight', 900, /heaviest|blackest/],
  ['/taste/type/heading_weight', 800, /\bheavy headings|very bold headings|big heavy/],
  ['/taste/type/heading_weight', 700, /\bbold headings/],
  ['/taste/type/heading_weight', 600, /semi-?bold/],
  ['/taste/type/heading_weight', 500, /medium-?weight/],
  ['/taste/type/heading_weight', 400, /regular-?weight/],
  ['/taste/type/heading_weight', 300, /\bthin\b.*headings|light headings/],
  ['/taste/layout/grid', 'cards', /\bcards?\b|\bboxes\b|\btiles\b/],
  ['/taste/layout/grid', 'ruled_columns', /\bcolumns\b|\bruled\b/],
  ['/taste/layout/grid', 'single_column', /single column|one (thing )?under another|single line down/],
  ['/taste/layout/grid', 'asymmetric', /\buneven|off-?centre|asymmetric/],
  ['/taste/layout/align', 'centre', /\bcent(red|ered)\b|in the middle of the page/],
  ['/taste/layout/align', 'left', /lined up on the left|left-aligned|from the left edge/],
  ['/taste/imagery/amount', 'none', /no pictures|no photos|not a single photo/],
  ['/taste/imagery/amount', 'sparse', /picture or two|very few pictures|few photos/],
  ['/taste/imagery/amount', 'moderate', /fair few pictures/],
  ['/taste/imagery/amount', 'rich', /pictures everywhere|full of photos|lots of (pictures|photos)/],
  ['/taste/shape/radius', 'pill', /\bpill/],
  ['/taste/shape/radius', 'none', /square corners|sharp corners/],
  ['/taste/shape/radius', 'small', /barely rounded|slightly rounded/],
  ['/taste/shape/radius', 'medium', /rounded corners/],
];

// The person's liked sites, cut into the clauses they gave as reasons: where readings may come from.
// What would feel wrong ("With our name on it, ...") is left out: it says what they do not want.
export function likedClauses(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/^With our name on it/i.test(s))
    .map((s) => s.replace(/^[^:]*:\s*/, ''))
    .flatMap((s) => s.split(/,\s*|\s+and\s+/))
    .map((s) => s.replace(/[.!?]+$/, '').trim())
    .filter((s) => s.split(/\s+/).length >= 3);
}

// Readings between the lines, from the lexicon. `liked` is everything the person said about
// sites they like; `open` the settings the playback says may still be read (stated ones are not).
export function keywordReadings(liked, open) {
  const out = new Map();
  for (const clause of likedClauses(liked)) {
    const c = clause.toLowerCase();
    for (const [setting, value, re] of LEXICON) {
      if (!open.has(setting) || out.has(setting)) continue;
      if (re.test(c)) out.set(setting, { setting, value, because: clause });
    }
  }
  return [...out.values()];
}


// --- reading one answer into the interview's fields ------------------------------------------
const SECTION_WORDS = [
  ['pricing', /price list|prices/], ['faq', /questions and answers|\bfaq\b/], ['team', /team/], ['results', /results/],
  ['case_studies', /case stud/], ['proof_bar', /row of names|logos/], ['method', /how it works/], ['offers', /what we offer/],
  ['insights', /articles/], ['newsletter', /newsletter/], ['cta_band', /booking band|call to action/], ['problem', /problem/],
  ['lead_magnet', /free download/], ['contact_form', /contact form/], ['about', /about/],
];
const sectionOf = (s) => SECTION_WORDS.find(([, re]) => re.test(s.toLowerCase()))?.[0];
const ASPECT_WORDS = [
  ['typography', /heading|letter|lettering|serif|capital|type/], ['colour', /colou?r|page,|dark|light|pale|night/],
  ['imagery', /picture|photo/], ['density', /space|room|screen|packed|detail/], ['layout', /column|box|card|tile|centred|left|top|layout|grid|under another|gallery|first/],
];
const aspectOf = (note) => ASPECT_WORDS.find(([, re]) => re.test(note.toLowerCase()))?.[0] ?? 'overall_feel';
const sentences = (text) => String(text).split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

function readSites(text, liked) {
  const sites = [];
  for (const s of sentences(text)) {
    const wrong = /^With our name on it,\s*(.+?)\s+would feel wrong\.?$/i.exec(s);
    if (wrong) { if (sites.length) sites.at(-1).not_this = wrong[1]; continue; }
    const m = /^(.+?)(?::\s*|,\s*it is\s+|,\s*with\s+)(.+?)\.?$/.exec(s);
    if (!m) { sites.push({ description: s.replace(/\.$/, ''), because: [] }); continue; }
    const notes = m[2].split(/,\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean);
    sites.push({ description: m[1], because: notes.map((note) => ({ aspect: aspectOf(note), note })) });
  }
  return sites.slice(0, liked ? 3 : 2);
}

// Question 11, one sentence a choice, as the person answered in one line.
function readChoices(text) {
  const r = { scheme: 'dont_mind', density: 'dont_mind', saturation: 'dont_mind', imagery: 'dont_mind', motion: 'dont_mind', hero: 'dont_mind', fight_for: [] };
  const quotes = {};
  const put = (k, v, s) => { r[k] = v; quotes[k] = s; };
  for (const s of sentences(text)) {
    const l = s.toLowerCase();
    if (/fight for/.test(l)) {
      const keys = [['scheme', /page colou?r/], ['density', /room/], ['saturation', /the colou?r\b/], ['imagery', /pictures/], ['motion', /movement/], ['hero', /comes first/]];
      r.fight_for = keys.filter(([, re]) => re.test(l)).map(([k]) => k);
      quotes.fight_for = s;
      continue;
    }
    if (/nothing i would fight/.test(l)) { r.fight_for = []; continue; }
    if (/don.t mind/.test(l)) {
      const k = /page colou?r/.test(l) ? 'scheme' : /full/.test(l) ? 'density' : /colou?r/.test(l) ? 'saturation' : /picture/.test(l) ? 'imagery' : /movement/.test(l) ? 'motion' : /first/.test(l) ? 'hero' : null;
      if (k) quotes[k] = s;
      continue;
    }
    if (/dark top|dark first/.test(l)) put('scheme', 'mixed', s);
    else if (/\bpage\b/.test(l) && /\blight\b/.test(l)) put('scheme', 'light', s);
    else if (/\bpage\b/.test(l) && /\bdark\b/.test(l)) put('scheme', 'dark', s);
    else if (/movement/.test(l)) put('motion', /^no\b/.test(l) ? 'none' : /lots|animated/.test(l) ? 'expressive' : 'subtle', s);
    else if (/\bfirst\b/.test(l)) put('hero', /sentence/.test(l) ? 'statement' : /picture/.test(l) ? 'split_media' : /figure/.test(l) ? 'data_led' : /article/.test(l) ? 'editorial_lead' : /customer|result/.test(l) ? 'proof_led' : 'statement', s);
    else if (/colou?r/.test(l)) put('saturation', /quiet/.test(l) ? 'muted' : /bold/.test(l) ? 'vivid' : 'moderate', s);
    else if (/room|one idea|scan|balanced|between/.test(l)) put('density', /room|one idea/.test(l) ? 'airy' : /scan/.test(l) ? 'dense' : 'balanced', s);
    else if (/photo|chart|diagram|drawing|picture/.test(l)) {
      const kinds = [];
      for (const [k, re] of [['photo_people', /photos of our own people/], ['photo_places_things', /photos of our work/], ['data_visualisation', /chart/], ['diagram', /diagram/], ['illustration', /drawing/], ['typographic', /almost no pictures/], ['none', /^no pictures/], ['photo_abstract', /abstract/]]) if (re.test(l)) kinds.push(k);
      if (kinds.length) put('imagery', kinds, s);
    }
  }
  return { reading: r, quotes };
}

// A list of things, split at its commas and "and"s, except where an "and" belongs to the name
// of one part ("the questions and answers"): two pieces that name no part alone, and name one
// joined, stay one.
function listItems(text) {
  const bits = text.split(/,\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const b of bits) {
    const prev = out.at(-1);
    if (prev !== undefined && !sectionOf(prev) && !sectionOf(b) && sectionOf(`${prev} and ${b}`)) out[out.length - 1] = `${prev} and ${b}`;
    else out.push(b);
  }
  return out;
}

function readRules(text) {
  const r = { must_haves: [], must_nots: [], pictures_never: [], words_never: [], walk_away: [] };
  const quotes = {};
  for (const s of sentences(text)) {
    const l = s.toLowerCase();
    const items = listItems(s.replace(/^(Must have|Never|No pictures of)\s+/i, '').replace(/\.$/, ''));
    if (/^must have/.test(l)) for (const t of items) { const section = sectionOf(t); r.must_haves.push({ text: t, kind: section ? 'section' : 'content', ...(section ? { section } : {}) }); quotes[`must_haves.${r.must_haves.length - 1}`] = s; }
    else if (/^never/.test(l)) for (const t of items) { const section = sectionOf(t); r.must_nots.push({ text: t, kind: section ? 'section' : 'content', ...(section ? { section } : {}) }); quotes[`must_nots.${r.must_nots.length - 1}`] = s; }
    else if (/^no pictures of/.test(l)) { r.pictures_never.push(...items); quotes.pictures_never = s; }
    else if (/walk away over/.test(l)) {
      for (const [k, re] of [['scheme', /page colou?r/], ['density', /room/], ['saturation', /the colou?r\b/], ['hero', /comes first/]]) if (re.test(l)) r.walk_away.push(k);
      quotes.walk_away = s;
    }
  }
  return { reading: r, quotes };
}

function readVoice(text) {
  const l = text.toLowerCase();
  const voice = /plain|friendly/.test(l) ? 'plain' : /businesslike/.test(l) ? 'businesslike' : /formal|reserved/.test(l) ? 'formal' : 'dont_mind';
  const claim = /modest/.test(l) ? 'modest' : /\bbold\b/.test(l) ? 'bold' : /confident/.test(l) ? 'confident' : 'dont_mind';
  return { reading: { voice, claim }, quotes: { voice: text, claim: text } };
}

// One answer, read: { reading, quotes } in the question's fields. Only the taste questions;
// the facts are the panel's own.
export function readAnswer(n, said) {
  if (n === 2) return { reading: { role: said.replace(/\.$/, '') }, quotes: { role: said } };
  if (n === 8 || n === 9) {
    const sites = readSites(said, n === 8);
    const quotes = {};
    const all = sentences(said);
    sites.forEach((s, i) => { const at = all.findIndex((x) => x.startsWith(s.description)); quotes[`sites.${i}`] = [all[at], /^With our name/.test(all[at + 1] || '') ? all[at + 1] : null].filter(Boolean).join(' '); });
    return { reading: { sites }, quotes };
  }
  if (n === 11) return readChoices(said);
  if (n === 12) return readVoice(said);
  if (n === 13) return readRules(said);
  return null;
}
