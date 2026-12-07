// Three people at an invented software firm who partly disagree: the founder, who decides and
// weighs what the others say; a designer who pastes a brief full of images rather than design
// words; and a sales lead who ticks "one idea with room" but describes a site packed with
// detail, and would walk away over a figure on the first screen. Everything here is invented.
import { facts, site, picture } from './common.js';

const colours = ['#f4f1ff', '#5b3df5', '#ff7a45'];

export const PANEL = {
  id: 'brightwake',
  company: 'Brightwake',
  business: 'Software for tradespeople, three people',
  decider_style: 'team',
  facts: facts({
    name: 'Brightwake', site: 'brightwake.example.com',
    one_liner: 'Brightwake sends a plumber\'s invoices from their phone before they leave the job.',
    buyer: { label: 'Plumbers and electricians who work alone', wants: 'Invoices sent the same day.', worries: 'Learning another app.', knows: 'familiar' },
    action: { type: 'request_demo', label: 'Start a free trial' },
    steps: [{ step: 'A trial on your phone', takes: 'two minutes to set up' }, { step: 'Your first invoice sent', takes: 'the same day' }],
    email: 'hello@brightwake.example.com', reply: 'within a working day',
    offers: [{ name: 'Invoices from the phone', one_liner: 'An invoice from the job, sent before you drive off.' }, { name: 'Reminders', one_liner: 'A polite nudge when a bill is late.' }, { name: 'Accounts export', one_liner: 'Everything your bookkeeper needs, once a month.' }],
    pricing: 'Plans are monthly, shown on the pricing page.',
    proof: [{ type: 'statistic', text: 'Invoices paid nine days sooner on average' }, { type: 'statistic', text: 'Used by 3,400 tradespeople' }],
    keep: 'The two-minute video.', lose: 'The cartoon mascot.',
  }),
  people: [
    {
      who: 'founder', role: 'Founder and managing director', decides: true, path: 'chat',
      pictures: ['photo_people'], motion: 'subtle', voice: 'plain',
      style: { oblique: false },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], hate: [], care: 2 },
        '/taste/colour/saturation': { like: ['moderate'], ok: ['vivid'], hate: ['muted'], care: 1 },
        '/taste/type/heading_class': { like: ['sans_geometric'], ok: ['sans_grotesque', 'sans_humanist'], hate: ['serif_classic'], care: 2 },
        '/taste/type/heading_weight': { like: [800], ok: [700, 900], hate: [300], care: 1 },
        '/taste/density': { like: ['balanced'], ok: ['airy', 'dense'], care: 2 },
        '/taste/layout/hero': { like: ['data_led'], ok: ['statement', 'split_media'], care: 2 },
        '/taste/layout/grid': { like: ['cards'], ok: ['asymmetric'], hate: [], care: 2 },
        '/taste/shape/radius': { like: ['pill'], ok: ['medium', 'small'], hate: ['none'], care: 1 },
        '/taste/tone/assertiveness': { like: [4], care: 1 },
        '/section_order': { never: [], high: ['results'], care: 2 },
      },
    },
    {
      who: 'designer', role: 'Product designer', decides: false, path: 'paste',
      pictures: ['illustration'], motion: 'expressive', voice: 'plain',
      style: { oblique: true, likes_sites: 2 },
      taste: {
        '/taste/colour/scheme': { like: ['dark'], ok: ['mixed'], hate: ['light'], care: 3 },
        '/taste/colour/saturation': { like: ['vivid'], ok: ['moderate'], hate: ['muted'], care: 2 },
        '/taste/type/heading_class': { like: ['sans_geometric'], ok: ['sans_grotesque'], hate: ['serif_classic', 'slab'], care: 3 },
        '/taste/type/heading_case': { like: ['upper'], ok: ['sentence'], hate: ['title'], care: 2 },
        '/taste/type/heading_weight': { like: [900], ok: [800], care: 1 },
        '/taste/density': { like: ['airy'], ok: ['balanced'], hate: ['dense'], care: 2 },
        '/taste/layout/hero': { like: ['statement'], ok: ['split_media'], care: 1 },
        '/taste/layout/grid': { like: ['asymmetric'], ok: ['cards'], hate: ['ruled_columns'], care: 2 },
        '/taste/layout/align': { like: ['centre'], ok: ['left'], care: 1 },
        '/taste/shape/radius': { like: ['pill'], ok: ['medium'], hate: ['none'], care: 2 },
        '/taste/tone/assertiveness': { like: [5], care: 1 },
      },
    },
    {
      who: 'sales', role: 'Head of sales', decides: false, path: 'chat',
      pictures: ['data_visualisation'], motion: 'none', voice: 'businesslike',
      style: { oblique: false, says: { density: 'airy' } },
      taste: {
        '/taste/colour/scheme': { like: ['light'], ok: ['mixed'], care: 1 },
        '/taste/colour/saturation': { like: ['moderate'], ok: ['vivid', 'muted'], care: 1 },
        '/taste/type/heading_class': { like: ['sans_grotesque'], ok: ['sans_geometric', 'sans_humanist'], care: 1 },
        '/taste/density': { like: ['dense'], ok: ['balanced'], hate: ['airy'], care: 2 },
        '/taste/layout/hero': { like: ['data_led'], ok: ['proof_led'], hate: ['editorial_lead'], care: 3 },
        '/taste/layout/grid': { like: ['ruled_columns'], ok: ['cards', 'single_column'], care: 2 },
        '/taste/tone/assertiveness': { like: [5], care: 1 },
        '/section_order': { never: ['faq'], high: ['results'], care: 2 },
      },
    },
  ],
  images: { first: picture('brightwake-1', colours), second: picture('brightwake-2', colours) },
  SITE: site({
    name: 'Brightwake', origin: 'https://brightwake.example.com', email: 'hello@brightwake.example.com',
    description: 'Brightwake sends a plumber\'s or electrician\'s invoices from their phone before they leave the job.',
    eyebrow: 'Invoices for tradespeople', headline: 'Invoice *before you leave the job*', lead: 'Brightwake turns the job on your phone into an invoice, and sends it while you pack the van.',
    picture: 'A phone showing an invoice beside a toolbox', picture2: 'A van with its doors open on a street',
    stats: [{ value: '9 days', label: 'Sooner, on average, that invoices are paid' }, { value: '3,400', label: 'Tradespeople using Brightwake' }],
    proofHeading: 'Trusted on the job', offersLead: 'One app, three jobs off your evening.',
    method: [{ title: 'Finish the job', text: 'Tick what you did and the parts you used.' }, { title: 'Send', text: 'The invoice goes to the customer before you drive off.' }],
    faq: [{ q: 'Does it work without signal?', a: 'Yes. It sends the invoice when the phone is back online.' }, { q: 'Can my bookkeeper see it?', a: 'Yes, with an export once a month.' }],
    ctaHeading: 'Try it on your next job', ctaText: 'Two minutes to set up, on the phone you have.',
    service: { path: '/invoices/', nav: 'Invoices', title: 'Invoices from the phone', description: 'How Brightwake turns a job into an invoice on a tradesperson\'s phone, before they leave.', body: 'Tick the work and the parts, and send.\n\n## What the customer gets\n\nA clear invoice with a link to pay.' },
    article: { section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes on getting paid for trade work.', topic: { slug: 'getting-paid', name: 'Getting paid', description: 'Notes on invoices and late payers.' }, slug: 'same-day-invoices', title: 'Why same-day invoices get paid', description: 'An invoice sent the same day is paid sooner than one sent at the weekend.', body: 'The job is fresh in the customer\'s mind.\n\n## What to do\n\nSend it before you leave.' },
    about: 'Brightwake was started by an electrician who did his invoices at midnight.',
  }),
};
