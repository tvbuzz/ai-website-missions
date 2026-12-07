// The invented client of the journey's old-site test. Everything here is made up: the practice,
// its owner, every answer and every word of its site, old and new. Its addresses end in
// .example or .example.com, which belong to nobody (the brief takes a site's address only on a
// public name, so the old site's is under example.com), and its old site is the invented one the old-site module
// is measured against (old-site/test/fixtures/legacy-site.js), served on this machine.
//
// Pellow Brook Surveyors (invented): a small surveying practice that has had a site for years.
// Its owner names that site in the first answer and leaves out what it already says (the year
// they started, the town, the founder, the phone number), so the review asks about each.

export const OLD_SITE = 'https://www.pellowbrook-surveyors.example.com/';

export const CLIENT = {
  email: 'office@pellowbrook-surveyors.example',
  company: 'Pellow Brook Surveyors',
  tier: 'solo',
};

const turns = [
  ['start_interview', {}, { expect: { state: 'new', question: 1 } }],
  ['answer', { question: 1, said: `Pellow Brook Surveyors, our site is ${OLD_SITE}. Building surveys for homes in Marlwick and the Vale.`, reading: { name: 'Pellow Brook Surveyors', current_site: OLD_SITE, one_liner: 'Building surveys for homes in Marlwick and the Vale.' } }],
  ['answer', { question: 2, said: 'I run the practice.', reading: { role: 'Practice manager', lens: 'commercial' } }],
  ['answer', { question: 3, said: 'People buying an older house. They worry about what the survey will miss.', reading: { buyers: [{ label: 'People buying an older house', wants: 'To know the house before they buy it.', worries: 'What the survey will miss.', knows_the_field: 'new' }] } }],
  ['answer', { question: 4, said: 'Book a survey call. Bookings come to our inbox. We call back and agree a date, within a week. Email office@pellowbrook-surveyors.example.', reading: { primary_action: { type: 'book_call', label: 'Book a survey call' }, lead_delivery: 'email', first_steps: [{ step: 'We call back and agree a date', takes: 'within a week' }], contact: { email: 'office@pellowbrook-surveyors.example' } } }],
  ['answer', { question: 5, said: 'Homebuyer surveys, building surveys and party wall advice. Prices on request.', reading: { offers: [{ name: 'Homebuyer survey', one_liner: 'A survey for a conventional house in reasonable condition.' }, { name: 'Building survey', one_liner: 'A full survey for an older or altered house.' }, { name: 'Party wall advice', one_liner: 'Notices and awards when a neighbour builds.' }], pricing: { published: false, line: 'Prices on request.' } } }],
  ['answer', { question: 6, said: 'Over 4,000 surveys carried out for buyers, owners and housing associations. That can go on.', reading: { proof: [{ type: 'statistic', text: 'Over 4,000 surveys carried out for buyers, owners and housing associations.', may_show: 'yes' }] } }],
  ['answer', { question: 7, said: 'We have a logo. No photos of our own. No brand colours. No articles.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'none_exist' }, articles_feed: 'none', brand_guidelines: 'none' } }, { expect: 'follow_up' }],
  // The one follow-up asks for the practice's pages elsewhere and who writes its articles: none.
  ['answer', { question: 7, said: 'No pages elsewhere, and no articles, so nobody writes them.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'none_exist' }, articles_feed: 'none', brand_guidelines: 'none' } }],
  ['answer', { question: 8, said: 'The library\'s site: plain words, and the opening hours at the top. Their notices on the front page would feel wrong with our name on it.', reading: { sites: [{ name: 'The library\'s site', because: [{ aspect: 'words', note: 'Plain words.' }, { aspect: 'layout', note: 'The opening hours at the top.' }], not_this: 'Their notices on the front page.' }] } }],
  ['answer', { question: 9, said: 'Estate agents\' sites full of banners.', reading: { sites: [{ description: 'Estate agents\' sites full of banners.', because: [{ aspect: 'overall_feel', note: 'Full of banners.' }] }] } }],
  ['answer', { question: 10, said: 'Keep the sample report. Lose the gallery.', reading: { keep: ['The sample report.'], lose: ['The gallery.'] } }],
  ['answer', { question: 11, said: 'Light. Balanced. Moderate colour. Photos of houses. No movement. One sentence first. The sentence I would fight for.', reading: { scheme: 'light', density: 'balanced', saturation: 'moderate', imagery: ['photo_places_things'], motion: 'none', hero: 'statement', fight_for: ['hero'] } }],
  ['answer', { question: 12, said: 'Plain. Modest.', reading: { voice: 'plain', claim: 'modest' } }],
  ['answer', { question: 13, said: 'Must have a way to book a survey call. Never say "cheapest".', reading: { must_haves: [{ text: 'A way to book a survey call.', kind: 'feature' }], must_nots: [], pictures_never: [], words_never: ['cheapest'], walk_away: [] } }],
  ['show_draft_brief'],
  ['finish_my_brief', { confirmed: true, key_messages: ['Building surveys for homes in Marlwick and the Vale.'] }],
  ['intake_status', {}, { expect: { ready: true } }],
];

export const CONVERSATIONS = [{ who: 'owner', turns }];

// The studio's words for the new site. Its origin is the old site's own host: the new site
// takes over the address.
export const WORDS = {
  origin: 'https://www.pellowbrook-surveyors.example.com',
  email: 'office@pellowbrook-surveyors.example',
  updated: '2026-12-07',
  pages: [['homebuyer-survey', 'Homebuyer survey'], ['building-survey', 'Building survey'], ['party-wall-advice', 'Party wall advice']].map(([id, name]) => ({
    path: `/${id}/`, nav: name, template: 'service', title: name,
    description: `${name} from Pellow Brook Surveyors: what it covers, and how to book it.`,
    body: `${name}: what it covers, and how to book it.\n\n## How to book\n\nBook a survey call, and we agree a date.`,
  })),
  article: {
    section: '/articles/', sectionTitle: 'Articles', sectionDescription: 'Advice from Pellow Brook Surveyors on buying an older house.',
    topic: { slug: 'advice', name: 'Advice', description: 'Advice for buyers of older houses.' },
    slug: 'what-a-survey-tells-you', title: 'What a survey tells you', description: 'What a survey tells you about a house, and what it does not.',
    body: 'A survey tells you the condition of the house as the surveyor saw it on the day.\n\n## What it does not\n\nIt does not lift floors.',
  },
  about: { description: 'Who we are: a small surveying practice that knows the houses of the Vale.', body: 'A small practice of surveyors who know the houses of the Vale.' },
  contact: { description: 'Book a survey call with Pellow Brook Surveyors, or ask a question.', body: 'Tell us the address of the house. A few lines are enough.' },
  home: `---
title: Pellow Brook Surveyors
description: Building surveys for homes in Marlwick and the Vale.
updated: 2026-12-07
sections:
  hero:
    eyebrow: Pellow Brook Surveyors
    headline: Know the house before you buy it
    lead: Homebuyer surveys, building surveys and party wall advice.
  offers:
    heading: What we do
  cta_band:
    heading: Book a survey call
    text: Tell us the address and we call back to agree a date.
---
`,
};
