// Two people at an invented firm of solicitors who partly disagree: the senior partner, who
// decides and pastes a brief written in advance, and the practice manager, who answers in the
// chat and starts vague. They differ on the page colour, the type, the corners and the lists.
// Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#1e2430', '#7a6a4f', '#c9c2b4'];

export const PANEL = {
  id: 'hallam-voss',
  company: 'Hallam & Voss',
  business: 'Solicitors, two people',
  decider_style: 'own',
  facts: facts({
    name: 'Hallam & Voss', site: 'hallam-voss.example.com',
    one_liner: 'We advise families and small firms on wills, property and disputes, in plain words.',
    buyer: { label: 'Families sorting out a will or a house sale', wants: 'Clear advice and a fixed fee.', worries: 'Legal bills that keep growing.', knows: 'new' },
    action: { type: 'book_call', label: 'Book a first call' },
    steps: [{ step: 'A first call about what you need', takes: 'twenty minutes' }, { step: 'A letter with the fixed fee', takes: 'two days' }],
    email: 'office@hallam-voss.example.com', reply: 'within one working day',
    offers: [{ name: 'Wills and probate', one_liner: 'Wills written and estates settled.' }, { name: 'Buying and selling a home', one_liner: 'The legal side of a move.' }, { name: 'Disputes', one_liner: 'Help before a quarrel reaches court.' }],
    pricing: 'Fixed fees, quoted after the first call.',
    proof: [{ type: 'years_in_business', text: 'Advising families in Wexcombe since 1998' }, { type: 'statistic', text: 'Over 2,000 wills written' }],
    keep: 'The list of fixed fees.', lose: 'The photo of the gavel.',
  }),
  people: [
    {
      who: 'partner', role: 'Senior partner', decides: true, path: 'paste',
      pictures: ['typographic'], motion: 'none', voice: 'formal',
      style: { oblique: false },
      taste: {
        '/taste/colour/scheme': { like: ['dark'], ok: ['mixed'], hate: [], care: 2 },
        '/taste/colour/saturation': { like: ['muted'], ok: ['moderate'], hate: ['vivid'], care: 2 },
        '/taste/type/heading_class': { like: ['serif_classic'], ok: ['serif_modern'], hate: ['sans_geometric', 'mono'], care: 3 },
        '/taste/type/heading_case': { like: ['sentence'], ok: ['upper'], hate: ['title'], care: 1 },
        '/taste/density': { like: ['balanced'], ok: ['dense', 'airy'], care: 1 },
        '/taste/layout/hero': { like: ['statement'], ok: ['proof_led'], hate: ['split_media'], care: 2 },
        '/taste/layout/grid': { like: ['ruled_columns'], ok: ['single_column'], hate: ['cards'], care: 2 },
        '/taste/shape/radius': { like: ['none'], ok: ['small'], hate: ['pill', 'medium'], care: 3 },
        '/taste/tone/assertiveness': { like: [2], ok: [3], hate: [5], care: 1 },
        '/section_order': { never: [], high: ['proof_bar'], care: 1 },
      },
    },
    {
      who: 'manager', role: 'Practice manager', decides: false, path: 'chat',
      pictures: ['photo_people'], motion: 'subtle', voice: 'plain',
      style: { vague: true, oblique: 'some', dont_mind: ['hero'] },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], hate: ['dark'], care: 2 },
        '/taste/colour/saturation': { like: ['moderate'], ok: ['muted'], hate: [], care: 1 },
        '/taste/type/heading_class': { like: ['sans_humanist'], ok: ['sans_grotesque', 'serif_classic'], hate: ['mono'], care: 2 },
        '/taste/density': { like: ['airy'], ok: ['balanced'], hate: ['dense'], care: 2 },
        '/taste/layout/hero': { like: ['split_media'], ok: ['statement'], care: 1 },
        '/taste/layout/grid': { like: ['cards'], ok: ['single_column'], care: 2 },
        '/taste/shape/radius': { like: ['medium'], ok: ['small'], hate: ['none'], care: 1 },
        '/taste/tone/assertiveness': { like: [4], care: 1 },
        '/section_order': { never: [], high: ['faq'], care: 2 },
      },
    },
  ],
  images: { first: picture('hallam-1', colours), second: picture('hallam-2', colours) },
  SITE: site({
    name: 'Hallam & Voss', origin: 'https://hallam-voss.example.com', email: 'office@hallam-voss.example.com',
    description: 'Solicitors in Wexcombe advising families and small firms on wills, property and disputes, for a fixed fee.',
    eyebrow: 'Solicitors in Wexcombe', headline: 'Legal advice *in plain words*, for a fixed fee', lead: 'Wills, house moves and disputes, with the fee in writing before we start.',
    picture: 'The front door of the office on Bridge Street', picture2: 'A desk with a will and a pen',
    stats: [{ value: '1998', label: 'Advising families since' }, { value: '2,000+', label: 'Wills written' }],
    proofHeading: 'Why families come back', offersLead: 'Three kinds of work, each for a fixed fee.',
    method: [{ title: 'A first call', text: 'Twenty minutes about what you need.' }, { title: 'A letter with the fee', text: 'The fixed fee in writing, within two days.' }],
    faq: [{ q: 'Is the first call free?', a: 'Yes. It lasts twenty minutes.' }, { q: 'What if the work grows?', a: 'We tell you before the fee changes, in writing.' }],
    ctaHeading: 'Book a first call', ctaText: 'Twenty minutes, free, about what you need.',
    service: { path: '/wills/', nav: 'Wills', title: 'Wills and probate', description: 'Wills written and estates settled by Hallam & Voss, for a fixed fee agreed at the start.', body: 'We write wills that say what you mean.\n\n## Settling an estate\n\nWe take the work off the family, for a fixed fee.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes on wills, homes and disputes.', topic: { slug: 'wills', name: 'Wills', description: 'Notes on making and changing a will.' }, slug: 'when-to-change-a-will', title: 'When to change a will', description: 'Four moments in life when an old will no longer says what you mean.', body: 'A marriage, a divorce, a child and a move all change what a will should say.\n\n## What to do\n\nRead it again, and call us if it is wrong.' },
    about: 'Hallam & Voss has advised families in Wexcombe since 1998.',
  }),
};
