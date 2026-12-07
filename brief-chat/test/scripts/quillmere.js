// A scripted intake with three people, each in their own conversation. Everything here is
// invented: the company, its people, its clients and every answer. The words under "said" are
// what each person types; "reading" is what their assistant makes of it.
//
// Quillmere Acoustics (invented): acoustic surveys and treatment plans for schools and offices.
//   md  - the managing director, who approves the design
//   ac  - the principal acoustician
//   mk  - the marketing manager
// They agree on much, and differ on: the one action, the main buyer, the look (two packages),
// the voice, whether the logo exists, and whether one figure may be shown.

export const INTAKE = { label: 'Quillmere Acoustics', decider: 'Managing director' };

const md = [
  ['start_interview'],
  ['invite_stakeholder', { role: 'Principal acoustician' }, { as: 'ac' }],
  ['invite_stakeholder', { role: 'Marketing manager' }, { as: 'mk' }],
  ['answer', { question: 1, said: 'Quillmere Acoustics, quillmere-acoustics.example.com. We measure how rooms sound and tell schools and offices what to fix so people can hear each other.', reading: { name: 'Quillmere Acoustics', current_site: 'quillmere-acoustics.example.com', one_liner: 'We measure how rooms sound and tell schools and offices what to fix so people can hear each other.' } }],
  ['answer', { question: 2, said: 'Managing director.', reading: { role: 'Managing director', lens: 'commercial' } }],
  ['answer', { question: 3, said: 'Facilities managers at schools and colleges. They want classrooms where pupils can hear the teacher, and they worry about spending money on panels that change nothing. They know buildings but not acoustics, so familiar I suppose.', reading: { buyers: [{ label: 'Facilities managers at schools and colleges', wants: 'Classrooms where pupils can hear the teacher.', worries: 'Spending money on panels that change nothing.', knows_the_field: 'familiar' }] } }],
  ['answer', { question: 4, said: 'Book a survey call. Second, download our classroom checklist. Enquiries go to our shared inbox. It starts with a call about the rooms, half an hour; then we survey the rooms in use, a day on site; the written report follows in two weeks. Write to surveys@quillmere-acoustics.example.com, we answer within two working days.', reading: { primary_action: { type: 'book_call', label: 'Book a survey call' }, secondary_actions: [{ type: 'download', label: 'Get the classroom checklist' }], lead_delivery: 'email', first_steps: [{ step: 'A call about the rooms', takes: 'half an hour' }, { step: 'A survey of the rooms in use', takes: 'a day on site' }, { step: 'The written report, with what to fix in order', takes: 'two weeks' }], contact: { email: 'surveys@quillmere-acoustics.example.com', reply_time: 'within two working days' } } }],
  ['answer', { question: 5, said: 'Acoustic surveys, treatment plans, and checking the room after the work is done. Prices on request: we quote for each building after the first call, and the first call is free.', reading: { offers: [{ name: 'Acoustic surveys', one_liner: 'We measure how a room sounds, with the room in use.' }, { name: 'Treatment plans', one_liner: 'What to fix, in order, with costs.' }, { name: 'Checks after the work', one_liner: 'We measure again once the work is done.' }], pricing: { published: false, line: 'We quote for each building after the first call.', free_first: 'The first call is free.' } } }],
  ['answer', { question: 6, said: 'We have surveyed over 300 classrooms, that one is fine to show. A case study from a secondary school where reverberation time fell from 1.4 to 0.6 seconds: ask first. Twelve years in business, yes.', reading: { proof: [{ type: 'statistic', text: 'Over 300 classrooms surveyed', may_show: 'yes', note: 'Our own count, from our survey records.' }, { type: 'case_study', text: 'A secondary school where reverberation time fell from 1.4 to 0.6 seconds', may_show: 'confirm_first' }, { type: 'years_in_business', text: 'Twelve years in business', may_show: 'yes' }] } }, { expect: 'follow_up' }],
  // A case study with no day and no writer: the one follow-up asks for both.
  ['answer', { question: 6, said: 'The school case study went on our site on 14 March 2024. Our principal acoustician, Priya Raman, wrote it.', reading: { proof: [{ type: 'statistic', text: 'Over 300 classrooms surveyed', may_show: 'yes', note: 'Our own count, from our survey records.' }, { type: 'case_study', text: 'A secondary school where reverberation time fell from 1.4 to 0.6 seconds', may_show: 'confirm_first', published: '2024-03-14', author: { name: 'Priya Raman', job_title: 'Principal acoustician' } }, { type: 'years_in_business', text: 'Twelve years in business', may_show: 'yes' }] } }],
  // The conversation stops here; the next day the managing director opens a new one.
  ['break'],
  ['start_interview', {}, { expect: { state: 'resuming', question: 7 } }],
  ['answer', { question: 7, said: 'No logo worth keeping, we need one. No photos. Colours: start again. Articles: not decided.', reading: { logo: 'need', photos: 'need', brand_colours: { policy: 'replace' }, articles_feed: 'not_decided' } }, { expect: 'follow_up' }],
  // No pages elsewhere and nobody who writes the articles: the follow-up asks for both.
  ['answer', { question: 7, said: 'Our page elsewhere is profiles.example.com/quillmere-acoustics. Priya Raman writes our articles, she is our principal acoustician.', reading: { logo: 'need', photos: 'need', brand_colours: { policy: 'replace' }, articles_feed: 'not_decided', company_profiles: ['profiles.example.com/quillmere-acoustics'], person: { name: 'Priya Raman', job_title: 'Principal acoustician', signs_articles: true } } }],
  ['answer', { question: 8, said: 'I like the way a good architecture practice site looks, one big sentence and lots of white space.', reading: { sites: [{ description: 'Architecture practice sites with one big sentence and a lot of white space.', because: [] }] } }, { expect: 'follow_up' }],
  ['answer', { question: 8, said: 'What I like is that there is one sentence on the first screen and nothing fighting it. With our name on it, the moody black and white photos of buildings would feel wrong.', reading: { sites: [{ description: 'Architecture practice sites with one big sentence and a lot of white space.', because: [{ aspect: 'density', note: 'One sentence on the first screen and nothing fighting it.' }], not_this: 'The moody black and white photos of buildings.' }] } }, { expect: 'question' }],
  ['answer', { question: 9, said: 'Sites that open on a stock photo of an open-plan office with people in headsets.', reading: { sites: [{ description: 'Sites that open on a stock photo of an open-plan office with people in headsets.', because: [{ aspect: 'imagery', note: 'A stock photo of an open-plan office with people in headsets.' }] }] } }],
  ['answer', { question: 10, said: 'Keep the list of schools we have worked in. Lose the slideshow.', reading: { keep: ['The list of schools we have worked in.'], lose: ['The slideshow on the home page.'] } }],
  ['answer', { question: 11, said: 'Light. One idea. Quiet. Almost no pictures. No movement. One sentence. I would fight for light.', reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['typographic'], motion: 'none', hero: 'statement', fight_for: ['scheme'] } }],
  ['answer', { question: 12, said: 'The businesslike one, and confident.', reading: { voice: 'businesslike', claim: 'confident' } }],
  ['answer', { question: 13, said: 'Must have a way to book a survey call on every page. Never stock photos of people in headsets. Never call it soundproofing. I would walk away over the survey call on every page.', reading: { must_haves: [{ text: 'A way to book a survey call on every page.', kind: 'feature', scope: 'every_page' }], must_nots: [], pictures_never: ['stock photos of people in headsets'], words_never: ['soundproofing'], walk_away: ['m1'] } }],
  ['show_draft_brief'],
  ['finish_my_brief', { confirmed: true, key_messages: ['We measure how rooms sound and tell schools and offices what to fix so people can hear each other.'] }],
];

const ac = [
  ['start_interview'],
  ['answer', { question: 1, said: 'Quillmere Acoustics. We measure rooms and say what to fix.', reading: { name: 'Quillmere Acoustics', one_liner: 'We measure rooms and say what to fix.' } }],
  ['answer', { question: 2, said: 'Principal acoustician, I do the surveys.', reading: { role: 'Principal acoustician', lens: 'subject_expert' } }],
  ['answer', { question: 3, said: 'Architects who specify acoustic treatment in new schools. They want numbers they can put in a specification. They worry we will overstate results. Specialists.', reading: { buyers: [{ label: 'Architects specifying acoustic treatment in new schools', wants: 'Numbers they can put in a specification.', worries: 'That results are overstated.', knows_the_field: 'specialist' }, { label: 'Facilities managers at schools and colleges', wants: 'Rooms where people can hear.', knows_the_field: 'familiar' }] } }],
  ['answer', { question: 4, said: 'Ask for a quote. Leads to the inbox. A call about the rooms first, half an hour, then my survey, a day on site, then the report in two weeks. The address is surveys@quillmere-acoustics.example.com; we answer within two working days.', reading: { primary_action: { type: 'get_quote', label: 'Ask for a quote' }, lead_delivery: 'email', first_steps: [{ step: 'A call about the rooms', takes: 'half an hour' }, { step: 'A survey of the rooms in use', takes: 'a day on site' }, { step: 'The written report, with what to fix in order', takes: 'two weeks' }], contact: { email: 'surveys@quillmere-acoustics.example.com', reply_time: 'within two working days' } } }],
  ['answer', { question: 5, said: 'Surveys, treatment plans, post-work testing. We quote for each building after the first call, which is free.', reading: { offers: [{ name: 'Acoustic surveys', one_liner: 'Measured with the room in use.' }, { name: 'Treatment plans', one_liner: 'What to fix, in order.' }, { name: 'Post-work testing', one_liner: 'We test again after the work.' }], pricing: { published: false, line: 'We quote for each building after the first call.', free_first: 'The first call is free.' } } }],
  ['answer', { question: 6, said: 'The 300 classrooms figure, but only after I check our records, I think it is lower. The school case study we can show, the head teacher agreed.', reading: { proof: [{ type: 'statistic', text: 'Over 300 classrooms surveyed', may_show: 'confirm_first', note: 'To be checked against our survey records.' }, { type: 'case_study', text: 'A secondary school where reverberation time fell from 1.4 to 0.6 seconds', may_show: 'confirm_first' }] } }, { expect: 'follow_up' }],
  ['answer', { question: 6, said: 'I do not know the day it went up or who wrote it.', reading: { proof: [{ type: 'statistic', text: 'Over 300 classrooms surveyed', may_show: 'confirm_first', note: 'To be checked against our survey records.' }, { type: 'case_study', text: 'A secondary school where reverberation time fell from 1.4 to 0.6 seconds', may_show: 'confirm_first' }] } }],
  ['answer', { question: 7, said: 'We have no logo really, need one. Colours I do not mind. Articles: no.', reading: { logo: 'need', photos: 'need', brand_colours: { policy: 'dont_mind' }, articles_feed: 'none' } }, { expect: 'follow_up' }],
  ['answer', { question: 7, said: 'No pages elsewhere that I know of, and I do not know who writes the articles.', reading: { logo: 'need', photos: 'need', brand_colours: { policy: 'dont_mind' }, articles_feed: 'none' } }],
  ['answer', { question: 8, said: 'Engineering firms that put a chart of their measurements right at the top, under plain heavy headings. I like seeing the data first. With our name the jargon in those headings would feel wrong.', reading: { sites: [{ description: 'Engineering firms that put a chart of their measurements at the top.', because: [{ aspect: 'imagery', note: 'A chart of their measurements right at the top.' }, { aspect: 'typography', note: 'Plain heavy headings.' }], not_this: 'The jargon in the headings.' }] } }],
  ['answer', { question: 9, said: 'Anything with sound wave clip art.', reading: { sites: [{ description: 'Sites with sound-wave clip art.', because: [{ aspect: 'imagery', note: 'Sound wave clip art.' }] }] } }],
  ['answer', { question: 10, skipped: true, said: 'skip' }],
  ['answer', { question: 11, said: 'Dark. A lot to scan. Quiet colour. Charts and diagrams. No movement. One striking figure. I would fight for the dark page and the figure first.', reading: { scheme: 'dark', density: 'dense', saturation: 'muted', imagery: ['data_visualisation', 'diagram'], motion: 'none', hero: 'data_led', fight_for: ['scheme', 'hero'] } }],
  ['answer', { question: 12, said: 'Formal and reserved. Modest.', reading: { voice: 'formal', claim: 'modest' } }],
  ['answer', { question: 13, said: 'Must show measured results for each project. Never claim a figure we have not measured. The measured results I would walk away over.', reading: { must_haves: [{ text: 'Measured results for each project.', kind: 'section', section: 'results' }], must_nots: [{ text: 'Never claim a figure we have not measured.', kind: 'content' }], walk_away: ['m1'] } }],
  ['show_draft_brief'],
  ['finish_my_brief', { confirmed: true, readings: [{ setting: '/taste/type/heading_weight', value: 800, because: 'plain heavy headings' }] }],
];

const mk = [
  ['start_interview'],
  ['answer', { question: 1, said: 'Quillmere Acoustics. Acoustic consultants for schools and offices.', reading: { name: 'Quillmere Acoustics', one_liner: 'Acoustic consultants for schools and offices.' } }],
  ['answer', { question: 2, said: 'Marketing manager.', reading: { role: 'Marketing manager', lens: 'brand' } }],
  ['answer', { question: 3, said: 'Facilities managers at schools and colleges, who want quieter classrooms and fear disruption during term. Familiar with buildings.', reading: { buyers: [{ label: 'Facilities managers at schools and colleges', wants: 'Quieter classrooms.', worries: 'Disruption during term.', knows_the_field: 'familiar' }] } }],
  ['answer', { question: 4, said: 'Book a call, to our inbox. The call takes half an hour, the survey a day on site, the report two weeks. Email surveys@quillmere-acoustics.example.com, answered within two working days.', reading: { primary_action: { type: 'book_call', label: 'Book a survey call' }, lead_delivery: 'email', first_steps: [{ step: 'A call about the rooms', takes: 'half an hour' }, { step: 'A survey of the rooms in use', takes: 'a day on site' }, { step: 'The written report, with what to fix in order', takes: 'two weeks' }], contact: { email: 'surveys@quillmere-acoustics.example.com', reply_time: 'within two working days' } } }],
  ['answer', { question: 5, said: 'Surveys and treatment plans. We quote for each building after the first call; that call is free.', reading: { offers: [{ name: 'Acoustic surveys', one_liner: 'We measure how a room sounds.' }, { name: 'Treatment plans', one_liner: 'What to fix, with costs.' }], pricing: { published: false, line: 'We quote for each building after the first call.', free_first: 'The first call is free.' } } }],
  ['answer', { question: 6, said: 'Twelve years in business, yes.', reading: { proof: [{ type: 'years_in_business', text: 'Twelve years in business', may_show: 'yes' }] } }],
  ['answer', { question: 7, said: 'We do have a logo, I made it last year, keep it. We have our own photos of classrooms. Freshen the teal. Articles not decided.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'evolve', named: ['our teal'] }, articles_feed: 'not_decided', brand_guidelines: 'none' } }, { expect: 'follow_up' }],
  ['answer', { question: 7, said: 'None that I know of.', reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'evolve', named: ['our teal'] }, articles_feed: 'not_decided', brand_guidelines: 'none' } }],
  ['answer', { question: 8, said: 'A furniture maker whose site is so clean.', reading: { sites: [{ description: 'A furniture maker\'s site.', because: [{ aspect: 'overall_feel', note: 'so clean' }] }] } }, { expect: 'follow_up' }],
  ['answer', { question: 8, said: 'The photos are of real rooms with real light, and there is a big picture beside a few words at the top. With our name on it the price list on the home page would feel wrong.', reading: { sites: [{ description: 'A furniture maker\'s site.', because: [{ aspect: 'imagery', note: 'Photos of real rooms with real light.' }, { aspect: 'layout', note: 'A big picture beside a few words at the top.' }], not_this: 'The price list on the home page.' }] } }],
  ['answer', { question: 9, said: 'Corporate consultancy sites full of buzzwords.', reading: { sites: [{ description: 'Corporate consultancy sites full of buzzwords.', because: [{ aspect: 'words', note: 'Full of buzzwords.' }] }] } }],
  ['answer', { question: 10, said: 'Keep the school list, lose the slideshow.', reading: { keep: ['The school list.'], lose: ['The slideshow.'] } }],
  ['answer', { question: 11, said: 'Light, one idea, bold colour, photos of our work, a little movement, a picture beside words. I would fight for the photos.', reading: { scheme: 'light', density: 'airy', saturation: 'vivid', imagery: ['photo_places_things'], motion: 'subtle', hero: 'split_media', fight_for: ['imagery'] } }],
  ['answer', { question: 12, said: 'Plain and friendly, confident.', reading: { voice: 'plain', claim: 'confident' } }],
  ['answer', { question: 13, said: 'Must have our classroom photos. Never a carousel.', reading: { must_haves: [{ text: 'Our own classroom photos.', kind: 'content' }], must_nots: [{ text: 'No carousel.', kind: 'feature' }] } }],
  ['show_draft_brief'],
  ['finish_my_brief', { confirmed: true }],
];

// Order of play: each person in their own conversation. The decision-maker settles what is
// theirs once everyone is in; the marketing manager settles the logo (their field), and the
// acoustician the figure (theirs).
export const CONVERSATIONS = [
  { who: 'md', turns: md },
  { who: 'ac', turns: ac },
  { who: 'mk', turns: mk },
  // Everyone is in. Each comes back, in a new conversation, to the board.
  { who: 'md', turns: [
    ['start_interview', {}, { expect: { state: 'finished' } }],
    ['intake_status'],
    ['settle', { question: 'What is the one thing a visitor should do?', value: 'book_call', reason: 'A survey call is where every job starts.' }],
    ['settle', { question: 'Who is the main buyer the site must win over?', label: 'Facilities managers at schools and colleges' }],
    ['settle', { question: 'How formal should the words be?', take: 'recommended' }],
    ['settle', { question: 'How personal should the voice be?', take: 'recommended' }],
    ['settle', { question: '"We" and "you", or the firm described from outside?', take: 'recommended' }],
  ] },
  { who: 'mk', turns: [
    ['intake_status'],
    ['settle', { question: 'Is there a logo to use?', value: 'have' }],
    ['settle', { question: 'Are there photos of your own?', value: 'have_own' }],
  ] },
  { who: 'ac', turns: [
    ['intake_status'],
    ['settle', { question: 'May "Over 300 classrooms surveyed" be shown?', value: 'confirm_first', reason: 'I want to check the count against our records first.' }],
  ] },
  { who: 'md', turns: [['intake_status', {}, { expect: { ready: true } }]] },
];

// The team's part, written by hand once the brief is ready: the site's settings and its words.
// The brief itself goes to the generator as the chat made it.
export const SITE = {
  origin: 'https://quillmere-acoustics.example.com',
  email: 'surveys@quillmere-acoustics.example.com',
  updated: '2026-12-08',
  pages: [
    { path: '/surveys/', nav: 'Surveys', template: 'service', title: 'Acoustic surveys', description: 'What an acoustic survey of a classroom or office measures, how long it takes and what you get back.', body: 'We measure each room while it is in use, and write down what to fix in the order we would fix it.\n\n## What you get\n\nA short report for each room, with a plan and a cost for each change.' },
  ],
  article: {
    section: '/notes/', sectionTitle: 'Notes', sectionDescription: 'Short notes on how classrooms and offices sound, and what changes it.',
    topic: { slug: 'classrooms', name: 'Classrooms', description: 'Notes on how classrooms sound and what helps pupils hear.' },
    slug: 'clapping-test', title: 'The clapping test', description: 'A thirty-second test any teacher can do to hear whether a classroom echoes too much.',
    body: 'Stand in the middle of the empty room and clap once. If you can hear the clap ring on after your hands have stopped, the room echoes.\n\n## What it tells you\n\nNot a number, but whether a survey is worth asking for.',
  },
  about: { description: 'Who carries out Quillmere surveys, and why the firm works mostly in schools.', body: 'Quillmere Acoustics measures how rooms sound and says what to change, so that people can hear each other.' },
  contact: { description: 'Book a survey call with Quillmere Acoustics. We reply within two working days.', body: 'A few lines about the rooms are enough.' },
  home: `---
title: Quillmere Acoustics
description: Acoustic surveys and treatment plans for schools and offices, so that people in a room can hear each other.
updated: 2026-12-08
sections:
  hero:
    eyebrow: Acoustic surveys for schools and offices
    headline: "Rooms where people *can hear each other*"
    lead: We measure how your rooms sound while they are in use, and tell you what to fix, in order, with costs.
  proof_bar:
    heading: Why schools ask us first
  offers:
    heading: What we do
    lead: Most clients start with a survey and decide the rest once they have seen the numbers.
  results:
    heading: What a survey gives you
    stats:
      - value: "2 visits"
        label: One survey before any work, one check after it
        source:
          label: Acoustic surveys
          href: /surveys/
  case_studies:
    heading: Rooms we have measured
  cta_band:
    heading: Start with a survey call
    text: Tell us about the rooms and who uses them. If a survey is not worth it, we will say so.
---
`,
};
