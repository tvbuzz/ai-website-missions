// How an invented person puts a look into words: the phrasebook of the writer (writer.js).
//
// Each value of a setting has a few ways of saying it. Some are plain design words that any
// assistant would follow ("headings in a serif"); some are oblique, the way people really talk
// ("letters like on an old bank's brass plate"), which a reader may or may not follow. Which one
// a person uses is fixed by who they are (a hash of their name and the setting), so a run is
// the same every time.
//
// This file is the person's side only. The stand-in assistant (reader.js) has a lexicon of its
// own and never imports this one; only the "exact" reader, the upper bound, does.
import crypto from 'node:crypto';

export const PHRASES = {
  '/taste/colour/scheme': {
    light: ['a light page, white with dark words', 'pale and bright, like paper'],
    dark: ['a dark page, nearly black', 'a night-time feel, light words on charcoal'],
    mixed: ['a dark band at the top and a light page under it', 'a dark first screen, then light pages'],
  },
  '/taste/colour/saturation': {
    muted: ['soft, muted colours', 'colours like washed linen'],
    moderate: ['some colour, but nothing shouting', 'colour in the middle, not grey and not loud'],
    vivid: ['bright, strong colour', 'colour that hits you, like a shop front'],
  },
  '/taste/type/heading_class': {
    serif_classic: ['headings in a classic serif, like an old book', 'letters like on an old bank\'s brass plate'],
    serif_modern: ['sharp, elegant serif headings, like a fashion magazine', 'headings with hairline strokes, very thin and thick'],
    slab: ['chunky slab-serif headings, like an old poster', 'letters with square blocky feet'],
    sans_humanist: ['friendly, open sans-serif headings', 'lettering that looks hand-drawn but tidy'],
    sans_grotesque: ['plain sans-serif headings, nothing fancy', 'lettering like on a railway sign'],
    sans_geometric: ['round, geometric sans-serif headings', 'letters built from circles and straight lines'],
    mono: ['typewriter headings, monospaced', 'lettering like a computer screen'],
  },
  '/taste/type/heading_case': {
    sentence: ['headings written like ordinary sentences', 'headings that read like someone talking'],
    title: ['headings with Every Word Capitalised', 'headings capitalised like book titles'],
    upper: ['headings all in capitals', 'shouty headings, upper case'],
  },
  '/taste/type/heading_weight': {
    300: ['thin, light headings', 'headings drawn with a fine pen'],
    400: ['regular-weight headings', 'headings no heavier than the text'],
    500: ['medium-weight headings', 'headings a touch firmer than the text'],
    600: ['firm, semi-bold headings', 'headings with some weight to them'],
    700: ['bold headings', 'headings that stand up straight'],
    800: ['big heavy headings', 'headings like a newspaper front page'],
    900: ['the heaviest, blackest headings', 'headings like a slab of ink'],
  },
  '/taste/density': {
    airy: ['lots of white space around everything', 'one thing at a time, nothing fighting'],
    balanced: ['not too empty and not too full', 'a fair amount on each screen'],
    dense: ['a lot on one screen to scan', 'packed with detail, like a timetable'],
  },
  '/taste/layout/hero': {
    statement: ['one big sentence at the top', 'just a headline when you arrive'],
    split_media: ['a big picture beside a few words at the top', 'a photo on one side and the words on the other'],
    data_led: ['a striking figure right at the top', 'a number first, before any words'],
    editorial_lead: ['the latest article first, like a magazine', 'opens like a newspaper front page'],
    proof_led: ['what a client said, right at the top', 'opens with a customer\'s own words'],
  },
  '/taste/layout/grid': {
    cards: ['everything in neat boxes, like cards', 'tiles you could pick up one by one'],
    ruled_columns: ['lists in columns with thin lines between', 'like a ledger, ruled columns'],
    single_column: ['one thing under another, like a letter', 'everything in a single line down the page'],
    asymmetric: ['an uneven, off-centre layout', 'things placed like a gallery wall, not a grid'],
  },
  '/taste/layout/align': {
    left: ['words lined up on the left', 'everything starting from the left edge'],
    centre: ['everything centred', 'words in the middle of the page, like an invitation'],
  },
  '/taste/imagery/amount': {
    none: ['no pictures at all', 'not a single photo'],
    sparse: ['only a picture or two', 'very few pictures'],
    moderate: ['a fair few pictures', 'pictures where they help'],
    rich: ['pictures everywhere', 'a page full of photos'],
  },
  '/taste/shape/radius': {
    none: ['sharp square corners', 'corners like a cut sheet of paper'],
    small: ['barely rounded corners', 'corners just softened'],
    medium: ['softly rounded corners', 'buttons like smooth pebbles'],
    pill: ['round pill-shaped buttons', 'buttons like sweets'],
  },
  '/taste/tone/assertiveness': {
    1: ['a very quiet main claim'], 2: ['a modest headline that lets the facts talk'], 3: ['a plain headline'],
    4: ['a confident headline'], 5: ['a huge bold headline'],
  },
};

// Words a person uses for a part of the home page.
export const PART_WORDS = {
  pricing: 'a price list', faq: 'the questions and answers', team: 'the team photos', results: 'our results',
  case_studies: 'the case studies', proof_bar: 'the row of names that trust us', method: 'how it works',
  offers: 'what we offer', insights: 'the articles', about: 'the about bit', newsletter: 'a newsletter box',
  cta_band: 'the booking band', problem: 'the problem we solve', lead_magnet: 'the free download', contact_form: 'the contact form',
};

// Question 11's six quick choices, in the person's words.
export const CHOICE_WORDS = {
  scheme: { light: 'Light page.', dark: 'Dark page.', mixed: 'A dark top on a light page.' },
  density: { airy: 'One idea with room around it.', dense: 'A lot to scan.', balanced: 'Somewhere in between, balanced.' },
  saturation: { muted: 'Quiet colour.', vivid: 'Bold colour.', moderate: 'Colour in between, moderate.' },
  motion: { none: 'No movement.', subtle: 'A little movement.', expressive: 'Lots of movement, animated.' },
  hero: { statement: 'One sentence first.', split_media: 'A picture beside words first.', data_led: 'A striking figure first.', editorial_lead: 'Our latest article first.', proof_led: 'A customer\'s result first.' },
};
export const PICTURE_WORDS = {
  photo_people: 'photos of our own people', photo_places_things: 'photos of our work and our place', data_visualisation: 'charts',
  diagram: 'diagrams', illustration: 'drawings', typographic: 'almost no pictures, let the words carry it', photo_abstract: 'abstract photos', none: 'no pictures',
};
export const DONT_MIND_WORDS = { scheme: 'Don\'t mind on the page colour.', density: 'Don\'t mind how full.', saturation: 'Don\'t mind on colour.', imagery: 'Don\'t mind on pictures.', motion: 'Don\'t mind on movement.', hero: 'Don\'t mind what comes first.' };
export const FIGHT_WORDS = { scheme: 'the page colour', density: 'the room on the page', saturation: 'the colour', imagery: 'the pictures', motion: 'the movement', hero: 'what comes first' };

// Bare opinions, the words people use before they are asked what on the screen makes it so.
export const BARE = ['so clean', 'really classy', 'very modern', 'very professional', 'quite elegant', 'just simple'];

// A number from a name, for picking one of several ways of saying a thing, the same every run.
export function pick(list, ...keys) {
  if (!list?.length) return undefined;
  const h = crypto.createHash('sha256').update(keys.join('|')).digest();
  return list[h.readUInt32BE(0) % list.length];
}
export const phraseFor = (pointer, value, ...keys) => pick(PHRASES[pointer]?.[value], pointer, String(value), ...keys);
