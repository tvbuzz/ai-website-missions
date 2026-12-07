// Three people at an invented community theatre: the chair, who decides with the others in mind
// and pastes a brief; the box office manager, who pastes one too; and the artistic director,
// who talks in images and would walk away over the first screen. They want different things on
// nearly every point. Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#16141f', '#e0414f', '#f6d36b'];

export const PANEL = {
  id: 'quayside',
  company: 'Quayside Players',
  business: 'Community theatre, three people who disagree',
  decider_style: 'team',
  facts: facts({
    name: 'Quayside Players', site: 'quayside-players.example.com',
    one_liner: 'A community theatre on the old quay, with four shows a year and a youth company.',
    buyer: { label: 'People in town looking for a night out', wants: 'A good show close to home.', worries: 'Booking tickets that are hard to change.', knows: 'new' },
    action: { type: 'buy', label: 'Buy tickets' },
    steps: [{ step: 'Choose a night and seats', takes: 'two minutes' }, { step: 'Tickets by email', takes: 'at once' }],
    email: 'boxoffice@quayside-players.example.com', reply: 'within a day',
    offers: [{ name: 'Shows', one_liner: 'Four shows a year on the old quay.' }, { name: 'Youth company', one_liner: 'Drama for ages 11 to 18, on Saturdays.' }, { name: 'Room hire', one_liner: 'The rehearsal room for groups.' }],
    pricing: 'Ticket prices are with each show.',
    proof: [{ type: 'years_in_business', text: 'On the quay since 1962' }, { type: 'statistic', text: 'Over 9,000 seats sold last year' }],
    keep: 'The photos from past shows.', lose: 'The tiny calendar.',
  }),
  people: [
    {
      who: 'chair', role: 'Chair of the board', decides: true, path: 'paste',
      pictures: ['photo_people'], motion: 'subtle', voice: 'plain',
      style: { oblique: false },
      taste: {
        '/taste/colour/scheme': { like: ['dark'], ok: ['mixed'], hate: [], care: 2 },
        '/taste/colour/saturation': { like: ['vivid'], ok: ['moderate'], hate: ['muted'], care: 2 },
        '/taste/type/heading_class': { like: ['slab'], ok: ['sans_grotesque', 'serif_classic'], hate: ['mono'], care: 2 },
        '/taste/type/heading_case': { like: ['upper'], ok: ['sentence'], care: 2 },
        '/taste/density': { like: ['balanced'], ok: ['airy', 'dense'], care: 1 },
        '/taste/layout/hero': { like: ['split_media'], ok: ['statement'], care: 2 },
        '/taste/layout/grid': { like: ['cards'], ok: ['asymmetric'], care: 1 },
        '/taste/shape/radius': { like: ['small'], ok: ['none', 'medium'], care: 1 },
      },
    },
    {
      who: 'boxoffice', role: 'Box office manager', decides: false, path: 'paste',
      pictures: ['photo_places_things'], motion: 'none', voice: 'businesslike',
      style: { oblique: false },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], hate: ['dark'], care: 2 },
        '/taste/colour/saturation': { like: ['moderate'], ok: ['muted', 'vivid'], care: 1 },
        '/taste/type/heading_class': { like: ['sans_grotesque'], ok: ['sans_humanist'], care: 1 },
        '/taste/density': { like: ['dense'], ok: ['balanced'], hate: ['airy'], care: 2 },
        '/taste/layout/hero': { like: ['statement'], ok: ['split_media'], care: 1 },
        '/taste/layout/grid': { like: ['ruled_columns'], ok: ['single_column'], hate: ['asymmetric'], care: 2 },
        '/section_order': { never: [], high: ['faq'], care: 2 },
      },
    },
    {
      who: 'director', role: 'Artistic director', decides: false, path: 'chat',
      pictures: ['photo_people'], motion: 'expressive', voice: 'plain',
      style: { oblique: true, likes_sites: 2 },
      taste: {
        '/taste/colour/scheme': { like: ['mixed'], ok: ['dark'], hate: ['light'], care: 2 },
        '/taste/colour/saturation': { like: ['vivid'], ok: ['moderate'], hate: ['muted'], care: 2 },
        '/taste/type/heading_class': { like: ['slab'], ok: ['serif_classic'], hate: ['sans_grotesque'], care: 2 },
        '/taste/type/heading_case': { like: ['upper'], ok: [], hate: ['sentence'], care: 2 },
        '/taste/density': { like: ['airy'], ok: ['balanced'], hate: ['dense'], care: 2 },
        '/taste/layout/hero': { like: ['split_media'], ok: [], hate: ['statement'], care: 3 },
        '/taste/layout/grid': { like: ['asymmetric'], ok: ['cards'], care: 1 },
        '/taste/layout/align': { like: ['centre'], ok: ['left'], care: 2 },
        '/taste/shape/radius': { like: ['none'], ok: ['small'], hate: ['pill'], care: 1 },
      },
    },
  ],
  images: { first: picture('quayside-1', colours), second: picture('quayside-2', colours) },
  SITE: site({
    name: 'Quayside Players', origin: 'https://quayside-players.example.com', email: 'boxoffice@quayside-players.example.com',
    description: 'Quayside Players is a community theatre on the old quay, with four shows a year and a youth company.',
    eyebrow: 'Theatre on the old quay', headline: 'A night out *five minutes from home*', lead: 'Four shows a year, a youth company on Saturdays, and a bar that opens an hour before curtain up.',
    picture: 'The stage lit for a show, seen from the back row', picture2: 'Young actors rehearsing in a bright room',
    stats: [{ value: '1962', label: 'On the quay since' }, { value: '9,000+', label: 'Seats sold last year' }],
    proofHeading: 'Why the town comes back', offersLead: 'Shows, a youth company, and a room to hire.',
    method: [{ title: 'Choose a night', text: 'Pick a night and seats in two minutes.' }, { title: 'Get your tickets', text: 'They arrive by email at once.' }],
    faq: [{ q: 'Can I change my tickets?', a: 'Yes, up to a day before the show.' }, { q: 'Is there step-free access?', a: 'Yes, from the quay side.' }],
    ctaHeading: 'See what is on', ctaText: 'Four shows a year, close to home.',
    service: { path: '/youth/', nav: 'Youth company', title: 'Youth company', description: 'Drama for ages 11 to 18 at Quayside Players, on Saturday mornings in term time.', body: 'Saturday mornings in term time.\n\n## What they do\n\nWarm-ups, scenes and one show a year.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes from backstage at the Quayside.', topic: { slug: 'backstage', name: 'Backstage', description: 'Notes from behind the curtain.' }, slug: 'building-the-set', title: 'Building the set', description: 'How a volunteer crew builds a set in three weekends with what is in the store.', body: 'Three weekends and a store full of flats.\n\n## Who builds it\n\nVolunteers, most of them new.' },
    about: 'Quayside Players has put on shows on the old quay since 1962.',
  }),
};
