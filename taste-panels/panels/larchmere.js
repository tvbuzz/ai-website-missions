// One person: the owner of an invented bakery and café, who knows what they like and says it
// plainly, in a chat. Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#efe6d6', '#b9874e', '#6b4a2b'];

export const PANEL = {
  id: 'larchmere',
  company: 'Larchmere Bakehouse',
  business: 'Bakery and café, one person',
  decider_style: 'own',
  facts: facts({
    name: 'Larchmere Bakehouse', site: 'larchmere-bakehouse.example.com',
    one_liner: 'We bake sourdough and pastries every morning on Mill Lane, and serve coffee until two.',
    buyer: { label: 'Neighbours and people on their way to work', wants: 'Good bread kept back for them.', worries: 'The loaves selling out before they arrive.', knows: 'new' },
    action: { type: 'contact_form', label: 'Send a message to keep a loaf back' },
    steps: [{ step: 'A message saying which loaf', takes: 'a minute' }, { step: 'We keep it back for you', takes: 'until noon' }],
    email: 'bread@larchmere-bakehouse.example.com', reply: 'within a day',
    offers: [{ name: 'Sourdough loaves', one_liner: 'White, rye and seeded, baked every morning.' }, { name: 'Pastries', one_liner: 'Buns and tarts from the same oven.' }, { name: 'Celebration cakes', one_liner: 'Made to order with a week of notice.' }],
    pricing: 'Prices are on the board in the shop.',
    proof: [{ type: 'years_in_business', text: 'Baking on Mill Lane for eleven years' }],
    keep: 'The photo of the oven.', lose: 'The long story about the building.',
  }),
  people: [{
    who: 'owner', role: 'Owner and head baker', decides: true, path: 'chat',
    pictures: ['photo_places_things'], motion: 'none', voice: 'plain',
    style: { oblique: false },
    taste: {
      '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], hate: ['dark'], care: 3 },
      '/taste/colour/saturation': { like: ['muted'], ok: ['moderate'], hate: ['vivid'], care: 2 },
      '/taste/type/heading_class': { like: ['serif_classic'], ok: ['serif_modern', 'slab'], hate: ['mono', 'sans_geometric'], care: 3 },
      '/taste/density': { like: ['airy'], ok: ['balanced'], hate: ['dense'], care: 2 },
      '/taste/layout/hero': { like: ['split_media'], ok: ['statement'], hate: ['data_led'], care: 2 },
      '/taste/layout/grid': { like: ['cards'], ok: ['single_column'], care: 1 },
      '/taste/shape/radius': { like: ['medium'], ok: ['small'], hate: ['none'], care: 2 },
      '/taste/imagery/amount': { like: ['moderate'], ok: ['rich', 'sparse'], hate: ['none'], care: 2 },
      '/taste/tone/assertiveness': { like: [2], ok: [3], hate: [5], care: 1 },
      '/section_order': { never: ['faq'], high: [], care: 1 },
    },
  }],
  images: { first: picture('larchmere-1', colours), second: picture('larchmere-2', colours) },
  SITE: site({
    name: 'Larchmere Bakehouse', origin: 'https://larchmere-bakehouse.example.com', email: 'bread@larchmere-bakehouse.example.com',
    description: 'Sourdough and pastries baked every morning on Mill Lane, with coffee until two.',
    eyebrow: 'Bakery and café on Mill Lane', headline: 'Bread from *this morning*', lead: 'We bake sourdough and pastries every morning and keep a loaf back for you if you ask.',
    picture: 'Loaves cooling on a wooden rack', picture2: 'The oven door open on a tray of buns',
    stats: [{ value: '11 years', label: 'Baking on Mill Lane' }, { value: '6am', label: 'The first loaves out of the oven' }],
    proofHeading: 'Why the lane comes back', offersLead: 'Three things, all from the same oven.',
    method: [{ title: 'Send a message', text: 'Say which loaf, and when you will come.' }, { title: 'We keep it back', text: 'Your loaf waits on the shelf until noon.' }],
    faq: [{ q: 'Do you bake without wheat?', a: 'The rye loaf has some wheat in it. Ask us about the others.' }, { q: 'Can I order a cake?', a: 'Yes, with a week of notice.' }],
    ctaHeading: 'Keep a loaf back', ctaText: 'Tell us which loaf and when you will come.',
    service: { path: '/cakes/', nav: 'Cakes', title: 'Celebration cakes', description: 'Cakes made to order on Mill Lane, with a week of notice.', body: 'Tell us the day and how many people.\n\n## What we bake\n\nSponges, fruit cakes and tarts.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes from the bakery.', topic: { slug: 'bread', name: 'Bread', description: 'Notes on the bread we bake.' }, slug: 'why-rye', title: 'Why we bake rye', description: 'Why a rye loaf keeps longer than a white one.', body: 'Rye holds water.\n\n## How long it keeps\n\nA week, wrapped in a cloth.' },
    about: 'Larchmere Bakehouse has baked on Mill Lane for eleven years.',
  }),
};
