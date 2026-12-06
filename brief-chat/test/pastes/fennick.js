// A restaurant and bakery: four people paste their own briefs and disagree on the look, on who
// the site is for, and on whether bread can be ordered online. Everything here is invented: the
// restaurant, its town, its people, its guests, the sites they name, every line. Addresses end
// in example.com, which is kept for examples; the telephone number is in a range kept for drama.
//
// Fennick & Rye (invented): a neighbourhood restaurant with a bakery counter, on Quay Street in
// the invented town of Harrowmere. Each person's own assistant reads their paste (the assistant
// path of paste_my_brief): READINGS below are what it would hand back. A restaurant needs what a
// firm of advisers does not: opening hours, a menu, allergens, a place on a map, a table booked.

export const INTAKE = { label: 'Fennick & Rye', decider: 'Owner and head chef' };

const owner = `Website brief — Fennick & Rye (from the owner and head chef; I sign off the design)

What we are: Fennick & Rye is a neighbourhood restaurant and bakery on Quay Street in Harrowmere, cooking seasonal food from local farms. Our current site is fennickandrye.example.com.

Who comes: locals and visitors to Harrowmere who want a relaxed dinner out, or good bread in the morning. They worry about getting a table on a Friday or Saturday night. Most don't know much about food, and that's fine.

What they should do on the site: book a table online. Bookings go to our reservations inbox by email. Second choice: phone us on 01632 960 418.

What we sell:
- Dinner, Wednesday to Saturday, 6pm to 10pm
- Weekend brunch, Saturday and Sunday, 9am to 1pm
- The bakery counter: bread and pastries, Tuesday to Sunday from 8am
- Private dining for up to 14 people

Proof: we've cooked on Quay Street for 9 years (fine to say). The Harrowmere Food Guide named us its Neighbourhood Restaurant of the Year 2025 — check with me before it goes up, I need to find the certificate.

We have a logo, and our own photos of the food and the room.

Look and feel: a light page, warm and calm, with room to breathe. Soft, natural colours. Photos of the food and the dining room, our own. A little gentle movement is fine. The first thing people see should be a photo of the room beside a few words.

Voice: plain and friendly. Modest: let the food speak.

Sites I like: Little Fern Bakehouse (littlefern.example.com) for its big photos of the bread and the opening hours right at the top.

Must have: our opening hours and address on every page; the menu on the page, not a PDF.
Never: online ordering — we are not a takeaway.`;

const host = `Hi! My notes for the web people, from the front-of-house manager at Fennick & Rye.

The thing I get asked most on the phone is whether we can take a group, and what's on the menu for people with allergies. So the site needs allergen information for every dish, and a page for private dining.

Our guests want a table without a long wait on the phone. They worry about allergies, and about whether we can take children.

The site should get people to book a table online. Bookings into our reservations inbox by email, please.

Please keep it calm and uncluttered — lots of room, quiet colours.

On our current site: keep the photo of the dining room at night, lose the pop-up asking for emails.

Never: pop-ups. Never the word "foodie".`;

const baker = `- From: head baker, Fennick & Rye
- Bakery: sourdough, rye and pastries baked every morning on Quay Street
- People who come to the counter: regulars who want their loaf kept back for them, and worry it will be sold out by 10
- What I want on the site: order bread online for collection the next morning. We sell out most Saturdays.
- We sell: sourdough and rye loaves; pastries; celebration cakes to order
- Proof: we bake around 400 loaves every Saturday (fine to show)
- Pictures: photos of the bakers at work at 5am, not just the plates
- Must have: a way to order bread online for collection`;

const marketing = `## Fennick & Rye – website ideas (marketing)

Hi team, I run our Instagram and the marketing. Here's my brief, tidied up with ChatGPT.

**Audience:** couples and friends in their 20s and 30s looking for somewhere special for a date night or a birthday. They worry the evening will feel ordinary.

**Look:** dark, moody pages, like the room after 7pm. Bold colour. Big photos of the food, and lots of animation, with dishes sliding in as you scroll. I'd fight for the dark pages.

**First impression:** a striking photo of a dish beside a few words.

**Voice:** confident, a bit bold.

**Inspiration:** Ember Room (emberroom.example.com) for its dark, cinematic food photography.

**Must have:** our Instagram feed on the home page.`;

export const PEOPLE = [
  {
    who: 'owner', role: 'Owner and head chef', text: owner,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Fennick & Rye', current_site: 'fennickandrye.example.com', one_liner: 'A neighbourhood restaurant and bakery on Quay Street in Harrowmere, cooking seasonal food from local farms.' }, quotes: { name: 'Fennick & Rye is a neighbourhood restaurant', current_site: 'Our current site is fennickandrye.example.com', one_liner: 'a neighbourhood restaurant and bakery on Quay Street in Harrowmere, cooking seasonal food from local farms' } },
        { question: 2, reading: { role: 'Owner and head chef', lens: 'commercial' }, quotes: { role: 'from the owner and head chef', lens: 'from the owner and head chef' } },
        { question: 3, reading: { buyers: [{ label: 'Locals and visitors to Harrowmere', wants: 'A relaxed dinner out, or good bread in the morning.', worries: 'Getting a table on a Friday or Saturday night.', knows_the_field: 'new' }] }, quotes: { 'buyers.0': 'locals and visitors to Harrowmere who want a relaxed dinner out, or good bread in the morning. They worry about getting a table on a Friday or Saturday night. Most don\'t know much about food' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book a table' }, secondary_actions: [{ type: 'phone_call', label: 'Phone us' }], lead_delivery: 'email' }, quotes: { primary_action: 'book a table online', 'secondary_actions.0': 'Second choice: phone us', lead_delivery: 'Bookings go to our reservations inbox by email' } },
        { question: 5, reading: { offers: [{ name: 'Dinner, Wednesday to Saturday' }, { name: 'Weekend brunch' }, { name: 'The bakery counter', one_liner: 'Bread and pastries, Tuesday to Sunday from 8am.' }, { name: 'Private dining for up to 14 people' }] }, quotes: { 'offers.0': 'Dinner, Wednesday to Saturday', 'offers.1': 'Weekend brunch', 'offers.2': 'The bakery counter: bread and pastries, Tuesday to Sunday from 8am', 'offers.3': 'Private dining for up to 14 people' } },
        { question: 6, reading: { proof: [{ type: 'years_in_business', text: 'We\'ve cooked on Quay Street for 9 years', may_show: 'yes' }, { type: 'award', text: 'The Harrowmere Food Guide named us its Neighbourhood Restaurant of the Year 2025', may_show: 'confirm_first' }] }, quotes: { 'proof.0': 'we\'ve cooked on Quay Street for 9 years (fine to say)', 'proof.1': 'The Harrowmere Food Guide named us its Neighbourhood Restaurant of the Year 2025 — check with me before it goes up' } },
        { question: 7, reading: { logo: 'have', photos: 'have_own' }, quotes: { logo: 'We have a logo', photos: 'our own photos of the food and the room' } },
        { question: 8, reading: { sites: [{ url: 'littlefern.example.com', name: 'Little Fern Bakehouse', because: [{ aspect: 'imagery', note: 'Its big photos of the bread' }, { aspect: 'layout', note: 'The opening hours right at the top' }] }] }, quotes: { 'sites.0': 'Little Fern Bakehouse (littlefern.example.com) for its big photos of the bread and the opening hours right at the top' } },
        { question: 11, reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['photo_places_things'], motion: 'subtle', hero: 'split_media' }, quotes: { scheme: 'a light page, warm and calm', density: 'with room to breathe', saturation: 'Soft, natural colours', imagery: 'Photos of the food and the dining room, our own', motion: 'A little gentle movement is fine', hero: 'The first thing people see should be a photo of the room beside a few words' } },
        { question: 12, reading: { voice: 'plain', claim: 'modest' }, quotes: { voice: 'Voice: plain and friendly', claim: 'Modest: let the food speak' } },
        { question: 13, reading: { must_haves: [{ text: 'Our opening hours and address on every page', kind: 'content', scope: 'every_page' }, { text: 'The menu on the page, not a PDF', kind: 'content' }], must_nots: [{ text: 'Online ordering', kind: 'feature' }] }, quotes: { 'must_haves.0': 'our opening hours and address on every page', 'must_haves.1': 'the menu on the page, not a PDF', 'must_nots.0': 'Never: online ordering' } },
      ],
      key_messages: ['Seasonal food from local farms'],
    },
  },
  {
    who: 'host', role: 'Front-of-house manager', text: host,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Fennick & Rye' }, quotes: { name: 'front-of-house manager at Fennick & Rye' } },
        { question: 2, reading: { role: 'Front-of-house manager', lens: 'operations' }, quotes: { role: 'from the front-of-house manager', lens: 'from the front-of-house manager' } },
        { question: 3, reading: { buyers: [{ label: 'Our guests', wants: 'A table without a long wait on the phone.', worries: 'Allergies, and whether we can take children.' }] }, quotes: { 'buyers.0': 'Our guests want a table without a long wait on the phone. They worry about allergies, and about whether we can take children' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book a table' }, lead_delivery: 'email' }, quotes: { primary_action: 'The site should get people to book a table online', lead_delivery: 'Bookings into our reservations inbox by email' } },
        { question: 5, reading: { offers: [{ name: 'Private dining' }] }, quotes: { 'offers.0': 'a page for private dining' } },
        { question: 10, reading: { keep: ['The photo of the dining room at night'], lose: ['The pop-up asking for emails'] }, quotes: { 'keep.0': 'keep the photo of the dining room at night', 'lose.0': 'lose the pop-up asking for emails' } },
        { question: 11, reading: { density: 'airy', saturation: 'muted' }, quotes: { density: 'calm and uncluttered — lots of room', saturation: 'quiet colours' } },
        { question: 13, reading: { must_haves: [{ text: 'Allergen information for every dish', kind: 'content' }, { text: 'A page for private dining', kind: 'content' }], must_nots: [{ text: 'Pop-ups', kind: 'feature' }], words_never: ['foodie'] }, quotes: { 'must_haves.0': 'the site needs allergen information for every dish', 'must_haves.1': 'a page for private dining', 'must_nots.0': 'Never: pop-ups', words_never: 'Never the word "foodie"' } },
      ],
    },
    // The paste never says what the restaurant does: the interview asks, and they answer.
    chat: [
      { question: 1, said: 'Fennick & Rye. We are a restaurant and bakery on Quay Street.', reading: { name: 'Fennick & Rye', one_liner: 'A restaurant and bakery on Quay Street.' } },
    ],
  },
  {
    who: 'baker', role: 'Head baker', text: baker,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Fennick & Rye' }, quotes: { name: 'head baker, Fennick & Rye' } },
        { question: 2, reading: { role: 'Head baker', lens: 'subject_expert' }, quotes: { role: 'From: head baker', lens: 'From: head baker' } },
        { question: 3, reading: { buyers: [{ label: 'Regulars who come to the counter', wants: 'Their loaf kept back for them.', worries: 'It will be sold out by 10.' }] }, quotes: { 'buyers.0': 'People who come to the counter: regulars who want their loaf kept back for them, and worry it will be sold out by 10' } },
        { question: 4, reading: { primary_action: { type: 'buy', label: 'Order bread online' } }, quotes: { primary_action: 'order bread online for collection the next morning' } },
        { question: 5, reading: { offers: [{ name: 'Sourdough and rye loaves' }, { name: 'Pastries' }, { name: 'Celebration cakes to order' }] }, quotes: { 'offers.0': 'sourdough and rye loaves', 'offers.1': 'rye loaves; pastries', 'offers.2': 'celebration cakes to order' } },
        { question: 6, reading: { proof: [{ type: 'statistic', text: 'We bake around 400 loaves every Saturday', may_show: 'yes' }] }, quotes: { 'proof.0': 'we bake around 400 loaves every Saturday (fine to show)' } },
        { question: 11, reading: { imagery: ['photo_people'] }, quotes: { imagery: 'photos of the bakers at work at 5am' } },
        { question: 13, reading: { must_haves: [{ text: 'A way to order bread online for collection', kind: 'feature' }] }, quotes: { 'must_haves.0': 'Must have: a way to order bread online for collection' } },
      ],
    },
    chat: [
      { question: 1, said: 'Fennick & Rye: a restaurant with its own bakery, and we bake every morning.', reading: { name: 'Fennick & Rye', one_liner: 'A restaurant with its own bakery; we bake every morning.' } },
    ],
  },
  {
    who: 'marketing', role: 'Marketing lead', text: marketing,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Fennick & Rye' }, quotes: { name: 'Fennick & Rye – website ideas' } },
        { question: 2, reading: { role: 'Runs our Instagram and the marketing', lens: 'brand' }, quotes: { role: 'I run our Instagram and the marketing', lens: 'I run our Instagram and the marketing' } },
        { question: 3, reading: { buyers: [{ label: 'Couples and friends in their 20s and 30s', wants: 'Somewhere special for a date night or a birthday.', worries: 'The evening will feel ordinary.' }] }, quotes: { 'buyers.0': 'couples and friends in their 20s and 30s looking for somewhere special for a date night or a birthday. They worry the evening will feel ordinary' } },
        { question: 8, reading: { sites: [{ url: 'emberroom.example.com', name: 'Ember Room', because: [{ aspect: 'imagery', note: 'Its dark, cinematic food photography' }] }] }, quotes: { 'sites.0': 'Ember Room (emberroom.example.com) for its dark, cinematic food photography' } },
        { question: 11, reading: { scheme: 'dark', saturation: 'vivid', imagery: ['photo_places_things'], motion: 'expressive', hero: 'split_media', fight_for: ['scheme'] }, quotes: { scheme: 'dark, moody pages', saturation: 'Bold colour', imagery: 'Big photos of the food', motion: 'lots of animation, with dishes sliding in as you scroll', hero: 'a striking photo of a dish beside a few words', fight_for: 'I\'d fight for the dark pages' } },
        { question: 12, reading: { claim: 'bold' }, quotes: { claim: 'confident, a bit bold' } },
        { question: 13, reading: { must_haves: [{ text: 'Our Instagram feed on the home page', kind: 'integration', scope: 'home_page' }] }, quotes: { 'must_haves.0': 'our Instagram feed on the home page' } },
      ],
    },
    // Neither what the restaurant does nor what it sells is in the paste: both are asked.
    chat: [
      { question: 1, said: 'Fennick & Rye, the restaurant on Quay Street. Good food, a great room.', reading: { name: 'Fennick & Rye', one_liner: 'The restaurant on Quay Street: good food, a great room.' } },
      { question: 5, said: 'Dinner, mostly. And the tasting menu on Fridays.', reading: { offers: [{ name: 'Dinner' }, { name: 'The tasting menu on Fridays' }] } },
    ],
  },
];

// What the owner, who decides, settles on the board: what a visitor should do, and whom the
// site is for. The look is never settled in words: it is carried into the directions.
export const SETTLE = [
  { question: /one thing a visitor should do/, value: 'book_call' },
  { question: /main buyer/, value: 'a1', reason: 'Most of our guests are locals and visitors who come for dinner or bread.' },
  // The baker's bread orders and the owner's "never online ordering" are one subject; the owner
  // keeps bread orders on the telephone for now.
  { question: /order bread online/, value: 'leave_out', reason: 'Bread orders stay on the telephone this year; we will look at ordering online once the bakery has a second oven.' },
];

// The studio's words for the site, written once the brief is ready: what a writer would hand
// in. Only what the four briefs say, and what a restaurant's site cannot be without (its hours,
// its address, its menu), as the owner's paste gives them.
export const SITE = {
  origin: 'https://fennickandrye.example.com',
  email: 'tables@fennickandrye.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/menu/', nav: 'Menu', template: 'page', title: 'Menu', description: 'This week\'s dinner and brunch menus at Fennick & Rye, with the allergens in every dish.', body: 'The menu changes with what the farms bring in. Every dish lists its allergens; ask us about anything else.\n\n## Dinner, Wednesday to Saturday, 6pm to 10pm\n\n- Grilled leeks, hazelnut and soft egg (contains egg, nuts)\n- Roast hake, mussels and cider (contains fish, molluscs, sulphites)\n- Slow-cooked lamb shoulder, white beans and greens (contains celery)\n- Brown butter tart, crème fraîche (contains gluten, egg, milk)\n\n## Weekend brunch, Saturday and Sunday, 9am to 1pm\n\n- Rye toast, smoked butter and pickles (contains gluten, milk)\n- Baked eggs, tomatoes and sourdough (contains egg, gluten)' },
    { path: '/private-dining/', nav: 'Private dining', template: 'service', title: 'Private dining for up to 14 people', description: 'Book the back room at Fennick & Rye for a group of up to 14 people, with a set menu planned with you.', body: 'The back room seats up to 14 people at one table. We plan a set menu with you, and note every allergy before the day.\n\n## How to book it\n\nTell us the date, how many of you there are, and anything we should know.' },
    { path: '/bakery/', nav: 'Bakery', template: 'service', title: 'The bakery counter', description: 'Sourdough, rye and pastries from the Fennick & Rye bakery counter on Quay Street, Tuesday to Sunday from 8am.', body: 'Sourdough and rye loaves and pastries, baked every morning on Quay Street. Celebration cakes are made to order.\n\n## When to come\n\nTuesday to Sunday from 8am. On Saturdays the bread often sells out.' },
    { path: '/visit/', nav: 'Visit', template: 'page', title: 'Opening hours and how to find us', description: 'When Fennick & Rye is open, where to find us on Quay Street in Harrowmere, and how to book a table.', body: '## Opening hours\n\n- Bakery counter: Tuesday to Sunday, 8am to 2pm\n- Weekend brunch: Saturday and Sunday, 9am to 1pm\n- Dinner: Wednesday to Saturday, 6pm to 10pm\n\n## Where we are\n\nQuay Street, Harrowmere.\n\n## Booking\n\nBook a table online, or phone us on 01632 960 418.' },
  ],
  article: {
    section: '/journal/', sectionTitle: 'Journal', sectionDescription: 'Notes from the kitchen and the bakery on what is in season at Fennick & Rye.',
    topic: { slug: 'seasons', name: 'Seasons', description: 'What the farms are bringing in, and what we cook with it.' },
    slug: 'winter-leeks', title: 'Winter leeks', description: 'Why leeks are on the dinner menu all winter, and how we grill them.',
    body: 'Leeks come in from the farms around Harrowmere all winter, and they are sweetest after the first frost. We buy them whole, with the green tops, and use every part: the whites for the grill, the tops for stock and for the butter we serve with the bread.\n\n## How we cook them\n\nSlowly, over the grill, until the outside is black and the inside is soft. We split them, dress them with brown butter and toasted hazelnuts, and serve them with a soft egg. The dish is on the dinner menu until the leeks run out, usually in March.',
  },
  settings: {
    organization: {
      type: 'Restaurant',
      telephone: '01632 960 418',
      address: { street: '14 Quay Street', locality: 'Harrowmere', country: 'GB' },
      opening_hours: [
        { label: 'Bakery counter', days: ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], opens: '08:00', closes: '14:00' },
        { label: 'Weekend brunch', days: ['Saturday', 'Sunday'], opens: '09:00', closes: '13:00' },
        { label: 'Dinner', days: ['Wednesday', 'Thursday', 'Friday', 'Saturday'], opens: '18:00', closes: '22:00' },
      ],
    },
  },
  about: { description: 'Who cooks and bakes at Fennick & Rye, a neighbourhood restaurant and bakery on Quay Street in Harrowmere.', body: 'Fennick & Rye is a neighbourhood restaurant and bakery on Quay Street in Harrowmere. We cook seasonal food from local farms, and bake bread every morning.' },
  contact: { description: 'Book a table at Fennick & Rye, ask about private dining, or ask us a question. We reply within a day.', body: 'Tell us the day, the time and how many of you there are. Tell us about any allergies too.' },
  home: `---
title: Fennick & Rye
description: A neighbourhood restaurant and bakery on Quay Street in Harrowmere, cooking seasonal food from local farms.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Quay Street, Harrowmere
    headline: "Seasonal food, *from local farms*"
    lead: A neighbourhood restaurant and bakery. Dinner Wednesday to Saturday, brunch at the weekend, bread every morning.
  proof_bar:
    heading: Nine years on Quay Street
  offers:
    heading: When to come
  cta_band:
    heading: Come and eat with us
    text: Book online, or phone us on 01632 960 418.
---
`,
};
