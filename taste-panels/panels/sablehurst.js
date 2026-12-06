// Two people at an invented architecture practice who agree on nearly everything, and would
// both walk away over the first screen being one sentence and the page having room. An agreed
// brief that locks the first screen. Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#f5f5f2', '#3a3a38', '#b04a2f'];

const shared = {
  '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], hate: ['dark'], care: 2 },
  '/taste/colour/saturation': { like: ['muted'], ok: ['moderate'], hate: ['vivid'], care: 2 },
  '/taste/type/heading_class': { like: ['sans_grotesque'], ok: ['sans_humanist', 'serif_classic'], hate: ['slab', 'mono'], care: 2 },
  '/taste/density': { like: ['airy'], ok: [], hate: ['dense'], care: 3 },
  '/taste/layout/hero': { like: ['statement'], ok: ['split_media'], hate: ['data_led', 'proof_led'], care: 3 },
  '/taste/layout/grid': { like: ['single_column'], ok: ['ruled_columns'], hate: ['cards'], care: 2 },
  '/taste/shape/radius': { like: ['none'], ok: ['small'], hate: ['pill', 'medium'], care: 2 },
};

export const PANEL = {
  id: 'sablehurst',
  company: 'Sablehurst Architects',
  business: 'Architecture practice, two people who agree',
  decider_style: 'own',
  facts: facts({
    name: 'Sablehurst Architects', site: 'sablehurst.example.com',
    one_liner: 'We design new homes and extensions on difficult sites.',
    buyer: { label: 'Owners of awkward plots and old houses', wants: 'A design that gets planning permission.', worries: 'Fees that run on while nothing gets built.', knows: 'familiar' },
    action: { type: 'book_call', label: 'Book a site visit' },
    steps: [{ step: 'A visit to the site', takes: 'two hours' }, { step: 'A fee proposal', takes: 'a week' }],
    email: 'studio@sablehurst.example.com', reply: 'within two working days',
    offers: [{ name: 'New homes', one_liner: 'Houses designed for the plot they stand on.' }, { name: 'Extensions', one_liner: 'More room, without losing the old house.' }],
    pricing: 'Fees are proposed after the site visit.',
    proof: [{ type: 'statistic', text: 'Planning permission on 47 of our last 50 schemes' }, { type: 'years_in_business', text: 'Practising since 2009' }],
    keep: 'The large photos of finished houses.', lose: 'The news page nobody updates.',
  }),
  people: [
    { who: 'principal', role: 'Principal architect', decides: true, path: 'chat', pictures: ['photo_places_things'], motion: 'none', voice: 'businesslike', style: { oblique: false }, taste: { ...shared, '/taste/layout/align': { like: ['left'], ok: ['centre'], care: 1 } } },
    { who: 'associate', role: 'Associate architect', decides: false, path: 'chat', pictures: ['photo_places_things', 'diagram'], motion: 'none', voice: 'businesslike', style: { oblique: 'some' }, taste: { ...shared, '/taste/type/heading_case': { like: ['upper'], ok: ['sentence'], care: 1 } } },
  ],
  images: { first: picture('sablehurst-1', colours), second: picture('sablehurst-2', colours) },
  SITE: site({
    name: 'Sablehurst Architects', origin: 'https://sablehurst.example.com', email: 'studio@sablehurst.example.com',
    description: 'Sablehurst Architects designs new homes and extensions on awkward plots, and gets them through planning.',
    eyebrow: 'Architects for difficult sites', headline: 'Houses for the plots *nobody else wanted*', lead: 'We design new homes and extensions on awkward sites, and see them through planning.',
    picture: 'A timber house on a steep plot', picture2: 'A section drawing through an extension',
    stats: [{ value: '47 of 50', label: 'Recent schemes given planning permission' }, { value: '2009', label: 'Practising since' }],
    proofHeading: 'Built, not just drawn', offersLead: 'Two kinds of work, on one kind of site.',
    method: [{ title: 'A site visit', text: 'Two hours on the plot with you.' }, { title: 'A fee proposal', text: 'What the work will cost, within a week.' }],
    faq: [{ q: 'Do you handle planning?', a: 'Yes, from the first sketch to the decision.' }, { q: 'Do you work far away?', a: 'Within two hours of the studio.' }],
    ctaHeading: 'Book a site visit', ctaText: 'Two hours on the plot, and a fee proposal within a week.',
    service: { path: '/extensions/', nav: 'Extensions', title: 'Extensions', description: 'How Sablehurst designs extensions that add room without losing the old house.', body: 'More room, and the old house still itself.\n\n## Planning\n\nWe take it through planning with you.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes on building on awkward plots.', topic: { slug: 'planning', name: 'Planning', description: 'Notes on getting planning permission.' }, slug: 'steep-plots', title: 'Building on a steep plot', description: 'What a steep plot costs, and what it gives back in views and light.', body: 'Steep plots cost more to build on.\n\n## What you gain\n\nViews, light and privacy.' },
    about: 'Sablehurst Architects has practised since 2009.',
  }),
};
