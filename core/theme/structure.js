// Structure: what a direction's settings mean for how its pages are built, beyond colour and type.
//
// A brief's direction is a handful of taste settings. The token table turns them into design
// tokens and three template names. This file reads the same settings once more and says, for
// every building block that can be arranged in more than one way, which arrangement this
// direction gets: the first screen, the header, the lists of offers, case studies and articles,
// the method, the proof bar, and the layout of every inside page.
//
// Nothing here is a setting of its own, and the brief's format is not touched: a direction
// chooses by the settings it already has. Two directions shown together differ in their
// first-screen setting (the token table's rule), so they are of two different families here,
// and differ in their first screen, their inside pages and their lists. Where the brief's people
// agreed on the first screen (the table's when_agreed), two directions may share it: they are
// then one family, and must differ in how their pages are put together instead, as ARRANGED
// below counts it.
//
// Every arrangement is drawn by the one shared block of its kind, in core/blocks. A change to
// a block reaches every arrangement of it, and so every site, at its next build.

// The family: one for each value of /taste/layout/hero.
const FAMILY = { statement: 'statement', split_media: 'showcase', data_led: 'figures', editorial_lead: 'journal', proof_led: 'evidence' };
// How lists are shaped: one for each value of /taste/layout/grid.
const SHAPE = { cards: 'cards', ruled_columns: 'ruled', single_column: 'rows', asymmetric: 'feature' };
const INSIDE = { statement: 'centred', showcase: 'split', figures: 'figures', journal: 'journal', evidence: 'evidence' };
// Where a family puts its proof on the home page when the section order gives it no place
// (blocks/pages/home.js): the proof bar after the first of the sections named that the page has,
// the case studies likewise. Proof that leads stands right under the first screen; a sentence or
// figures that lead are followed at once by what backs them; words beside a picture show what is
// offered first, a journal its articles, and then the proof.
const PROOF_AT = {
  evidence: { bar: ['hero'], cases: ['proof_bar'] },
  figures: { bar: ['hero'], cases: ['offers', 'method', 'proof_bar'] },
  statement: { bar: ['hero'], cases: ['offers', 'method', 'proof_bar'] },
  showcase: { bar: ['offers', 'hero'], cases: ['proof_bar'] },
  journal: { bar: ['insights', 'hero'], cases: ['proof_bar'] },
};

// Every first screen the blocks can draw, by the first-screen setting that leads to it. Where a
// setting has more than one, the settings beside it and the content decide (see structureOf).
export const FIRST_SCREENS = {
  statement: ['statement-drawing', 'statement'],
  split_media: ['split', 'stacked'],
  data_led: ['panel', 'band'],
  editorial_lead: ['front', 'side', 'row'],
  proof_led: ['result', 'quote', 'names', 'quote-wide', 'names-wide'],
};
export const ARRANGEMENTS = {
  header: ['full', 'minimal', 'masthead'],
  offers: ['cards', 'ruled', 'rows', 'feature'],
  cases: ['cards', 'results', 'ruled', 'table', 'feature'],
  method: ['steps', 'timeline', 'split'],
  insights: ['cards', 'ruled', 'list'],
  proofBar: ['band', 'ruled'],
  inside: Object.values(INSIDE),
};

// The arrangements the token table's rule for an agreed brief counts (primary_dials.when_agreed),
// by the table's names: what each one is in a direction's structure. The order of the home page's
// sections, which the rule also counts, is the direction's own (section_order), not drawn here.
export const ARRANGED = {
  first_screen: (s) => s.firstScreen,
  header: (s) => s.header,
  offers: (s) => s.offers,
  case_studies: (s) => s.cases,
  method: (s) => s.method,
  insights: (s) => s.insights,
  proof_bar: (s) => s.proofBar,
  inside_pages: (s) => s.inside,
};

export function structureOf(settings = {}, limits = {}) {
  const hero = settings['/taste/layout/hero'];
  const family = FAMILY[hero] || 'statement';
  const shape = SHAPE[settings['/taste/layout/grid']] || 'cards';
  const airy = settings['/taste/density'] === 'airy';
  const centred = settings['/taste/layout/align'] === 'centre';
  // How many pictures a page may carry beside its words (the imagery setting's limit).
  const pictures = Number.isInteger(limits.media_slots_per_page) ? limits.media_slots_per_page : 2;
  // The first screens this direction may get, in the order they are tried: the first one the
  // content can fill is drawn.
  // A centred statement or journal sets its lists out by the grid, as every other family does;
  // set to the left, a statement's offers are numbered rows and a journal's case studies a table
  // and its articles a list, whatever the grid. A centred sentence stands alone, with no drawing
  // beside it, and centred words have their figures in a band under them, as a centred picture
  // stands under the words. Centred proof opens with a customer's words, wide under the words
  // (else the names behind the company, in a row), where set to the left it puts one result
  // beside them; and its case studies follow the grid, the figure no longer first. A centred
  // journal opens with its newest articles side by side under the words, where set to the left
  // it opens with one lead article (unless airy, when one column is all a screen holds).
  const byGrid = centred && (hero === 'statement' || hero === 'editorial_lead');
  const firstScreen = {
    statement: pictures > 0 && !centred ? ['statement-drawing', 'statement'] : ['statement'], // a drawing beside the sentence, when the copy has one
    split_media: [centred ? 'stacked' : 'split'], // the picture beside the words, or under them
    data_led: [shape === 'ruled' || shape === 'rows' || centred ? 'band' : 'panel'], // figures in a band under the words (by a grid of columns or rows, or under centred words), or in a panel beside them
    editorial_lead: airy ? ['side'] : centred ? ['row'] : ['front', 'side'], // a front page of articles, or the lead article in a side panel; centred, the newest side by side
    proof_led: centred ? ['quote-wide', 'names-wide'] : ['result', 'quote', 'names'], // one case's figures; else a customer's words; else names. Centred: the words wide under them, else names
  }[hero] || ['statement'];
  const upper = settings['/taste/type/heading_case'] === 'upper';
  return {
    family,
    firstScreen,
    // A journal carries its name large, with its standing line, above the menu; so does a site
    // whose words are centred, its name and line centred over the menu.
    header: settings['/taste/layout/nav'] === 'minimal' ? 'minimal' : family === 'journal' || centred ? 'masthead' : 'full',
    centred,
    // A statement site sets its offers out as numbered rows, whatever the grid, unless centred.
    offers: family === 'statement' && !byGrid ? 'rows' : shape,
    // Case studies: a table in a journal (unless centred), the first one large where pictures
    // lead, the figure first where figures or proof (set to the left) lead; else the grid's shape.
    cases: (family === 'journal' && !byGrid) || shape === 'rows' ? 'table' : family === 'showcase' ? 'feature' : shape === 'cards' && (family === 'figures' || (family === 'evidence' && !centred)) ? 'results' : shape,
    method: airy ? 'timeline' : family === 'journal' ? 'split' : 'steps',
    insights: (family === 'journal' && !byGrid) || shape === 'rows' ? 'list' : shape === 'ruled' ? 'ruled' : 'cards',
    proofBar: family === 'figures' || family === 'evidence' ? 'band' : 'ruled',
    inside: INSIDE[family],
    proofAt: PROOF_AT[family],
    pictures,
    // Small labels are set in capitals only where the brief asks for headings in capitals.
    // Words that open a full-width first screen stand at the left edge, or in the middle where
    // the brief centres its text.
    vars: { '--label-case': upper ? 'uppercase' : 'none', '--label-tracking': upper ? '.12em' : '.03em', '--lede-margin': centred ? 'auto' : '0' },
  };
}

// ---------------------------------------------------------------------------------------------
// A version's own arrangement: what a review round asked of how its pages look, in place of
// what its settings draw. A round may ask for another first screen or another way of setting
// out lists (core/theme/versions.js, `/arrangement/...`); each is named by the setting value
// whose look it is, and drawn by the same fixed blocks as every direction's. The family (its
// header, method, proof bar and inside pages) stays the direction's: that is what keeps a
// version recognisably itself.
// ---------------------------------------------------------------------------------------------

// What each first screen looks like, by the first-screen value whose look it is. A sentence with
// a drawing beside it looks like words beside a picture. Every first screen in FIRST_SCREENS has
// one, the centred ones too (a journal's newest side by side, a customer's words or names wide).
export const LOOK_OF_SCREEN = { statement: 'statement', 'statement-drawing': 'split_media', split: 'split_media', stacked: 'split_media', panel: 'data_led', band: 'data_led', front: 'editorial_lead', side: 'editorial_lead', row: 'editorial_lead', result: 'proof_led', quote: 'proof_led', names: 'proof_led', 'quote-wide': 'proof_led', 'names-wide': 'proof_led' };
// How lists look, by the grid value whose look it is: the offers, case studies and articles.
const LISTS = {
  cards: { offers: 'cards', cases: 'cards', insights: 'cards' },
  ruled_columns: { offers: 'ruled', cases: 'ruled', insights: 'ruled' },
  single_column: { offers: 'rows', cases: 'table', insights: 'list' },
  asymmetric: { offers: 'feature', cases: 'feature', insights: 'cards' },
};
export const ARRANGEMENT_VALUES = { first_screen: Object.keys(FAMILY), lists: Object.keys(LISTS) };

// The structure with a version's arrangement on top. `settings` and `limits` are the version's own.
export function arrange(structure, arrangement = {}, settings = {}, limits = {}) {
  const out = { ...structure };
  const look = arrangement.first_screen;
  if (look && FAMILY[look]) {
    // The first screens of that look, in the order its own settings would try them; the
    // direction's own after them, for content that cannot fill any of the asked look.
    const asked = structureOf({ ...settings, '/taste/layout/hero': look }, limits).firstScreen.filter((v) => LOOK_OF_SCREEN[v] === look);
    const wanted = asked.length ? asked : FIRST_SCREENS[look].filter((v) => LOOK_OF_SCREEN[v] === look);
    out.firstScreen = [...wanted, ...structure.firstScreen.filter((v) => !wanted.includes(v))];
  }
  if (arrangement.lists && LISTS[arrangement.lists]) Object.assign(out, LISTS[arrangement.lists]);
  return out;
}

// How a built version looks, by the same names: its first screen as drawn, and its offers.
const LOOK_OF_LIST = { cards: 'cards', ruled: 'ruled_columns', rows: 'single_column', feature: 'asymmetric' };
export function looksOf(structure) {
  return { first_screen: LOOK_OF_SCREEN[structure?.first_screen] ?? null, lists: LOOK_OF_LIST[structure?.offers] ?? null };
}
