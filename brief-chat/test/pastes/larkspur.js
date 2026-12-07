// One person pastes a brief that an assistant wrote with them, then answers in the chat only what
// it left open. Everything here is invented: the workshop, its owner, its customers, every line.
//
// Larkspur Joinery (invented): a workshop that makes fitted kitchens and built-in furniture.
// The brief is in the shape a general assistant tends to give: headings in bold, short lines.

export const INTAKE = { label: 'Larkspur Joinery', decider: 'Owner' };

export const TEXT = `# Website brief – Larkspur Joinery

**About us:** Larkspur Joinery makes fitted kitchens and built-in furniture to order, in our own workshop. Our current site is larkspurjoinery.example.com.

**Who I am:** I'm the owner and lead joiner, and I sign off the design.

**Who we need to win over:** Homeowners planning a new kitchen, who want furniture that is built to last and fits the room exactly. They worry about the cost running over and about mess in the house. Most of them are new to bespoke joinery.

**What visitors should do:** Book a home visit. Enquiries should go to our email inbox.

**Once someone gets in touch:** We come to the house to measure, about an hour. Then we send a drawing and a fixed price within a week. Email workshop@larkspur-joinery.example.com or phone 01632 960 314; we reply within two working days.

**Prices:** Every kitchen is priced after the home visit, and the home visit is free.

**What we sell:**
1. Fitted kitchens
2. Built-in wardrobes
3. Alcove shelving and window seats

**Proof:** We have been making furniture for 18 years — fine to show. Around 240 kitchens fitted since 2008, but please check that figure with me before it goes up.

**What we have:** We have a logo. We have our own photos of finished kitchens. Keep our brand colour exactly: #3B5B4A, a deep green.

**Sites I like:** Slow-living magazine sites — I like the big photographs and the calm, airy pages. I wouldn't want it to look like a lifestyle magazine, though; we make things.

**Sites I don't like:** Big kitchen showroom chains — pop-ups, discount banners and stock photos everywhere.

**Look and feel:** A light page, with lots of room around each idea. Quiet, natural colours. Photos of our work above all. No animations.

**Must have:** a gallery of finished kitchens; our address and opening hours on every page.
**Must never have:** stock photos; the word "luxury".`;

// What a reader (a model, or the person's own assistant) hands back for TEXT.
export const READING = {
  answers: [
    { question: 1, reading: { name: 'Larkspur Joinery', current_site: 'larkspurjoinery.example.com', one_liner: 'Makes fitted kitchens and built-in furniture to order, in our own workshop.' }, quotes: { name: 'Larkspur Joinery makes fitted kitchens', one_liner: 'makes fitted kitchens and built-in furniture to order, in our own workshop' } },
    { question: 2, reading: { role: 'Owner and lead joiner', lens: 'commercial' }, quotes: { role: 'I\'m the owner and lead joiner', lens: 'I\'m the owner and lead joiner' } },
    { question: 3, reading: { buyers: [{ label: 'Homeowners planning a new kitchen', wants: 'Furniture that is built to last and fits the room exactly.', worries: 'The cost running over, and mess in the house.', knows_the_field: 'new' }] }, quotes: { 'buyers.0': 'Homeowners planning a new kitchen, who want furniture that is built to last and fits the room exactly. They worry about the cost running over and about mess in the house. Most of them are new to bespoke joinery.' } },
    { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book a home visit' }, lead_delivery: 'email', first_steps: [{ step: 'We come to the house to measure', takes: 'about an hour' }, { step: 'We send a drawing and a fixed price', takes: 'within a week' }], contact: { email: 'workshop@larkspur-joinery.example.com', phone: '01632 960 314', reply_time: 'within two working days' } }, quotes: { primary_action: 'Book a home visit', lead_delivery: 'Enquiries should go to our email inbox', 'first_steps.0': 'We come to the house to measure, about an hour', 'first_steps.1': 'we send a drawing and a fixed price within a week', contact: 'Email workshop@larkspur-joinery.example.com or phone 01632 960 314; we reply within two working days' } },
    { question: 5, reading: { offers: [{ name: 'Fitted kitchens' }, { name: 'Built-in wardrobes' }, { name: 'Alcove shelving and window seats' }], pricing: { published: false, line: 'Every kitchen is priced after the home visit', free_first: 'The home visit is free' } }, quotes: { 'offers.0': 'Fitted kitchens', 'offers.1': 'Built-in wardrobes', 'offers.2': 'Alcove shelving and window seats', pricing: 'Every kitchen is priced after the home visit, and the home visit is free' } },
    { question: 6, reading: { proof: [{ type: 'years_in_business', text: 'Making furniture for 18 years', may_show: 'yes' }, { type: 'statistic', text: 'Around 240 kitchens fitted since 2008', may_show: 'confirm_first' }] }, quotes: { 'proof.0': 'We have been making furniture for 18 years — fine to show', 'proof.1': 'Around 240 kitchens fitted since 2008, but please check that figure with me before it goes up' } },
    { question: 7, reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#3B5B4A'], named: ['a deep green'] } }, quotes: { logo: 'We have a logo', photos: 'We have our own photos of finished kitchens', brand_colours: 'Keep our brand colour exactly: #3B5B4A, a deep green' } },
    { question: 8, reading: { sites: [{ description: 'Slow-living magazine sites', because: [{ aspect: 'imagery', note: 'The big photographs' }, { aspect: 'density', note: 'The calm, airy pages' }], not_this: 'I wouldn\'t want it to look like a lifestyle magazine; we make things.' }] }, quotes: { 'sites.0': 'Slow-living magazine sites — I like the big photographs and the calm, airy pages', 'sites.0.not_this': 'I wouldn\'t want it to look like a lifestyle magazine, though; we make things' } },
    { question: 9, reading: { sites: [{ description: 'Big kitchen showroom chains', because: [{ aspect: 'overall_feel', note: 'Pop-ups, discount banners and stock photos everywhere' }] }] }, quotes: { 'sites.0': 'Big kitchen showroom chains — pop-ups, discount banners and stock photos everywhere' } },
    { question: 11, reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['photo_places_things'], motion: 'none' }, quotes: { scheme: 'A light page', density: 'with lots of room around each idea', saturation: 'Quiet, natural colours', imagery: 'Photos of our work above all', motion: 'No animations' } },
    { question: 13, reading: { must_haves: [{ text: 'A gallery of finished kitchens', kind: 'content' }, { text: 'Our address and opening hours on every page', kind: 'content', scope: 'every_page' }], pictures_never: ['Stock photos'], words_never: ['luxury'] }, quotes: { 'must_haves.0': 'a gallery of finished kitchens', 'must_haves.1': 'our address and opening hours on every page', pictures_never: 'Must never have: stock photos', words_never: 'the word "luxury"' } },
  ],
  key_messages: [],
};

// The chat afterwards: only what the paste left open, each a question the chat already asks.
export const CHAT = [
  // Question 7: the brief said nothing about articles.
  { question: 7, said: 'No, we don\'t publish articles anywhere.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#3B5B4A'], named: ['a deep green'] }, articles_feed: 'none' } },
  { question: 10, said: 'Keep the photos of the workshop. Lose the long list of prices.', reading: { keep: ['The photos of the workshop'], lose: ['The long list of prices'] } },
  { question: 11, said: 'A picture beside a few words. I\'d fight for the photos.', reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['photo_places_things'], motion: 'none', hero: 'split_media', fight_for: ['imagery'] } },
  { question: 12, said: 'The plain and friendly one. And modest, let the work speak.', reading: { voice: 'plain', claim: 'modest' } },
  { question: 13, said: 'The gallery. I\'d walk away without it.', reading: { must_haves: [{ text: 'A gallery of finished kitchens', kind: 'content' }, { text: 'Our address and opening hours on every page', kind: 'content', scope: 'every_page' }], pictures_never: ['Stock photos'], words_never: ['luxury'], walk_away: ['m1'] } },
];

export const SITE = {
  origin: 'https://larkspur-joinery.example.com',
  email: 'workshop@larkspur-joinery.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/kitchens/', nav: 'Kitchens', template: 'service', title: 'Fitted kitchens', description: 'How Larkspur Joinery designs, makes and fits a kitchen, from the first home visit to the last shelf.', body: 'We measure the room, draw the kitchen with you, and make every cupboard in our own workshop.\n\n## What happens first\n\nA home visit, to measure and to listen.' },
  ],
  article: {
    section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes from the workshop on timber, finishes and fitting.',
    topic: { slug: 'timber', name: 'Timber', description: 'Notes on the woods we use, and why.' },
    slug: 'why-oak', title: 'Why we build in oak', description: 'What oak does well in a kitchen, and where we use something else.',
    body: 'Oak is hard, stable and takes a finish well.\n\n## Where we use something else\n\nInside cupboards, birch plywood is lighter and just as strong.',
  },
  about: { description: 'Who makes the furniture at Larkspur Joinery, and where.', body: 'Larkspur Joinery is a small workshop. The owner draws and makes every piece.' },
  contact: { description: 'Book a home visit with Larkspur Joinery, or ask a question. We reply within two working days.', body: 'Tell us about the room and what you need from it.' },
  home: `---
title: Larkspur Joinery
description: Fitted kitchens and built-in furniture, made to order in our own workshop.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Fitted kitchens, made to order
    headline: "Furniture built to last, *made to fit*"
    lead: We make fitted kitchens and built-in furniture in our own workshop, for the room you have.
  proof_bar:
    heading: Why people trust us
  offers:
    heading: What we make
  cta_band:
    heading: Book a home visit
    text: We come to measure and to listen. There is no charge for the visit.
---
`,
};
