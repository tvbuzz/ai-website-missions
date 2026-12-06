// A software product: four people paste their own briefs and disagree on who the site is for,
// on a free trial against a demo, on showing the price of the largest plan, and on the look.
// Everything here is invented: the company, its product, its people, its customers, the sites
// they name, every line. Addresses end in example.com, which is kept for examples.
//
// Rotaquill (invented): staff scheduling software for small restaurants, cafés and shops, sold
// by the month, from a company in the United States. A software product needs what a firm of
// advisers does not: plans and their prices, a free trial, documentation, a changelog.

export const INTAKE = { label: 'Rotaquill', decider: 'Co-founder and CEO' };

const ceo = `# Rotaquill — website brief
*From the co-founder and CEO. I approve the design.*

**What it is:** Rotaquill is staff scheduling software for small restaurants, cafés and shops: build next week's schedule in ten minutes and send it to everyone's phone. Current site: rotaquill.example.com.

**Who it's for:** owners and managers of small restaurants, cafés and shops with 5 to 50 staff. They want the schedule done fast and fewer no-shows. They worry about switching from spreadsheets and losing a week to setup. Most aren't technical.

**What visitors should do:** start a 14-day free trial, no card needed. Secondary: book a demo. Sign-ups go to our CRM.

**What we sell:**
- Rotaquill Starter — free for up to 5 staff
- Rotaquill Team — $4 per staff member a month
- Rotaquill Multi-site — for groups with several locations

**Proof:**
- Used by over 2,000 businesses (fine to publish)
- Rated 4.8 out of 5 on AppGrade from 350 reviews (fine to publish)
- SOC 2 Type II report — confirm with our security lead first

**Assets:** we have a logo and product screenshots. Our teal, #0F766E, kept exactly.

**Look:** light, clean, lots of room. Moderate colour. Screenshots of the product, and a few simple diagrams. A little subtle movement. Lead with a picture of the product beside a few words.

**Voice:** plain and friendly. Claims: confident.

**Liked:** Ledgerbird (ledgerbird.example.com) because the pricing page is clear and the product screenshots do the talking.
**Disliked:** enterprise HR suites with "Contact sales" on every button.

**Must have:** a pricing page with all three plans; documentation; a changelog.
**Never:** "Contact sales" as the only way to see a price; stock photos of people pointing at laptops.`;

const growth = `growth notes for the new rotaquill site (head of growth)

- audience: multi-site restaurant groups with 50 to 500 staff, and their operations directors. they want one view of labor cost across sites, and worry about keeping to predictive scheduling laws. they know the software market well.
- main CTA: book a demo. trials from small cafés don't convert; groups do.
- pricing: never show the Multi-site price on the site.
- look: dark pages, bold colour, and a striking figure first: labor cost down 8%
- proof: our case study with Copperpot Cafés (12 sites), labor cost down 8% in 3 months. need their sign-off before it goes live
- must have: comparison pages against the big three competitors
- motion: lots of animation on the hero, it converts`;

const product = `From the head of product.

Rotaquill builds schedules, swaps shifts and tracks hours for small hospitality teams. The site has to explain the product well: what each feature does, with real screenshots.

Who we build for: shift managers who make the schedule every week. They want fewer last-minute gaps. They worry the app will be too complicated for their staff. They know the job well but aren't technical.

What we sell, feature by feature: the schedule builder; shift swaps; time clock and timesheets; integrations with point-of-sale and payroll.

Must have: a changelog, updated every release, with dates; documentation for every feature; a page for each integration.
Pages should be dense with detail, feature by feature. Screenshots, not illustrations.
On our current site: keep the feature tour, lose the cartoon illustrations.
Never: cartoon illustrations of people.`;

const support = `Hello, support lead here. Two things matter for me:

1. A link to the help center and the status page on every page. People come to the site at 6am when the schedule won't load.
2. No chatbot. We answer by email within one business day, and the site should say so.

Our customers are busy managers who want an answer fast, and worry that nobody will reply.

Voice: plain and friendly, always.

On the current site, lose the "Talk to our AI assistant" pop-up.`;

export const PEOPLE = [
  {
    who: 'ceo', role: 'Co-founder and CEO', text: ceo,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Rotaquill', current_site: 'rotaquill.example.com', one_liner: 'Staff scheduling software for small restaurants, cafés and shops: build next week\'s schedule in ten minutes and send it to everyone\'s phone.' }, quotes: { name: 'Rotaquill is staff scheduling software', current_site: 'Current site: rotaquill.example.com', one_liner: 'staff scheduling software for small restaurants, cafés and shops: build next week\'s schedule in ten minutes and send it to everyone\'s phone' } },
        { question: 2, reading: { role: 'Co-founder and CEO', lens: 'commercial' }, quotes: { role: 'From the co-founder and CEO', lens: 'From the co-founder and CEO' } },
        { question: 3, reading: { buyers: [{ label: 'Owners and managers of small restaurants, cafés and shops with 5 to 50 staff', wants: 'The schedule done fast, and fewer no-shows.', worries: 'Switching from spreadsheets and losing a week to setup.', knows_the_field: 'new' }] }, quotes: { 'buyers.0': 'owners and managers of small restaurants, cafés and shops with 5 to 50 staff. They want the schedule done fast and fewer no-shows. They worry about switching from spreadsheets and losing a week to setup. Most aren\'t technical' } },
        { question: 4, reading: { primary_action: { type: 'request_demo', label: 'Start a 14-day free trial' }, secondary_actions: [{ type: 'request_demo', label: 'Book a demo' }], lead_delivery: 'crm' }, quotes: { primary_action: 'start a 14-day free trial, no card needed', 'secondary_actions.0': 'Secondary: book a demo', lead_delivery: 'Sign-ups go to our CRM' } },
        { question: 5, reading: { offers: [{ name: 'Rotaquill Starter', one_liner: 'Free for up to 5 staff.' }, { name: 'Rotaquill Team', one_liner: '$4 per staff member a month.' }, { name: 'Rotaquill Multi-site', one_liner: 'For groups with several locations.' }] }, quotes: { 'offers.0': 'Rotaquill Starter — free for up to 5 staff', 'offers.1': 'Rotaquill Team — $4 per staff member a month', 'offers.2': 'Rotaquill Multi-site — for groups with several locations' } },
        { question: 6, reading: { proof: [{ type: 'statistic', text: 'Used by over 2,000 businesses', may_show: 'yes' }, { type: 'testimonial', text: 'Rated 4.8 out of 5 on AppGrade from 350 reviews', may_show: 'yes' }, { type: 'certification', text: 'SOC 2 Type II report', may_show: 'confirm_first' }] }, quotes: { 'proof.0': 'Used by over 2,000 businesses (fine to publish)', 'proof.1': 'Rated 4.8 out of 5 on AppGrade from 350 reviews (fine to publish)', 'proof.2': 'SOC 2 Type II report — confirm with our security lead first' } },
        { question: 7, reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#0F766E'], named: ['Our teal'] } }, quotes: { logo: 'we have a logo and product screenshots', photos: 'we have a logo and product screenshots', brand_colours: 'Our teal, #0F766E, kept exactly' } },
        { question: 8, reading: { sites: [{ url: 'ledgerbird.example.com', name: 'Ledgerbird', because: [{ aspect: 'layout', note: 'The pricing page is clear' }, { aspect: 'imagery', note: 'The product screenshots do the talking' }] }] }, quotes: { 'sites.0': 'Ledgerbird (ledgerbird.example.com) because the pricing page is clear and the product screenshots do the talking' } },
        { question: 9, reading: { sites: [{ description: 'Enterprise HR suites', because: [{ aspect: 'words', note: '"Contact sales" on every button' }] }] }, quotes: { 'sites.0': 'enterprise HR suites with "Contact sales" on every button' } },
        { question: 11, reading: { scheme: 'light', density: 'airy', saturation: 'moderate', imagery: ['photo_places_things', 'diagram'], motion: 'subtle', hero: 'split_media' }, quotes: { scheme: 'light, clean, lots of room', density: 'light, clean, lots of room', saturation: 'Moderate colour', imagery: 'Screenshots of the product, and a few simple diagrams', motion: 'A little subtle movement', hero: 'Lead with a picture of the product beside a few words' } },
        { question: 12, reading: { voice: 'plain', claim: 'confident' }, quotes: { voice: 'Voice:** plain and friendly', claim: 'Claims: confident' } },
        { question: 13, reading: { must_haves: [{ text: 'A pricing page with all three plans', kind: 'content' }, { text: 'Documentation', kind: 'content' }, { text: 'A changelog', kind: 'content' }], must_nots: [{ text: '"Contact sales" as the only way to see a price', kind: 'content' }], pictures_never: ['Stock photos of people pointing at laptops'] }, quotes: { 'must_haves.0': 'a pricing page with all three plans', 'must_haves.1': 'all three plans; documentation; a changelog', 'must_haves.2': 'documentation; a changelog', 'must_nots.0': '"Contact sales" as the only way to see a price', pictures_never: 'stock photos of people pointing at laptops' } },
      ],
      key_messages: ['Build next week\'s schedule in ten minutes'],
    },
  },
  {
    who: 'growth', role: 'Head of growth', text: growth,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Rotaquill' }, quotes: { name: 'the new rotaquill site' } },
        { question: 2, reading: { role: 'Head of growth', lens: 'sales' }, quotes: { role: '(head of growth)', lens: 'growth notes for the new rotaquill site' } },
        { question: 3, reading: { buyers: [{ label: 'Multi-site restaurant groups with 50 to 500 staff, and their operations directors', wants: 'One view of labor cost across sites.', worries: 'Keeping to predictive scheduling laws.', knows_the_field: 'specialist' }] }, quotes: { 'buyers.0': 'multi-site restaurant groups with 50 to 500 staff, and their operations directors. they want one view of labor cost across sites, and worry about keeping to predictive scheduling laws. they know the software market well' } },
        { question: 4, reading: { primary_action: { type: 'request_demo', label: 'Book a demo' } }, quotes: { primary_action: 'main CTA: book a demo' } },
        { question: 6, reading: { proof: [{ type: 'case_study', text: 'Copperpot Cafés (12 sites): labor cost down 8% in 3 months', may_show: 'confirm_first' }] }, quotes: { 'proof.0': 'our case study with Copperpot Cafés (12 sites), labor cost down 8% in 3 months. need their sign-off before it goes live' } },
        { question: 11, reading: { scheme: 'dark', saturation: 'vivid', motion: 'expressive', hero: 'data_led' }, quotes: { scheme: 'dark pages', saturation: 'bold colour', motion: 'lots of animation on the hero', hero: 'a striking figure first' } },
        { question: 13, reading: { must_haves: [{ text: 'Comparison pages against the big three competitors', kind: 'content' }], must_nots: [{ text: 'The Multi-site price', kind: 'content' }] }, quotes: { 'must_haves.0': 'comparison pages against the big three competitors', 'must_nots.0': 'never show the Multi-site price on the site' } },
      ],
    },
    chat: [
      { question: 1, said: 'Rotaquill. Scheduling software for restaurant groups and cafés.', reading: { name: 'Rotaquill', one_liner: 'Scheduling software for restaurant groups and cafés.' } },
      { question: 5, said: 'Multi-site is the one that matters. Team for the small ones.', reading: { offers: [{ name: 'Multi-site' }, { name: 'Team' }] } },
    ],
  },
  {
    who: 'product', role: 'Head of product', text: product,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Rotaquill', one_liner: 'Builds schedules, swaps shifts and tracks hours for small hospitality teams.' }, quotes: { name: 'Rotaquill builds schedules', one_liner: 'builds schedules, swaps shifts and tracks hours for small hospitality teams' } },
        { question: 2, reading: { role: 'Head of product', lens: 'subject_expert' }, quotes: { role: 'From the head of product', lens: 'From the head of product' } },
        { question: 3, reading: { buyers: [{ label: 'Shift managers who make the schedule every week', wants: 'Fewer last-minute gaps.', worries: 'The app will be too complicated for their staff.', knows_the_field: 'familiar' }] }, quotes: { 'buyers.0': 'shift managers who make the schedule every week. They want fewer last-minute gaps. They worry the app will be too complicated for their staff. They know the job well' } },
        { question: 5, reading: { offers: [{ name: 'The schedule builder' }, { name: 'Shift swaps' }, { name: 'Time clock and timesheets' }, { name: 'Integrations with point-of-sale and payroll' }] }, quotes: { offers: 'the schedule builder; shift swaps; time clock and timesheets; integrations with point-of-sale and payroll' } },
        { question: 10, reading: { keep: ['The feature tour'], lose: ['The cartoon illustrations'] }, quotes: { 'keep.0': 'keep the feature tour', 'lose.0': 'lose the cartoon illustrations' } },
        { question: 11, reading: { density: 'dense', imagery: ['photo_places_things'] }, quotes: { density: 'Pages should be dense with detail, feature by feature', imagery: 'Screenshots, not illustrations' } },
        { question: 13, reading: { must_haves: [{ text: 'A changelog, updated every release, with dates', kind: 'content' }, { text: 'Documentation for every feature', kind: 'content' }, { text: 'A page for each integration', kind: 'content' }], pictures_never: ['Cartoon illustrations of people'] }, quotes: { 'must_haves.0': 'a changelog, updated every release, with dates', 'must_haves.1': 'documentation for every feature', 'must_haves.2': 'a page for each integration', pictures_never: 'Never: cartoon illustrations of people' } },
      ],
    },
  },
  {
    who: 'support', role: 'Support lead', text: support,
    reading: {
      answers: [
        { question: 2, reading: { role: 'Support lead', lens: 'operations' }, quotes: { role: 'support lead here', lens: 'support lead here' } },
        { question: 3, reading: { buyers: [{ label: 'Busy managers', wants: 'An answer fast.', worries: 'That nobody will reply.' }] }, quotes: { 'buyers.0': 'Our customers are busy managers who want an answer fast, and worry that nobody will reply' } },
        { question: 10, reading: { lose: ['The "Talk to our AI assistant" pop-up'] }, quotes: { 'lose.0': 'lose the "Talk to our AI assistant" pop-up' } },
        { question: 12, reading: { voice: 'plain' }, quotes: { voice: 'Voice: plain and friendly, always' } },
        { question: 13, reading: { must_haves: [{ text: 'A link to the help center and the status page on every page', kind: 'content', scope: 'every_page' }], must_nots: [{ text: 'Chatbot', kind: 'feature' }] }, quotes: { 'must_haves.0': 'A link to the help center and the status page on every page', 'must_nots.0': 'No chatbot' } },
      ],
    },
    // The paste names neither the company nor what it sells: the interview asks.
    chat: [
      { question: 1, said: 'Rotaquill. It does the staff schedule for restaurants and shops.', reading: { name: 'Rotaquill', one_liner: 'It does the staff schedule for restaurants and shops.' } },
      { question: 5, said: 'The scheduling app, and our support, which comes with every plan.', reading: { offers: [{ name: 'The scheduling app' }, { name: 'Our support, which comes with every plan' }] } },
    ],
  },
];

// What the CEO, who decides, settles on the board.
// The board shows neither of the two disagreements a reader sees at once. The trial and the
// demo are one action in the brief's format (request_demo), so "Start a 14-day free trial"
// against "Book a demo" raises no card: the decision-maker's label stands. And "a pricing page
// with all three plans" against "never show the Multi-site price" share no subject in words:
// they stay with the rules in words, for the decision-maker to read. The main buyer is settled
// without the decision-maker: the head of growth, whose field it is, answered it. So nothing is
// left to settle, and the look goes into the directions.
export const SETTLE = [];

// The studio's words, written once the brief is ready.
export const SITE = {
  origin: 'https://rotaquill.example.com',
  email: 'support@rotaquill.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/features/', nav: 'Features', template: 'service', title: 'Features', description: 'What Rotaquill does, feature by feature: the schedule builder, shift swaps, the time clock and timesheets, and integrations.', body: 'Build next week\'s schedule in ten minutes and send it to everyone\'s phone.\n\n## The schedule builder\n\nDrag shifts onto the week; Rotaquill warns you about gaps and overtime.\n\n## Shift swaps\n\nStaff swap shifts in the app, and the manager approves with one tap.\n\n## Time clock and timesheets\n\nStaff clock in on their phone; timesheets are ready for payroll.\n\n## Integrations\n\nRotaquill connects to your point-of-sale and payroll systems: see [the integrations](/integrations/).' },
    { path: '/pricing/', nav: 'Pricing', template: 'page', title: 'Pricing', description: 'Rotaquill\'s three plans: Starter, free for up to 5 staff; Team, $4 per staff member a month; Multi-site, for groups.', body: 'Every plan starts with a 14-day free trial. No card needed.\n\n## Starter\n\nFree for up to 5 staff.\n\n## Team\n\n$4 per staff member a month.\n\n## Multi-site\n\nFor groups with several locations. Book a demo and we will put a plan together with you.' },
    { path: '/docs/', nav: 'Docs', template: 'page', title: 'Documentation', description: 'How to set up Rotaquill and use each feature: the schedule builder, shift swaps, the time clock and integrations.', body: '## Getting started\n\nAdd your staff, set your opening hours, and build your first week.\n\n## Each feature\n\nThe schedule builder, shift swaps, the time clock and timesheets, and [integrations](/integrations/).' },
    { path: '/integrations/', template: 'page', title: 'Integrations', description: 'Connect Rotaquill to your point-of-sale and payroll systems, so hours and sales flow both ways.', body: 'Rotaquill connects to point-of-sale and payroll systems.\n\n## Point of sale\n\nSales by hour help you staff the busy times.\n\n## Payroll\n\nTimesheets go to payroll when the week is approved.' },
  ],
  article: {
    section: '/changelog/', sectionTitle: 'Changelog', sectionDescription: 'What changed in Rotaquill, release by release, with dates.',
    topic: { slug: 'releases', name: 'Releases', description: 'Each release of Rotaquill, what it changed, and what a manager or a member of staff will notice.' },
    slug: 'shift-swaps-with-approval', title: 'Shift swaps now need a manager\'s approval', description: 'Release notes: staff can swap shifts in the app, and a manager approves each swap with one tap.',
    body: 'Staff can now offer a shift to a colleague in the app. Until this release a swap changed the schedule as soon as the colleague accepted it, and managers told us that they found out about a swap only when the wrong person turned up.\n\n## What managers see\n\nEach swap now waits for a manager\'s tap before it changes the schedule. The manager sees who is swapping, which shift, and whether the swap puts either person into overtime.\n\n## What staff see\n\nThe person who offered the shift is told when the manager approves it, and the schedule on both phones changes at the same moment.',
  },
  about: { description: 'Who makes Rotaquill, the staff scheduling software for small restaurants, cafés and shops.', body: 'Rotaquill is staff scheduling software for small restaurants, cafés and shops. We answer support by email within one business day.' },
  contact: { description: 'Start a free trial of Rotaquill, book a demo, or ask our support team a question. We reply within one business day.', body: 'Tell us about your business and how many staff you schedule.' },
  settings: { language: 'en-US', organization: { type: 'OnlineBusiness' } },
  home: `---
title: Rotaquill
description: Staff scheduling software for small restaurants, cafés and shops. Build next week's schedule in ten minutes.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Staff scheduling software
    headline: "Next week's schedule, *in ten minutes*"
    lead: Build the schedule for your restaurant, café or shop and send it to everyone's phone.
  proof_bar:
    heading: Used by small businesses every week
  offers:
    heading: What Rotaquill does
  cta_band:
    heading: Try it on next week's schedule
    text: No card needed. Starter is free for up to 5 staff.
---
`,
};
