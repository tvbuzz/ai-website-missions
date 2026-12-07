// Four people at an invented dental practice: the practice owner, who decides by their own eye;
// a hygienist who doesn't mind most things; a receptionist who pastes a brief; and a marketing
// lead who talks in pictures. They agree on a light page and differ on the type, the corners,
// the lists and the first screen. Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#eef6f6', '#2f8f8a', '#f2c14e'];

export const PANEL = {
  id: 'carrow-dental',
  company: 'Carrow Dental',
  business: 'Dental practice, four people',
  decider_style: 'own',
  facts: facts({
    name: 'Carrow Dental', site: 'carrow-dental.example.com',
    one_liner: 'A family dental practice in Carrow that sees nervous patients without a rush.',
    buyer: { label: 'Families and nervous adults in Carrow', wants: 'A dentist who explains and does not hurry.', worries: 'Pain, and the cost of treatment.', knows: 'new' },
    action: { type: 'book_call', label: 'Book an appointment' },
    steps: [{ step: 'A first appointment to look and talk', takes: 'forty minutes' }, { step: 'A written plan with costs', takes: 'the same day' }],
    email: 'reception@carrow-dental.example.com', reply: 'the same working day',
    offers: [{ name: 'Check-ups', one_liner: 'A look, a clean and a plan.' }, { name: 'Treatment for nervous patients', one_liner: 'Slow appointments, explained step by step.' }, { name: 'Children\'s dentistry', one_liner: 'First visits made easy.' }],
    pricing: 'Our fees are on the fees page.',
    proof: [{ type: 'years_in_business', text: 'Caring for Carrow families for twenty years' }, { type: 'statistic', text: 'Over 4,000 patients on our list' }],
    keep: 'The photos of the surgery.', lose: 'The long list of treatments.',
  }),
  people: [
    {
      who: 'owner', role: 'Practice owner and dentist', decides: true, path: 'chat',
      pictures: ['photo_places_things'], motion: 'none', voice: 'plain',
      style: { oblique: false },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: [], hate: ['dark'], care: 3 },
        '/taste/colour/saturation': { like: ['muted'], ok: ['moderate'], hate: ['vivid'], care: 2 },
        '/taste/type/heading_class': { like: ['sans_humanist'], ok: ['sans_grotesque', 'serif_classic'], hate: ['mono', 'slab'], care: 2 },
        '/taste/density': { like: ['airy'], ok: ['balanced'], hate: ['dense'], care: 2 },
        '/taste/layout/hero': { like: ['split_media'], ok: ['statement'], hate: ['data_led'], care: 2 },
        '/taste/layout/grid': { like: ['cards'], ok: ['single_column'], hate: [], care: 1 },
        '/taste/shape/radius': { like: ['medium'], ok: ['small', 'pill'], hate: ['none'], care: 2 },
        '/taste/tone/assertiveness': { like: [2], care: 1 },
      },
    },
    {
      who: 'hygienist', role: 'Hygienist', decides: false, path: 'chat',
      pictures: 'dont_mind', motion: 'dont_mind', voice: 'plain',
      style: { oblique: false, dont_mind: ['scheme', 'density', 'saturation', 'hero'] },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed', 'dark'], care: 1 },
        '/taste/colour/saturation': { like: ['moderate'], ok: ['muted', 'vivid'], care: 1 },
        '/taste/shape/radius': { like: ['pill'], ok: ['medium'], hate: ['none'], care: 2 },
        '/taste/layout/grid': { like: ['cards'], ok: ['single_column'], hate: ['ruled_columns'], care: 2 },
      },
    },
    {
      who: 'reception', role: 'Head receptionist', decides: false, path: 'paste',
      pictures: ['photo_people'], motion: 'none', voice: 'plain',
      style: { oblique: false },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], hate: ['dark'], care: 2 },
        '/taste/colour/saturation': { like: ['moderate'], ok: ['muted'], care: 1 },
        '/taste/type/heading_class': { like: ['sans_grotesque'], ok: ['sans_humanist', 'sans_geometric'], hate: ['serif_modern'], care: 1 },
        '/taste/density': { like: ['balanced'], ok: ['airy', 'dense'], care: 1 },
        '/taste/layout/hero': { like: ['proof_led'], ok: ['statement', 'split_media'], care: 2 },
        '/taste/layout/grid': { like: ['single_column'], ok: ['cards'], care: 1 },
        '/section_order': { never: [], high: ['faq'], care: 2 },
      },
    },
    {
      who: 'marketing', role: 'Marketing lead', decides: false, path: 'chat',
      pictures: ['photo_people', 'photo_places_things'], motion: 'subtle', voice: 'plain',
      style: { oblique: 'some', likes_sites: 2 },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], care: 2 },
        '/taste/colour/saturation': { like: ['vivid'], ok: ['moderate'], hate: ['muted'], care: 2 },
        '/taste/type/heading_class': { like: ['sans_geometric'], ok: ['sans_humanist'], hate: ['serif_classic'], care: 2 },
        '/taste/type/heading_weight': { like: [800], ok: [700], hate: [300, 400], care: 1 },
        '/taste/density': { like: ['airy'], ok: ['balanced'], care: 1 },
        '/taste/layout/hero': { like: ['split_media'], ok: ['proof_led'], care: 2 },
        '/taste/layout/grid': { like: ['asymmetric'], ok: ['cards'], hate: ['single_column'], care: 1 },
        '/taste/layout/align': { like: ['centre'], ok: ['left'], care: 1 },
        '/taste/shape/radius': { like: ['pill'], ok: ['medium'], hate: ['none'], care: 2 },
        '/section_order': { never: [], high: ['proof_bar'], care: 1 },
      },
    },
  ],
  images: { first: picture('carrow-1', colours), second: picture('carrow-2', colours) },
  SITE: site({
    name: 'Carrow Dental', origin: 'https://carrow-dental.example.com', email: 'reception@carrow-dental.example.com',
    description: 'A family dental practice in Carrow that sees nervous patients slowly, with every step explained.',
    eyebrow: 'Family dentist in Carrow', headline: 'A dentist who *takes the time*', lead: 'We see families and nervous adults, explain each step, and never hurry an appointment.',
    picture: 'The calm waiting room with a window onto the garden', picture2: 'A dentist showing a patient a model of a tooth',
    stats: [{ value: '20 years', label: 'Caring for Carrow families' }, { value: '4,000+', label: 'Patients on our list' }],
    proofHeading: 'Why patients stay with us', offersLead: 'Three ways we look after you.',
    method: [{ title: 'Talk first', text: 'A first appointment to look and talk, with no treatment.' }, { title: 'A written plan', text: 'What we suggest and what it costs, the same day.' }],
    faq: [{ q: 'I am nervous. Can you help?', a: 'Yes. Tell us when you book, and we will go slowly.' }, { q: 'Do you see children?', a: 'Yes, from their first tooth.' }],
    ctaHeading: 'Book a first appointment', ctaText: 'Forty minutes to look and talk, with no treatment.',
    service: { path: '/nervous-patients/', nav: 'Nervous patients', title: 'Treatment for nervous patients', description: 'How Carrow Dental sees nervous patients: slow appointments, explained at every step.', body: 'We go at your pace.\n\n## What happens\n\nWe explain each step before we take it.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes from the practice on looking after your teeth.', topic: { slug: 'children', name: 'Children', description: 'Notes on children\'s teeth.' }, slug: 'first-visit', title: 'A child\'s first visit', description: 'What happens at a child\'s first visit to the dentist, and how to prepare them.', body: 'Bring them along to your own check-up first.\n\n## On the day\n\nWe count teeth and say well done.' },
    about: 'Carrow Dental has cared for families in Carrow for twenty years.',
  }),
};
