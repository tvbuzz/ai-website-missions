// The invented client of the journey's test. Everything here is made up: the workshop, its
// owner, its customers, every answer and every word of its site. Its addresses end in
// .example, which belongs to nobody.
//
// Brackenridge Cycle Workshop (invented): a small bicycle repair workshop with one owner, who
// signs up, gives the brief alone in one conversation with their assistant, and decides.

export const CLIENT = {
  email: 'owner@brackenridge-cycles.example',
  company: 'Brackenridge Cycle Workshop',
  tier: 'solo',
};

// One conversation with the owner's assistant, as the brief interview's tools take it.
const turns = [
  ['start_interview', {}, { expect: { state: 'new', question: 1 } }],
  ['answer', { question: 1, said: 'Brackenridge Cycle Workshop. We fix bicycles properly, and tell you what it will cost before we start.', reading: { name: 'Brackenridge Cycle Workshop', one_liner: 'We fix bicycles properly, and tell you what it will cost before we start.' } }],
  ['answer', { question: 2, said: 'I own the workshop and I do most of the repairs.', reading: { role: 'Owner and head mechanic', lens: 'commercial' } }],
  ['answer', { question: 3, said: 'People who ride to work and need the bike back the same week. They worry about being charged for things they did not ask for. Most know a little about bikes.', reading: { buyers: [{ label: 'People who ride to work', wants: 'Their bike back, working, within the week.', worries: 'Being charged for work they did not ask for.', knows_the_field: 'familiar' }] } }],
  // What a buyer asks first (core 0.13.0): how it starts, how long each step takes, and how to reach the workshop.
  ['answer', { question: 4, said: 'Book a repair online. Or phone us. Bookings come to our inbox. You drop the bike off and we check it and phone you with a price, the same day. Most repairs are done within three days. Email workshop@brackenridge-cycles.example or phone 01632 960 517, we answer the same working day.', reading: { primary_action: { type: 'book_call', label: 'Book a repair' }, secondary_actions: [{ type: 'phone_call', label: 'Phone the workshop' }], lead_delivery: 'email', first_steps: [{ step: 'You drop the bike off, and we check it and phone you with a price', takes: 'the same day' }, { step: 'The repair', takes: 'within three days' }], contact: { email: 'workshop@brackenridge-cycles.example', phone: '01632 960 517', reply_time: 'the same working day' } } }],
  ['answer', { question: 5, said: 'A full service, and puncture and brake repairs while you wait. A full service is 65 pounds, a puncture repair 12 pounds.', reading: { offers: [{ name: 'Full service', one_liner: 'The whole bike checked, adjusted and cleaned, with a price agreed first.' }, { name: 'Repairs while you wait', one_liner: 'Punctures and brakes fixed in under an hour.' }], pricing: { published: true, line: 'A full service is 65 pounds; a puncture repair is 12 pounds.' } } }],
  ['answer', { question: 6, said: 'We have fixed bikes in this town for twelve years. That can go on the site.', reading: { proof: [{ type: 'years_in_business', text: 'We have fixed bikes in this town for twelve years', may_show: 'yes' }] } }],
  ['answer', { question: 7, said: 'We have a logo and our own photos of the workshop. Our orange, keep it exactly, it is #A3421A. No articles.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#A3421A'] }, articles_feed: 'none', brand_guidelines: 'none' } }, { expect: 'follow_up' }],
  // The one follow-up asks for the workshop's pages elsewhere and who writes its articles: none.
  ['answer', { question: 7, said: 'No pages elsewhere, and no articles, so nobody writes them.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#A3421A'] }, articles_feed: 'none', brand_guidelines: 'none' } }],
  ['answer', { question: 8, said: 'The bakery on our street: real photos of the bread being made, and the opening hours right at the top. With our name on it, their bread prices on the front page would feel wrong.', reading: { sites: [{ name: 'The bakery on our street', because: [{ aspect: 'imagery', note: 'Real photos of the bread being made.' }, { aspect: 'layout', note: 'The opening hours right at the top.' }], not_this: 'Their bread prices on the front page.' }] } }],
  ['answer', { question: 9, said: 'Big chain shop sites with sale banners everywhere.', reading: { sites: [{ description: 'Big chain shop sites with sale banners everywhere.', because: [{ aspect: 'overall_feel', note: 'Sale banners everywhere.' }] }] } }],
  ['answer', { question: 10, said: 'Keep the opening hours. Lose the stock photo of a racing cyclist.', reading: { keep: ['The opening hours.'], lose: ['The stock photo of a racing cyclist.'] } }],
  ['answer', { question: 11, said: 'Light. Balanced. Moderate colour. Photos of the workshop. A little movement. A photo with a few words beside it. The real photos I would fight for.', reading: { scheme: 'light', density: 'balanced', saturation: 'moderate', imagery: ['photo_places_things'], motion: 'subtle', hero: 'split_media', fight_for: ['imagery'] } }],
  ['answer', { question: 12, said: 'Plain and friendly. Modest.', reading: { voice: 'plain', claim: 'modest' } }],
  ['answer', { question: 13, said: 'Must have a way to book a repair. Never say "cheapest".', reading: { must_haves: [{ text: 'A way to book a repair.', kind: 'feature' }], must_nots: [], pictures_never: [], words_never: ['cheapest'], walk_away: [] } }],
  ['show_draft_brief'],
  ['finish_my_brief', { confirmed: true, key_messages: ['We fix bicycles properly, and tell you what it will cost before we start.'] }],
  ['intake_status', {}, { expect: { ready: true } }],
];

export const CONVERSATIONS = [{ who: 'owner', turns }];

// The studio's words for the site: what a writer would hand in once the brief is ready.
export const WORDS = {
  origin: 'https://brackenridge-cycles.example',
  email: 'workshop@brackenridge-cycles.example',
  updated: '2026-12-07',
  pages: [
    { path: '/full-service/', nav: 'Full service', template: 'service', title: 'Full service', description: 'What a full service at Brackenridge Cycle Workshop covers, how long it takes, and how the price is agreed first.', body: 'We check, adjust and clean the whole bike, and write down the price before we start.\n\n## What you get back\n\nA bike that works, and a note of what we did.' },
  ],
  article: {
    section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes from the workshop on keeping a bike running.',
    topic: { slug: 'upkeep', name: 'Upkeep', description: 'Small things that keep a bike running between services.' },
    slug: 'check-your-brakes', title: 'Check your brakes in a minute', description: 'A one-minute check of a bicycle\'s brakes before a ride, and what to look for.',
    body: 'Squeeze each lever. It should stop well before it touches the bar.\n\n## What to look for\n\nPads worn to the line need changing.',
  },
  about: { description: 'Who fixes the bikes at Brackenridge Cycle Workshop, and how the workshop works.', body: 'Brackenridge Cycle Workshop is a small repair workshop. Every bike gets a written price before any work.' },
  contact: { description: 'Book a repair at Brackenridge Cycle Workshop, or ask a question. We reply within two working days.', body: 'Tell us what is wrong with the bike. A few lines are enough.' },
  home: `---
title: Brackenridge Cycle Workshop
description: Bicycle repairs and services, with a written price before any work.
updated: 2026-12-07
sections:
  hero:
    eyebrow: Bicycle repairs
    headline: "Your bike, fixed properly"
    lead: We fix bicycles properly, and tell you what it will cost before we start.
  proof_bar:
    heading: How we work
  offers:
    heading: What we do
  cta_band:
    heading: Book a repair
    text: Tell us what is wrong. We write down the price before we start.
---
`,
};
