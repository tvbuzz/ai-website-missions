// A firm of solicitors: four people paste their own briefs and disagree on the voice, on how
// boldly to claim, on what a visitor should do, and on the look. Everything here is invented:
// the firm, its town, its people, its clients, the sites they name, every line. Addresses end in
// example.com, which is kept for examples; the telephone number is in a range kept for drama.
//
// Wrenfield Lowe Solicitors (invented): family law, conveyancing and wills in the invented town of
// Hollinsby. A regulated firm needs what an adviser does not: its regulator's details and its
// complaints procedure on every page, its fees for some services, its people and what they are.

export const INTAKE = { label: 'Wrenfield Lowe Solicitors', decider: 'Senior partner' };

const partner = `WEBSITE BRIEF
Wrenfield Lowe Solicitors — from the senior partner, who approves the design

Wrenfield Lowe Solicitors is a firm of solicitors in Hollinsby advising families and homeowners on divorce, children, buying and selling homes, and wills. Our current site is wrenfieldlowe.example.com.

Our clients are local families going through a separation, and people buying or selling a home. They want clear advice and to know what it will cost. They worry about legal fees running out of control. Most have never used a solicitor before.

Visitors should book a free 20-minute first consultation. Enquiries go to our case management system. A second option is to telephone the office on 01632 960 271.

Services: divorce and separation; arrangements for children; residential conveyancing; wills and lasting powers of attorney; probate.

Proof: The firm has practised in Hollinsby since 1978; that may be published. We are authorised and regulated by the Solicitors Regulation Authority, which must be shown.

We have a logo, but no photographs of our own.

The site should be light and quiet, with plenty of space, in our existing navy, #1F3A5F, kept exactly. No movement. Open with one sentence about what we stand for.

Voice: formal and reserved. Claims: modest.

Must have: our SRA regulation details and the complaints procedure on every page; fees for conveyancing and probate, as the regulations require.
Must never: guarantee an outcome; show photographs of couples arguing.`;

const manager = `Practice manager — notes for the website

* Firm: Wrenfield Lowe Solicitors, family law, property and wills in Hollinsby
* Clients want to book an appointment without phoning during working hours.
* The main button should say "Book a free first consultation". Bookings into our case management system.
* What we sell: fixed-fee conveyancing; fixed-fee wills; divorce and separation
* Fees: we publish fixed fees for conveyancing and probate today and must keep doing so
* Office hours: Monday to Friday, 9am to 5.30pm. Must have: office hours and the address on the contact page
* Keep the fee tables from the current site. Lose the old photo of the high street.
* Sites I like: the Pellingham Building Society site (pellingham-bs.example.com) for its clear tables and big type`;

const family = `I'm a family law solicitor at Wrenfield Lowe. People who find us are usually frightened: a marriage has ended, or there is a dispute about the children. They want someone calm who explains things in plain English. They worry about losing contact with their children.

Please make the site plain and friendly, not formal — people are scared enough. Warm photos of our own team, not stock photos. The first thing people see should be one calm sentence.

We have helped over 600 families through separation; please check that figure with the senior partner before it is used.

Never use stock photos of broken wedding rings or crying children. Never say "aggressive".`;

const growth = `### Wrenfield Lowe — website brief (business development)

**Goal:** more conveyancing instructions from estate agents and buyers.
**Audience:** people buying or selling a home in Hollinsby, who want a quick, fixed-price quote and worry about delays in the chain. They know the process well.
**Call to action:** get an instant conveyancing quote.
**Proof:** rated 4.9 out of 5 from 312 client reviews on ReviewHub — fine to show.
**Look:** a dark header and bold colours, with a striking figure up front: the 4.9 out of 5.
**Voice:** confident, with bold claims, like "Hollinsby's leading family law firm".
**Must have:** client reviews on the home page; an online quote calculator.
**Sites I dislike:** law firm sites with walls of small text and no prices.`;

export const PEOPLE = [
  {
    who: 'partner', role: 'Senior partner', text: partner,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Wrenfield Lowe Solicitors', current_site: 'wrenfieldlowe.example.com', one_liner: 'A firm of solicitors in Hollinsby advising families and homeowners on divorce, children, buying and selling homes, and wills.' }, quotes: { name: 'Wrenfield Lowe Solicitors is a firm', current_site: 'Our current site is wrenfieldlowe.example.com', one_liner: 'a firm of solicitors in Hollinsby advising families and homeowners on divorce, children, buying and selling homes, and wills' } },
        { question: 2, reading: { role: 'Senior partner', lens: 'commercial' }, quotes: { role: 'from the senior partner', lens: 'from the senior partner' } },
        { question: 3, reading: { buyers: [{ label: 'Local families going through a separation, and people buying or selling a home', wants: 'Clear advice, and to know what it will cost.', worries: 'Legal fees running out of control.', knows_the_field: 'new' }] }, quotes: { 'buyers.0': 'local families going through a separation, and people buying or selling a home. They want clear advice and to know what it will cost. They worry about legal fees running out of control. Most have never used a solicitor before' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book a free first consultation' }, secondary_actions: [{ type: 'phone_call', label: 'Telephone the office' }], lead_delivery: 'crm' }, quotes: { primary_action: 'Visitors should book a free 20-minute first consultation', 'secondary_actions.0': 'A second option is to telephone the office', lead_delivery: 'Enquiries go to our case management system' } },
        { question: 5, reading: { offers: [{ name: 'Divorce and separation' }, { name: 'Arrangements for children' }, { name: 'Residential conveyancing' }, { name: 'Wills and lasting powers of attorney' }, { name: 'Probate' }] }, quotes: { offers: 'Services: divorce and separation; arrangements for children; residential conveyancing; wills and lasting powers of attorney; probate' } },
        { question: 6, reading: { proof: [{ type: 'years_in_business', text: 'The firm has practised in Hollinsby since 1978', may_show: 'yes' }, { type: 'certification', text: 'Authorised and regulated by the Solicitors Regulation Authority', may_show: 'yes' }] }, quotes: { 'proof.0': 'The firm has practised in Hollinsby since 1978; that may be published', 'proof.1': 'We are authorised and regulated by the Solicitors Regulation Authority, which must be shown' } },
        { question: 7, reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'keep_exact', colours: ['#1F3A5F'], named: ['Our existing navy'] } }, quotes: { logo: 'We have a logo', photos: 'no photographs of our own', brand_colours: 'in our existing navy, #1F3A5F, kept exactly' } },
        { question: 11, reading: { scheme: 'light', density: 'airy', saturation: 'muted', motion: 'none', hero: 'statement' }, quotes: { scheme: 'The site should be light and quiet', density: 'with plenty of space', saturation: 'light and quiet', motion: 'No movement', hero: 'Open with one sentence about what we stand for' } },
        { question: 12, reading: { voice: 'formal', claim: 'modest' }, quotes: { voice: 'Voice: formal and reserved', claim: 'Claims: modest' } },
        { question: 13, reading: { must_haves: [{ text: 'Our SRA regulation details and the complaints procedure on every page', kind: 'legal', scope: 'every_page' }, { text: 'Fees for conveyancing and probate, as the regulations require', kind: 'legal' }], must_nots: [{ text: 'Guarantee an outcome', kind: 'content' }], pictures_never: ['Photographs of couples arguing'] }, quotes: { 'must_haves.0': 'our SRA regulation details and the complaints procedure on every page', 'must_haves.1': 'fees for conveyancing and probate, as the regulations require', 'must_nots.0': 'Must never: guarantee an outcome', pictures_never: 'show photographs of couples arguing' } },
      ],
      key_messages: ['Clear advice, and to know what it will cost'],
    },
  },
  {
    who: 'manager', role: 'Practice manager', text: manager,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Wrenfield Lowe Solicitors', one_liner: 'Family law, property and wills in Hollinsby.' }, quotes: { name: 'Firm: Wrenfield Lowe Solicitors', one_liner: 'family law, property and wills in Hollinsby' } },
        { question: 2, reading: { role: 'Practice manager', lens: 'operations' }, quotes: { role: 'Practice manager — notes', lens: 'Practice manager — notes' } },
        { question: 3, reading: { buyers: [{ label: 'Clients', wants: 'To book an appointment without phoning during working hours.' }] }, quotes: { 'buyers.0': 'Clients want to book an appointment without phoning during working hours' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book a free first consultation' }, lead_delivery: 'crm' }, quotes: { primary_action: 'The main button should say "Book a free first consultation"', lead_delivery: 'Bookings into our case management system' } },
        { question: 5, reading: { offers: [{ name: 'Fixed-fee conveyancing' }, { name: 'Fixed-fee wills' }, { name: 'Divorce and separation' }] }, quotes: { offers: 'What we sell: fixed-fee conveyancing; fixed-fee wills; divorce and separation' } },
        { question: 8, reading: { sites: [{ url: 'pellingham-bs.example.com', name: 'Pellingham Building Society', because: [{ aspect: 'layout', note: 'Its clear tables' }, { aspect: 'typography', note: 'Big type' }] }] }, quotes: { 'sites.0': 'the Pellingham Building Society site (pellingham-bs.example.com) for its clear tables and big type' } },
        { question: 10, reading: { keep: ['The fee tables from the current site'], lose: ['The old photo of the high street'] }, quotes: { 'keep.0': 'Keep the fee tables from the current site', 'lose.0': 'Lose the old photo of the high street' } },
        { question: 13, reading: { must_haves: [{ text: 'Office hours and the address on the contact page', kind: 'content' }, { text: 'Fixed fees for conveyancing and probate', kind: 'legal' }] }, quotes: { 'must_haves.0': 'Must have: office hours and the address on the contact page', 'must_haves.1': 'we publish fixed fees for conveyancing and probate today and must keep doing so' } },
      ],
    },
  },
  {
    who: 'family', role: 'Family law solicitor', text: family,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Wrenfield Lowe' }, quotes: { name: 'solicitor at Wrenfield Lowe' } },
        { question: 2, reading: { role: 'Family law solicitor', lens: 'subject_expert' }, quotes: { role: 'I\'m a family law solicitor', lens: 'I\'m a family law solicitor' } },
        { question: 3, reading: { buyers: [{ label: 'People who find us', wants: 'Someone calm who explains things in plain English.', worries: 'Losing contact with their children.' }] }, quotes: { 'buyers.0': 'People who find us are usually frightened: a marriage has ended, or there is a dispute about the children. They want someone calm who explains things in plain English. They worry about losing contact with their children' } },
        { question: 6, reading: { proof: [{ type: 'statistic', text: 'We have helped over 600 families through separation', may_show: 'confirm_first' }] }, quotes: { 'proof.0': 'We have helped over 600 families through separation; please check that figure with the senior partner before it is used' } },
        { question: 11, reading: { imagery: ['photo_people'], hero: 'statement' }, quotes: { imagery: 'Warm photos of our own team, not stock photos', hero: 'The first thing people see should be one calm sentence' } },
        { question: 12, reading: { voice: 'plain' }, quotes: { voice: 'make the site plain and friendly, not formal' } },
        { question: 13, reading: { pictures_never: ['Stock photos of broken wedding rings or crying children'], words_never: ['aggressive'] }, quotes: { pictures_never: 'Never use stock photos of broken wedding rings or crying children', words_never: 'Never say "aggressive"' } },
      ],
    },
    chat: [
      { question: 1, said: 'Wrenfield Lowe Solicitors. We help families through divorce and separation, and people with wills and buying homes.', reading: { name: 'Wrenfield Lowe Solicitors', one_liner: 'We help families through divorce and separation, and people with wills and buying homes.' } },
      { question: 5, said: 'For me: divorce and separation, and arrangements for children.', reading: { offers: [{ name: 'Divorce and separation' }, { name: 'Arrangements for children' }] } },
    ],
  },
  {
    who: 'growth', role: 'Business development manager', text: growth,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Wrenfield Lowe' }, quotes: { name: 'Wrenfield Lowe — website brief' } },
        { question: 2, reading: { role: 'Business development', lens: 'sales' }, quotes: { role: 'website brief (business development)', lens: 'website brief (business development)' } },
        { question: 3, reading: { buyers: [{ label: 'People buying or selling a home in Hollinsby', wants: 'A quick, fixed-price quote.', worries: 'Delays in the chain.', knows_the_field: 'familiar' }] }, quotes: { 'buyers.0': 'people buying or selling a home in Hollinsby, who want a quick, fixed-price quote and worry about delays in the chain. They know the process well' } },
        { question: 4, reading: { primary_action: { type: 'get_quote', label: 'Get an instant conveyancing quote' } }, quotes: { primary_action: 'get an instant conveyancing quote' } },
        { question: 6, reading: { proof: [{ type: 'testimonial', text: 'Rated 4.9 out of 5 from 312 client reviews on ReviewHub', may_show: 'yes' }] }, quotes: { 'proof.0': 'rated 4.9 out of 5 from 312 client reviews on ReviewHub — fine to show' } },
        { question: 9, reading: { sites: [{ description: 'Law firm sites with walls of small text and no prices', because: [{ aspect: 'density', note: 'Walls of small text' }, { aspect: 'words', note: 'No prices' }] }] }, quotes: { 'sites.0': 'law firm sites with walls of small text and no prices' } },
        { question: 11, reading: { scheme: 'dark', saturation: 'vivid', hero: 'data_led' }, quotes: { scheme: 'a dark header', saturation: 'bold colours', hero: 'a striking figure up front' } },
        { question: 12, reading: { claim: 'bold' }, quotes: { claim: 'confident, with bold claims' } },
        { question: 13, reading: { must_haves: [{ text: 'Client reviews on the home page', kind: 'content', scope: 'home_page' }, { text: 'An online quote calculator', kind: 'feature' }] }, quotes: { 'must_haves.0': 'client reviews on the home page', 'must_haves.1': 'an online quote calculator' } },
      ],
    },
    chat: [
      { question: 1, said: 'Wrenfield Lowe Solicitors: conveyancing, family law and wills in Hollinsby.', reading: { name: 'Wrenfield Lowe Solicitors', one_liner: 'Conveyancing, family law and wills in Hollinsby.' } },
      { question: 5, said: 'Conveyancing, first. Then wills.', reading: { offers: [{ name: 'Conveyancing' }, { name: 'Wills' }] } },
    ],
  },
];

// What the senior partner, who decides, settles on the board.
export const SETTLE = [
  { question: /one thing a visitor should do/, value: 'book_call' },
  // The voice: the recommendation is the family law solicitor's plain words, for clients new to
  // the law. The senior partner overrules it, with a reason in their own words.
  { question: /How formal should the words be/, value: 4, reason: 'We are a firm of solicitors; clients expect us to write as one.' },
  { question: /How personal should the voice be/, value: 2, reason: 'Advice should read the same whoever gives it.' },
  { question: /"We" and "you"/, value: 'third_person', reason: 'The firm is described as the firm, as it always has been.' },
];

// The studio's words, written once the brief is ready. A regulated firm's footer line and
// fees come from the senior partner's and the practice manager's briefs; the SRA number and
// the fees are the team's placeholders, marked to confirm in site.json.
export const SITE = {
  origin: 'https://wrenfieldlowe.example.com',
  email: 'enquiries@wrenfieldlowe.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/family-law/', nav: 'Family law', template: 'service', title: 'Divorce, separation and arrangements for children', description: 'How Wrenfield Lowe Solicitors advises on divorce, separation and arrangements for children, and what the first consultation covers.', body: 'We advise on divorce and separation, on money and property, and on arrangements for children.\n\n## Your first consultation\n\nTwenty minutes, free of charge, to hear what has happened and explain the next step.' },
    { path: '/conveyancing/', nav: 'Conveyancing', template: 'service', title: 'Residential conveyancing', description: 'Buying or selling a home in Hollinsby: how Wrenfield Lowe Solicitors handles residential conveyancing, at a fixed fee.', body: 'We act for buyers and sellers of homes, at a fixed fee agreed before we start.\n\n## What the fee covers\n\nThe legal work from the offer to completion. Searches, registration and taxes are paid on top, at cost.' },
    { path: '/wills-and-probate/', nav: 'Wills and probate', template: 'service', title: 'Wills, lasting powers of attorney and probate', description: 'Wills, lasting powers of attorney and probate at Wrenfield Lowe Solicitors, with fixed fees for wills and probate.', body: 'We draw up wills and lasting powers of attorney, and help families with probate after a death.\n\n## Fees\n\nWills are at a fixed fee. Our probate fees are published on our fees page.' },
    { path: '/fees/', nav: 'Fees', template: 'page', title: 'Our fees', description: 'The fixed fees of Wrenfield Lowe Solicitors for residential conveyancing and probate, and what each fee covers.', body: 'We publish our fees for residential conveyancing and probate, as the regulations require.\n\n## Residential conveyancing\n\nA fixed fee for the legal work, agreed before we start. Searches, registration and taxes are paid on top.\n\n## Probate\n\nA fixed fee for obtaining the grant of probate, agreed before we start.' },
    { path: '/complaints/', template: 'legal', title: 'Complaints procedure', description: 'How to complain to Wrenfield Lowe Solicitors, how we handle a complaint, and how to go to the Legal Ombudsman.', body: 'If you are unhappy with our service, tell the senior partner. We acknowledge a complaint within two working days and reply in full within eight weeks.\n\n## The Legal Ombudsman\n\nIf you are still unhappy, you may take your complaint to the Legal Ombudsman.' },
  ],
  article: {
    section: '/guides/', sectionTitle: 'Guides', sectionDescription: 'Plain guides from Wrenfield Lowe Solicitors on separation, buying a home and making a will.',
    topic: { slug: 'separation', name: 'Separation', description: 'What happens, step by step, when a marriage or partnership ends.' },
    slug: 'first-steps-after-separation', title: 'First steps after a separation', description: 'What to do in the first weeks after a separation, and what can wait until you have advice.',
    body: 'In the first weeks after a separation, keep a note of your finances and of the children\'s routine: what comes in, what goes out, who collects the children and when. A short, dated note made at the time is worth more later than a long one written from memory.\n\n## What can wait\n\nDecisions about the home can usually wait until you have had advice. Moving out, selling or signing anything about the house can change what happens later, so it is worth a conversation first. Our first consultation is free, and it is there for exactly this.',
  },
  about: { description: 'Who advises at Wrenfield Lowe Solicitors, a firm of solicitors in Hollinsby.', body: 'Wrenfield Lowe Solicitors advises families and homeowners in Hollinsby on divorce, children, buying and selling homes, and wills. The firm has practised in Hollinsby since 1978.' },
  contact: { description: 'Book a free first consultation with Wrenfield Lowe Solicitors, or ask a question. We reply within one working day.', body: 'Tell us briefly what has happened and how we can reach you.\n\n## Office hours\n\nMonday to Friday, 9am to 5.30pm.\n\n## Where we are\n\n3 Market Row, Hollinsby. Telephone 01632 960 271.' },
  settings: {
    organization: {
      type: 'LegalService',
      telephone: '01632 960 271',
      address: { street: '3 Market Row', locality: 'Hollinsby', country: 'GB' },
      opening_hours: [{ days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '09:00', closes: '17:30' }],
    },
    notice: 'Wrenfield Lowe Solicitors is authorised and regulated by the Solicitors Regulation Authority.',
    legal: { complaints: '/complaints/' },
  },
  home: `---
title: Wrenfield Lowe Solicitors
description: Solicitors in Hollinsby advising families and homeowners on divorce, children, buying and selling homes, and wills.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Solicitors in Hollinsby
    headline: "Clear advice, and *what it will cost*"
    lead: We advise families and homeowners on divorce, children, buying and selling homes, and wills.
  proof_bar:
    heading: Practising in Hollinsby since 1978
  offers:
    heading: How we can help
  cta_band:
    heading: Talk to us before you decide
    text: Twenty minutes, free of charge, to hear what has happened and explain the next step.
---
`,
};
