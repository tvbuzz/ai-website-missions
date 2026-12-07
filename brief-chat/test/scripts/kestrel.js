// A scripted intake with one person, who owns the business and approves the design. Everything
// here is invented: the clinic, its owner, its patients and every answer.
//
// Kestrel Lane Physiotherapy (invented): a two-room physiotherapy clinic for runners and people
// back from an operation. The owner answers alone, over two conversations, skips a question the
// brief needs, gives some answers too thin to use, and goes back once to correct one.

export const INTAKE = { label: 'Kestrel Lane Physiotherapy', decider: 'Owner and lead physiotherapist' };

const first = [
  ['start_interview', {}, { expect: { state: 'new', question: 1 } }],
  // A skip of a question the brief can't do without is asked once more.
  ['answer', { question: 1, said: 'skip that for now', skipped: true }, { expect: 'follow_up' }],
  ['answer', { question: 1, said: 'Fine. Kestrel Lane Physiotherapy. We get runners and people back from a knee or hip operation moving properly again.', reading: { name: 'Kestrel Lane Physiotherapy', one_liner: 'We get runners and people back from a knee or hip operation moving properly again.' } }, { expect: 'question' }],
  ['answer', { question: 2, said: 'I own it and I treat most of the patients.', reading: { role: 'Owner and lead physiotherapist', lens: 'commercial' } }],
  // Too thin: a buyer with nothing they want. The server asks once.
  ['answer', { question: 3, said: 'Runners.', reading: { buyers: [{ label: 'Runners' }] } }, { expect: 'follow_up' }],
  ['answer', { question: 3, said: 'They want to get back to running without the injury coming back. They worry they will be told to stop running. They know a bit about it, they read a lot. Also people after a knee or hip operation who want to walk without pain.', reading: { buyers: [{ label: 'Runners with an injury', wants: 'To get back to running without the injury coming back.', worries: 'Being told to stop running.', knows_the_field: 'familiar' }, { label: 'People after a knee or hip operation', wants: 'To walk without pain.', knows_the_field: 'new' }] } }, { expect: 'question' }],
  ['answer', { question: 4, said: 'Book an appointment online, that is the main thing. Or phone us. Bookings go to our inbox for now. The first appointment is an hour: we assess you and you leave with a written plan. Then sessions every week or two. Email clinic@kestrel-lane-physio.example.com or phone 0161 496 0555, we answer within a working day.', reading: { primary_action: { type: 'book_call', label: 'Book an appointment' }, secondary_actions: [{ type: 'phone_call', label: 'Phone the clinic' }], lead_delivery: 'email', first_steps: [{ step: 'A first appointment: we assess you, and you leave with a written plan', takes: 'an hour' }, { step: 'Sessions that follow the plan', takes: 'every week or two' }], contact: { email: 'clinic@kestrel-lane-physio.example.com', phone: '0161 496 0555', reply_time: 'within a working day' } } }],
  // What it costs: a price they state, so it may be shown.
  ['answer', { question: 5, said: 'Running injury assessments and rehab after an operation. An assessment is 75 pounds; rehab is priced per plan after it.', reading: { offers: [{ name: 'Running injury assessment', one_liner: 'An hour to find out why it hurts and what to do about it.' }, { name: 'Rehab after an operation', one_liner: 'A plan to get you walking, then moving, after a knee or hip operation.' }], pricing: { published: true, line: 'An assessment is 75 pounds; rehab is priced per plan after the assessment.' } } }],
  // A line of proof with no word on whether it may be shown: the server asks.
  ['answer', { question: 6, said: 'Most of our runners are back running within eight weeks. Both of us are chartered physiotherapists.', reading: { proof: [{ type: 'statistic', text: 'Most runners back running within eight weeks' }, { type: 'certification', text: 'Both physiotherapists are chartered', may_show: 'yes' }] } }, { expect: 'follow_up' }],
  ['answer', { question: 6, said: 'The eight weeks, only once I have checked it against our notes. The chartered one, yes.', reading: { proof: [{ type: 'statistic', text: 'Most runners back running within eight weeks', may_show: 'confirm_first', note: 'To be checked against the clinic\'s own notes.' }, { type: 'certification', text: 'Both physiotherapists are chartered', may_show: 'yes' }] } }],
];

// The next evening, in a new conversation: the server says where they stand.
const second = [
  ['start_interview', {}, { expect: { state: 'resuming', question: 7 } }],
  ['answer', { question: 7, said: 'We have a logo. We have photos of the treatment rooms. Our green, keep it exactly, it is #2E6B4F. No articles.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#2E6B4F'] }, articles_feed: 'none', brand_guidelines: 'none' } }, { expect: 'follow_up' }],
  // No pages elsewhere, and no articles: the follow-up asks, once, and "none" is an answer.
  ['answer', { question: 7, said: 'No pages elsewhere. And no articles, so nobody writes them.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'keep_exact', colours: ['#2E6B4F'] }, articles_feed: 'none', brand_guidelines: 'none' } }],
  // A liked site, with no reason: the server asks what on the screen makes it so.
  ['answer', { question: 8, said: 'Our local running shop\'s site, it just feels friendly.', reading: { sites: [{ name: 'The local running shop', because: [{ aspect: 'overall_feel', note: 'friendly' }] }] } }, { expect: 'follow_up' }],
  ['answer', { question: 8, said: 'Real photos of people running on the canal path near the shop, and the opening hours right at the top. With our name on it the shouting sale banners would feel wrong.', reading: { sites: [{ name: 'The local running shop', because: [{ aspect: 'imagery', note: 'Real photos of people running on the canal path.' }, { aspect: 'layout', note: 'The opening hours right at the top.' }], not_this: 'The shouting sale banners.' }] } }],
  ['answer', { question: 9, said: 'Hospital-style sites with skeleton diagrams everywhere.', reading: { sites: [{ description: 'Hospital-style sites with skeleton diagrams everywhere.', because: [{ aspect: 'imagery', note: 'Skeleton diagrams everywhere.' }] }] } }],
  // They remember a third service, and go back to question 5. The interview then goes on at 10.
  ['revisit_question', { question: 5 }],
  ['answer', { question: 5, said: 'Running injury assessments, rehab after an operation, and a running clinic once a month where we watch you run. Prices as before: an assessment is 75 pounds, rehab priced per plan.', reading: { offers: [{ name: 'Running injury assessment', one_liner: 'An hour to find out why it hurts and what to do about it.' }, { name: 'Rehab after an operation', one_liner: 'A plan to get you walking, then moving, after a knee or hip operation.' }, { name: 'Monthly running clinic', one_liner: 'Once a month we watch you run and tell you what to change.' }], pricing: { published: true, line: 'An assessment is 75 pounds; rehab is priced per plan after the assessment.' } } }, { expect: { question: 10 } }],
  ['answer', { question: 10, said: 'Keep the opening hours. Lose the stock photo of a spine.', reading: { keep: ['The opening hours.'], lose: ['The stock photo of a spine.'] } }],
  // No word on what they would fight for: asked once.
  ['answer', { question: 11, said: 'Light. Balanced. Moderate colour. Photos of people. A little movement. A photo with a few words beside it.', reading: { scheme: 'light', density: 'balanced', saturation: 'moderate', imagery: ['photo_people'], motion: 'subtle', hero: 'split_media' } }, { expect: 'follow_up' }],
  ['answer', { question: 11, said: 'The photos of real people, I would fight for those.', reading: { scheme: 'light', density: 'balanced', saturation: 'moderate', imagery: ['photo_people'], motion: 'subtle', hero: 'split_media', fight_for: ['imagery'] } }],
  ['answer', { question: 12, said: 'Plain and friendly. And modest, let the patients speak.', reading: { voice: 'plain', claim: 'modest' } }],
  ['answer', { question: 13, said: 'Must have the opening hours on every page and a way to book. Never before-and-after photos of bodies. Never say "cure". I would walk away over the before-and-after photos.', reading: { must_haves: [{ text: 'The opening hours on every page.', kind: 'content', scope: 'every_page' }, { text: 'A way to book an appointment.', kind: 'feature' }], must_nots: [], pictures_never: ['before-and-after photos of bodies'], words_never: ['cure'], walk_away: ['pictures_never'] } }],
  ['show_draft_brief'],
  // They agree to one reading between the lines, which quotes their own words, and one key message.
  ['finish_my_brief', { confirmed: true, readings: [{ setting: '/taste/layout/nav', value: 'minimal', because: 'the opening hours right at the top' }], key_messages: ['We get runners and people back from a knee or hip operation moving properly again.'] }],
  ['intake_status', {}, { expect: { ready: true } }],
];

export const CONVERSATIONS = [
  { who: 'owner', turns: first },
  { who: 'owner', turns: second },
];

export const SITE = {
  origin: 'https://kestrel-lane-physio.example.com',
  email: 'clinic@kestrel-lane-physio.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/running-injuries/', nav: 'Running injuries', template: 'service', title: 'Running injury assessment', description: 'What happens in a running injury assessment at Kestrel Lane, how long it takes and what you leave with.', body: 'An hour with a chartered physiotherapist: we ask, we watch you move, and we find out why it hurts.\n\n## What you leave with\n\nA short written plan, with the exercises shown on video.' },
  ],
  article: {
    section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes for runners and for people back from an operation.',
    topic: { slug: 'running', name: 'Running', description: 'Notes for runners coming back from an injury, and how to stay running.' },
    slug: 'first-run-back', title: 'Your first run back', description: 'How far and how fast to go on the first run after an injury, and what to notice.',
    body: 'Go slower and shorter than you think. Ten minutes at an easy pace is enough.\n\n## What to notice\n\nPain that gets worse as you go is a sign to stop. Stiffness that eases is not.',
  },
  about: { description: 'Who treats patients at Kestrel Lane, and why the clinic works mostly with runners.', body: 'Kestrel Lane is a two-room physiotherapy clinic. Both physiotherapists are runners themselves.' },
  contact: { description: 'Book an appointment at Kestrel Lane Physiotherapy, or ask a question. We reply within two working days.', body: 'Tell us what hurts and since when. A few lines are enough.' },
  home: `---
title: Kestrel Lane Physiotherapy
description: Physiotherapy for runners and for people back from a knee or hip operation, in a two-room clinic.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Physiotherapy for runners
    headline: "Back to running, *and staying there*"
    lead: We find out why it hurts, and give you a plan that gets you moving again, whether you run or are back from an operation.
  proof_bar:
    heading: Who treats you
  offers:
    heading: How we can help
  cta_band:
    heading: Book an appointment
    text: Tell us what hurts and since when. If physiotherapy is not what you need, we will say so.
---
`,
};
