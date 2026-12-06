// One person, an invented garden designer, who is hard to read: vague at first ("it's really
// classy"), talking in images rather than design words, and answering two quick choices the
// opposite way to the sites they describe. Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#203126', '#8fae6b', '#e8e1cf'];

export const PANEL = {
  id: 'thornfield',
  company: 'Thornfield Gardens',
  business: 'Garden designer, one person, hard to read',
  decider_style: 'own',
  facts: facts({
    name: 'Thornfield Gardens', site: 'thornfield-gardens.example.com',
    one_liner: 'I design small town gardens that look after themselves.',
    buyer: { label: 'Owners of small town gardens', wants: 'A garden that looks good without weekends of work.', worries: 'Paying for a plan they cannot build.', knows: 'new' },
    action: { type: 'book_call', label: 'Book a garden visit' },
    steps: [{ step: 'A visit to the garden', takes: 'an hour' }, { step: 'A drawn plan with a planting list', takes: 'three weeks' }],
    email: 'studio@thornfield-gardens.example.com', reply: 'within two working days',
    offers: [{ name: 'Garden plans', one_liner: 'A drawn plan and a planting list.' }, { name: 'Planting days', one_liner: 'I plant the borders with you.' }],
    pricing: 'Each plan is quoted after the visit.',
    proof: [{ type: 'statistic', text: 'Over 150 gardens planned' }, { type: 'years_in_business', text: 'Designing gardens for fourteen years' }],
    keep: 'The drawings of finished gardens.', lose: 'The price table.',
  }),
  people: [{
    who: 'designer', role: 'Owner and garden designer', decides: true, path: 'chat',
    pictures: ['illustration', 'photo_places_things'], motion: 'subtle', voice: 'plain',
    // Ticks a light, roomy page, and describes darker, fuller sites.
    style: { vague: true, oblique: true, says: { scheme: 'light', density: 'airy' }, likes_sites: 2 },
    taste: {
      '/taste/colour/scheme': { like: ['mixed'], ok: ['dark'], hate: [], care: 2 },
      '/taste/colour/saturation': { like: ['muted'], ok: ['moderate'], hate: ['vivid'], care: 2 },
      '/taste/type/heading_class': { like: ['slab'], ok: ['serif_classic'], hate: ['sans_geometric', 'mono'], care: 2 },
      '/taste/density': { like: ['balanced'], ok: ['dense'], hate: [], care: 2 },
      '/taste/layout/hero': { like: ['split_media'], ok: ['statement'], hate: ['data_led'], care: 2 },
      '/taste/layout/grid': { like: ['asymmetric'], ok: ['cards'], hate: ['ruled_columns'], care: 2 },
      '/taste/layout/align': { like: ['centre'], ok: ['left'], care: 1 },
      '/taste/shape/radius': { like: ['none'], ok: ['small'], hate: ['pill'], care: 2 },
      '/taste/tone/assertiveness': { like: [2], care: 1 },
    },
  }],
  images: { first: picture('thornfield-1', colours), second: picture('thornfield-2', colours) },
  SITE: site({
    name: 'Thornfield Gardens', origin: 'https://thornfield-gardens.example.com', email: 'studio@thornfield-gardens.example.com',
    description: 'Thornfield Gardens designs small town gardens that look good without weekends of work.',
    eyebrow: 'Garden design for small town gardens', headline: 'A garden that *looks after itself*', lead: 'I draw small town gardens with plants that need little from you, and help you plant them.',
    picture: 'A drawn plan of a narrow town garden', picture2: 'A border of grasses in late summer light',
    stats: [{ value: '150+', label: 'Gardens planned' }, { value: '14 years', label: 'Designing gardens' }],
    proofHeading: 'Gardens that grew up', offersLead: 'A plan, and help planting it.',
    method: [{ title: 'A visit', text: 'An hour in the garden, looking at light and soil.' }, { title: 'A plan', text: 'A drawn plan and a planting list in three weeks.' }],
    faq: [{ q: 'Do you build the garden too?', a: 'No, but I can name builders I trust.' }, { q: 'How big a garden?', a: 'Most are under a hundred square metres.' }],
    ctaHeading: 'Book a garden visit', ctaText: 'An hour in your garden, and an honest view of what it could be.',
    service: { path: '/plans/', nav: 'Plans', title: 'Garden plans', description: 'What a Thornfield garden plan holds, how long it takes, and what it costs to build.', body: 'A drawn plan and a planting list.\n\n## What you get\n\nThe plan, the list, and a call to talk it through.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes on small gardens that look after themselves.', topic: { slug: 'planting', name: 'Planting', description: 'Notes on plants that need little.' }, slug: 'grasses', title: 'Why grasses', description: 'Why grasses carry a small garden through the winter with no work.', body: 'They stand all winter.\n\n## Which ones\n\nThe ones that do not seed everywhere.' },
    about: 'Thornfield Gardens has designed small town gardens for fourteen years.',
  }),
};
