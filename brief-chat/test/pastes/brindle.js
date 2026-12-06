// Three people of one practice paste their own briefs, each in a different shape, and agree on
// the look. Everything here is invented: the practice, its people, its clients, every line.
//
// Brindle Lane Veterinary Practice (invented): a small-animal practice in a market town.
// Each person's own assistant reads their paste (the assistant path of paste_my_brief), and the
// team hands each brief in as it stands, with what it left open counted as skipped.

export const INTAKE = { label: 'Brindle Lane Veterinary Practice', decider: 'Practice owner' };

const owner = `Brief for our new website, from the practice owner (I approve the design).

Brindle Lane Veterinary Practice looks after cats, dogs and small pets in the town, from first jabs to old age.

Who it's for: Pet owners nearby, who want a vet they can trust and get an appointment quickly. They worry about the cost of treatment. Most are new to the medical side.

What we want people to do: book an appointment online. Second option: phone us. Bookings should come into our practice email.

Services: vaccinations and health checks; neutering; dental care; nurse clinics for older pets.

Proof: We've been in Brindle Lane for 32 years, and that can go on the site. All our vets are members of the national veterinary register; fine to say so.

Assets: we have a logo, and we have photos of our own team and building.

Look: a light page, with plenty of space. Calm, muted colours. Photos of our own people, not stock. A little gentle movement is fine. The first thing people see should be one sentence that says we're the town's own vet.

Voice: plain and friendly. Modest: let our record speak.

Must have: opening hours and the emergency number at the top of every page.
Never: photos of animals in pain; prices that change without notice.`;

const nurse = `- Practice: Brindle Lane Veterinary Practice, the vet for cats, dogs and small pets in town
- Role: head nurse
- Who we're talking to: Pet owners nearby, who want kind care and clear advice, and worry that their pet will be frightened. Most are new to all this.
- Main thing for visitors: Book an appointment.
- We do: nurse clinics for older pets; puppy and kitten classes
- The site should feel: light, with lots of space; photos of our own people with the animals
- Sites I like: the Hollowmere Animal Shelter site (hollowmere-shelter.example.org) for its warm photos of real staff
- Sites I'd hate to look like: pet-food shops, with flashing offers on every screen
- Must have: a page for nurse clinics
- Never use: the word "cheap"`;

const manager = `Hi both, here is my part for the website brief.

I'm the practice manager. Brindle Lane Veterinary Practice is the town's vet for cats, dogs and small pets. Our clients are mostly pet owners nearby, who want to book without waiting on the phone. The main things people come for are vaccinations and health checks.

For me the site has to be light and easy to read. I'd keep the colours quiet, nothing loud. Our current site at brindlelanevets.example.com is hard to use on a phone, so lose the long menu, but keep the map to the practice. Enquiries need to land in the practice email, as now.

We'd want the booking button to say Book an appointment.`;

export const PEOPLE = [
  {
    who: 'owner', role: 'Practice owner', text: owner,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Brindle Lane Veterinary Practice', one_liner: 'Looks after cats, dogs and small pets in the town, from first jabs to old age.' }, quotes: { name: 'Brindle Lane Veterinary Practice looks after', one_liner: 'looks after cats, dogs and small pets in the town, from first jabs to old age' } },
        { question: 2, reading: { role: 'Practice owner', lens: 'commercial' }, quotes: { role: 'from the practice owner', lens: 'from the practice owner' } },
        { question: 3, reading: { buyers: [{ label: 'Pet owners nearby', wants: 'A vet they can trust, and an appointment quickly.', worries: 'The cost of treatment.', knows_the_field: 'new' }] }, quotes: { 'buyers.0': 'Pet owners nearby, who want a vet they can trust and get an appointment quickly. They worry about the cost of treatment. Most are new to the medical side' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book an appointment' }, secondary_actions: [{ type: 'phone_call', label: 'Phone us' }], lead_delivery: 'email' }, quotes: { primary_action: 'book an appointment online', 'secondary_actions.0': 'Second option: phone us', lead_delivery: 'Bookings should come into our practice email' } },
        { question: 5, reading: { offers: [{ name: 'Vaccinations and health checks' }, { name: 'Neutering' }, { name: 'Dental care' }, { name: 'Nurse clinics for older pets' }] }, quotes: { offers: 'Services: vaccinations and health checks; neutering; dental care; nurse clinics for older pets' } },
        { question: 6, reading: { proof: [{ type: 'years_in_business', text: 'In Brindle Lane for 32 years', may_show: 'yes' }, { type: 'certification', text: 'All our vets are members of the national veterinary register', may_show: 'yes' }] }, quotes: { 'proof.0': 'We\'ve been in Brindle Lane for 32 years, and that can go on the site', 'proof.1': 'All our vets are members of the national veterinary register; fine to say so' } },
        { question: 7, reading: { logo: 'have', photos: 'have_own' }, quotes: { logo: 'we have a logo', photos: 'we have photos of our own team and building' } },
        { question: 11, reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['photo_people'], motion: 'subtle', hero: 'statement' }, quotes: { scheme: 'a light page', density: 'with plenty of space', saturation: 'Calm, muted colours', imagery: 'Photos of our own people, not stock', motion: 'A little gentle movement is fine', hero: 'The first thing people see should be one sentence' } },
        { question: 12, reading: { voice: 'plain', claim: 'modest' }, quotes: { voice: 'Voice: plain and friendly', claim: 'Modest: let our record speak' } },
        { question: 13, reading: { must_haves: [{ text: 'Opening hours and the emergency number at the top of every page', kind: 'content', scope: 'every_page' }], must_nots: [{ text: 'Prices that change without notice', kind: 'content' }], pictures_never: ['Animals in pain'] }, quotes: { 'must_haves.0': 'opening hours and the emergency number at the top of every page', 'must_nots.0': 'prices that change without notice', pictures_never: 'Never: photos of animals in pain' } },
      ],
      key_messages: ['we\'re the town\'s own vet'],
    },
  },
  {
    who: 'nurse', role: 'Head nurse', text: nurse,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Brindle Lane Veterinary Practice', one_liner: 'The vet for cats, dogs and small pets in town.' }, quotes: { name: 'Practice: Brindle Lane Veterinary Practice', one_liner: 'the vet for cats, dogs and small pets in town' } },
        { question: 2, reading: { role: 'Head nurse', lens: 'subject_expert' }, quotes: { role: 'Role: head nurse', lens: 'Role: head nurse' } },
        { question: 3, reading: { buyers: [{ label: 'Pet owners nearby', wants: 'Kind care and clear advice.', worries: 'That their pet will be frightened.', knows_the_field: 'new' }] }, quotes: { 'buyers.0': 'Pet owners nearby, who want kind care and clear advice, and worry that their pet will be frightened. Most are new to all this' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book an appointment' } }, quotes: { primary_action: 'Main thing for visitors: Book an appointment' } },
        { question: 5, reading: { offers: [{ name: 'Nurse clinics for older pets' }, { name: 'Puppy and kitten classes' }] }, quotes: { 'offers.0': 'nurse clinics for older pets', 'offers.1': 'puppy and kitten classes' } },
        { question: 8, reading: { sites: [{ url: 'hollowmere-shelter.example.org', name: 'Hollowmere Animal Shelter', because: [{ aspect: 'imagery', note: 'Its warm photos of real staff' }] }] }, quotes: { 'sites.0': 'the Hollowmere Animal Shelter site (hollowmere-shelter.example.org) for its warm photos of real staff' } },
        { question: 9, reading: { sites: [{ description: 'Pet-food shops', because: [{ aspect: 'motion', note: 'Flashing offers on every screen' }] }] }, quotes: { 'sites.0': 'pet-food shops, with flashing offers on every screen' } },
        { question: 11, reading: { scheme: 'light', density: 'airy', imagery: ['photo_people'] }, quotes: { scheme: 'The site should feel: light', density: 'with lots of space', imagery: 'photos of our own people with the animals' } },
        { question: 13, reading: { must_haves: [{ text: 'A page for nurse clinics', kind: 'content' }], words_never: ['cheap'] }, quotes: { 'must_haves.0': 'Must have: a page for nurse clinics', words_never: 'Never use: the word "cheap"' } },
      ],
    },
  },
  {
    who: 'manager', role: 'Practice manager', text: manager,
    reading: {
      answers: [
        { question: 1, reading: { name: 'Brindle Lane Veterinary Practice', current_site: 'brindlelanevets.example.com', one_liner: 'The town\'s vet for cats, dogs and small pets.' }, quotes: { name: 'Brindle Lane Veterinary Practice is the town\'s vet', one_liner: 'the town\'s vet for cats, dogs and small pets' } },
        { question: 2, reading: { role: 'Practice manager', lens: 'operations' }, quotes: { role: 'I\'m the practice manager', lens: 'I\'m the practice manager' } },
        { question: 3, reading: { buyers: [{ label: 'Pet owners nearby', wants: 'To book without waiting on the phone.' }] }, quotes: { 'buyers.0': 'pet owners nearby, who want to book without waiting on the phone' } },
        { question: 4, reading: { primary_action: { type: 'book_call', label: 'Book an appointment' }, lead_delivery: 'email' }, quotes: { primary_action: 'We\'d want the booking button to say Book an appointment', lead_delivery: 'Enquiries need to land in the practice email' } },
        { question: 5, reading: { offers: [{ name: 'Vaccinations and health checks' }] }, quotes: { 'offers.0': 'vaccinations and health checks' } },
        { question: 10, reading: { keep: ['The map to the practice'], lose: ['The long menu'] }, quotes: { 'keep.0': 'keep the map to the practice', 'lose.0': 'lose the long menu' } },
        { question: 11, reading: { scheme: 'light', saturation: 'muted' }, quotes: { scheme: 'the site has to be light and easy to read', saturation: 'I\'d keep the colours quiet, nothing loud' } },
      ],
    },
  },
];

export const SITE = {
  origin: 'https://brindle-lane-vets.example.com',
  email: 'reception@brindle-lane-vets.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/nurse-clinics/', nav: 'Nurse clinics', template: 'service', title: 'Nurse clinics for older pets', description: 'What happens at a nurse clinic at Brindle Lane, who it is for, and how to book one.', body: 'Half an hour with one of our nurses: weight, teeth, joints and the questions you have.\n\n## Who it is for\n\nCats and dogs from about eight years old.' },
  ],
  article: {
    section: '/advice/', sectionTitle: 'Advice', sectionDescription: 'Short advice from our vets and nurses for pet owners in the town.',
    topic: { slug: 'older-pets', name: 'Older pets', description: 'Caring for cats and dogs as they grow old.' },
    slug: 'stiff-in-the-morning', title: 'Stiff in the morning', description: 'What it means when an older dog is stiff after rest, and when to book a check.',
    body: 'Stiffness that eases after a short walk is common in older dogs.\n\n## When to book a check\n\nIf it lasts all day, or your dog will not climb stairs, book an appointment.',
  },
  about: { description: 'Who looks after your pets at Brindle Lane Veterinary Practice.', body: 'Brindle Lane is a small-animal practice with three vets and four nurses.' },
  contact: { description: 'Book an appointment at Brindle Lane Veterinary Practice, or ask a question. We reply within two working days.', body: 'Tell us about your pet and what worries you.' },
  home: `---
title: Brindle Lane Veterinary Practice
description: The town's own vet, for cats, dogs and small pets, from first jabs to old age.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Brindle Lane Veterinary Practice
    headline: "The town's own vet, *for every age*"
    lead: We look after cats, dogs and small pets, from first jabs to old age.
  proof_bar:
    heading: Why owners trust us
  offers:
    heading: How we can help
  cta_band:
    heading: Book an appointment
    text: Book online, or phone us. We see emergencies every day.
---
`,
};
