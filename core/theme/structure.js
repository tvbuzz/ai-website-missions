// Structure: what a direction's settings mean for how its pages are built, beyond colour and type.
//
// A brief's direction is a handful of taste settings. The token table turns them into design
// tokens and three template names. This file reads the same settings once more and says, for
// every building block that can be arranged in more than one way, which arrangement this
// direction gets: the first screen, the header, the lists of offers, case studies and articles,
// the method, the proof bar, and the layout of every inside page.
//
// Nothing here is a setting of its own, and the brief's format is not touched: a direction
// chooses by the settings it already has. Two directions shown together always differ in their
// first-screen setting (the token table's rule), so they are always of two different families
// here, and differ in their first screen, their inside pages and their lists.
//
// Every arrangement is drawn by the one shared block of its kind, in core/blocks. A change to
// a block reaches every arrangement of it, and so every site, at its next build.

// The family: one for each value of /taste/layout/hero.
const FAMILY = { statement: 'statement', split_media: 'showcase', data_led: 'figures', editorial_lead: 'journal', proof_led: 'evidence' };
// How lists are shaped: one for each value of /taste/layout/grid.
const SHAPE = { cards: 'cards', ruled_columns: 'ruled', single_column: 'rows', asymmetric: 'feature' };
const INSIDE = { statement: 'centred', showcase: 'split', figures: 'figures', journal: 'journal', evidence: 'evidence' };

// Every first screen the blocks can draw, by the first-screen setting that leads to it. Where a
// setting has more than one, the settings beside it and the content decide (see structureOf).
export const FIRST_SCREENS = {
  statement: ['statement-drawing', 'statement'],
  split_media: ['split', 'stacked'],
  data_led: ['panel', 'band'],
  editorial_lead: ['front', 'side'],
  proof_led: ['result', 'quote', 'names'],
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
  const firstScreen = {
    statement: pictures > 0 ? ['statement-drawing', 'statement'] : ['statement'], // a drawing beside the sentence, when the copy has one
    split_media: [centred ? 'stacked' : 'split'], // the picture beside the words, or under them
    data_led: [shape === 'ruled' || shape === 'rows' ? 'band' : 'panel'], // figures in a band under the words, or in a panel beside them
    editorial_lead: airy ? ['side'] : ['front', 'side'], // a front page of articles, or the lead article in a side panel
    proof_led: ['result', 'quote', 'names'], // one case's figures; else a customer's words; else names
  }[hero] || ['statement'];
  const upper = settings['/taste/type/heading_case'] === 'upper';
  return {
    family,
    firstScreen,
    // A journal carries its name large, with its standing line, above the menu.
    header: settings['/taste/layout/nav'] === 'minimal' ? 'minimal' : family === 'journal' ? 'masthead' : 'full',
    // A statement site sets its offers out as numbered rows, whatever the grid.
    offers: family === 'statement' ? 'rows' : shape,
    // Case studies: a table in a journal, the first one large where pictures lead, the figure
    // first where figures or proof lead; else the grid's shape.
    cases: family === 'journal' || shape === 'rows' ? 'table' : family === 'showcase' ? 'feature' : shape === 'cards' && (family === 'figures' || family === 'evidence') ? 'results' : shape,
    method: airy ? 'timeline' : family === 'journal' ? 'split' : 'steps',
    insights: family === 'journal' || shape === 'rows' ? 'list' : shape === 'ruled' ? 'ruled' : 'cards',
    proofBar: family === 'figures' || family === 'evidence' ? 'band' : 'ruled',
    inside: INSIDE[family],
    pictures,
    // Small labels are set in capitals only where the brief asks for headings in capitals.
    // Words that open a full-width first screen stand at the left edge, or in the middle where
    // the brief centres its text.
    vars: { '--label-case': upper ? 'uppercase' : 'none', '--label-tracking': upper ? '.12em' : '.03em', '--lede-margin': centred ? 'auto' : '0' },
  };
}
