// The intake's thirteen questions, as the chat asks them: one at a time, in order.
//
// The words are the pasted prompt's (reports/intake/intake.md, section 3), kept close so that a
// brief made by chatting and a brief pasted from an assistant say the same things. Two things
// differ, both because a server now sits in the middle:
//  - Who decides is known before the first question: the decision-maker is named when the
//    intake is set up, so question 2 tells the person which they are and asks only their job.
//  - The assistant hands in two things for every answer: the person's own words ("said"), as
//    they typed them, and its reading of them ("reading"), in the fields below, with fixed
//    choices where the brief has fixed choices. The server checks the reading's shape, keeps
//    the words as the record, and decides by rule whether to ask once more.
//
// Each question has: its words; the fields of its reading; read(), which checks a reading and
// returns the stored answer; and thin(), which says what to ask once more, if anything.
import { clean, address, fold, realDay, InputError, LIMITS } from './text.js';

export const LENSES = ['commercial', 'brand', 'subject_expert', 'sales', 'operations', 'technical', 'legal'];
export const ACTIONS = ['phone_call', 'book_call', 'request_demo', 'get_quote', 'contact_form', 'subscribe', 'download', 'buy'];
export const DELIVERY = ['email', 'crm', 'webhook', 'not_decided'];
export const FEEDS = ['yomli', 'other_feed', 'none', 'not_decided'];
export const PROOF_TYPES = ['statistic', 'client_name', 'case_study', 'testimonial', 'award', 'press', 'partner', 'certification', 'publication', 'years_in_business'];
export const MAY_SHOW = ['yes', 'confirm_first', 'no'];
export const ASPECTS = ['layout', 'colour', 'typography', 'imagery', 'density', 'words', 'navigation', 'motion', 'overall_feel'];
export const RULE_KINDS = ['section', 'feature', 'content', 'style', 'integration', 'legal', 'technical'];
export const SECTIONS = ['hero', 'proof_bar', 'problem', 'offers', 'method', 'results', 'case_studies', 'insights', 'about', 'team', 'faq', 'pricing', 'lead_magnet', 'cta_band', 'contact_form', 'newsletter'];
export const SCOPES = ['every_page', 'home_page', 'any_page'];
export const PICTURES = ['photo_people', 'photo_places_things', 'data_visualisation', 'diagram', 'illustration', 'typographic', 'photo_abstract', 'none'];
export const DONT_MIND = 'dont_mind';
// The six quick choices of question 11, by their key in a reading.
export const CHOICES = {
  scheme: ['light', 'dark', 'mixed'],
  density: ['airy', 'dense', 'balanced'],
  saturation: ['muted', 'vivid', 'moderate'],
  motion: ['none', 'subtle', 'expressive'],
  hero: ['statement', 'split_media', 'data_led', 'editorial_lead', 'proof_led'],
};
// What a person may name as one of the three things they would walk away over.
export const WALK_AWAY = ['scheme', 'density', 'saturation', 'imagery', 'motion', 'hero', 'voice', 'claim', 'brand_colours', 'pictures_never'];

// ---------------------------------------------------------------------------------------------
// Reading the shape of a reading. Every value is looked at for its type before anything else,
// and a field this question does not have is refused: nothing unread is stored.
// ---------------------------------------------------------------------------------------------

const kindOf = (v) => (v === null ? 'nothing' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'a group of fields' : typeof v);

function fields(v, allowed, where) {
  if (v == null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new InputError(`${where} must be a group of fields, and is ${kindOf(v)}`);
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new InputError(`${where} has a field it does not take: ${extra.slice(0, 3).map((k) => `"${clean(k, 40)}"`).join(', ')}. It takes: ${allowed.join(', ')}`);
  return v;
}
function list(v, where, max, each) {
  if (v == null) return { items: [], dropped: 0 };
  if (!Array.isArray(v)) throw new InputError(`${where} must be a list, and is ${kindOf(v)}`);
  // A list is cut before its items are read: a long list costs nothing past the cut.
  const hard = Math.max(max * 3, 10);
  if (v.length > hard) throw new InputError(`${where} has ${v.length} entries; it takes ${max}`);
  const items = [];
  v.forEach((x, i) => { const out = each(x, `${where}[${i}]`); if (out != null) items.push(out); });
  return { items: items.slice(0, max), dropped: Math.max(0, items.length - max) };
}
function choice(v, allowed, where, { optional = true, dontMind = false } = {}) {
  if (v == null || v === '') { if (optional) return null; throw new InputError(`${where} is missing. One of: ${allowed.join(', ')}`); }
  if (typeof v !== 'string') throw new InputError(`${where} must be one of: ${allowed.join(', ')}; it is ${kindOf(v)}`);
  if (dontMind && v === DONT_MIND) return DONT_MIND;
  if (!allowed.includes(v)) throw new InputError(`${where} is "${clean(v, 40)}", and must be one of: ${[...allowed, ...(dontMind ? [DONT_MIND] : [])].join(', ')}`);
  return v;
}
const words = (v, where, max = LIMITS.line) => {
  if (v != null && typeof v !== 'string') throw new InputError(`${where} must be words, and is ${kindOf(v)}`);
  return clean(v, max);
};
const bool = (v, where) => {
  if (v == null) return null;
  if (typeof v !== 'boolean') throw new InputError(`${where} must be true or false`);
  return v;
};

// A reason that is only an opinion ("clean", "modern", "very professional") says nothing about
// what is on the screen. The prompt asks once what makes it so; so does the chat.
const OPINION = new Set(['clean', 'modern', 'professional', 'nice', 'simple', 'sleek', 'fresh', 'good', 'great', 'cool', 'slick', 'elegant', 'minimal', 'minimalist', 'beautiful', 'classy', 'stylish', 'attractive', 'pretty', 'lovely', 'polished', 'crisp', 'sharp', 'smart', 'contemporary', 'timeless', 'premium', 'friendly', 'fun', 'awesome', 'amazing', 'trustworthy', 'credible', 'serious', 'tidy', 'neat', 'pleasant', 'calm', 'bold', 'dated', 'old', 'ugly', 'cheap', 'busy', 'boring', 'cluttered', 'messy', 'bad', 'awful', 'tacky', 'corporate', 'generic', 'bland', 'outdated', 'nice-looking']);
const FILLER = new Set(['very', 'really', 'so', 'quite', 'it', 'its', 'it s', 'is', 'looks', 'look', 'feels', 'feel', 'just', 'and', 'the', 'a', 'i', 'like', 'love', 'too', 'very', 'super', 'overall', 'nice', 'design', 'site', 'website', 'page', 'pretty', 'kind', 'of', 'sort', 'but', 'also']);
export function bareOpinion(note) {
  const ws = fold(note).split(' ').filter(Boolean);
  if (!ws.length || ws.length > 5) return null;
  const opinions = ws.filter((w) => OPINION.has(w));
  if (!opinions.length || !ws.every((w) => OPINION.has(w) || FILLER.has(w))) return null;
  return opinions[0];
}

// ---------------------------------------------------------------------------------------------
// One site, liked or turned down.
// ---------------------------------------------------------------------------------------------
function site(x, where, liked) {
  const f = fields(x, ['url', 'name', 'description', 'because', 'not_this'], where);
  const givenUrl = words(f.url, `${where}.url`, 300);
  const url = givenUrl ? address(givenUrl) : null;
  const out = {
    ...(url ? { url } : {}),
    ...(words(f.name, `${where}.name`, LIMITS.word) ? { name: words(f.name, `${where}.name`, LIMITS.word) } : {}),
    // An address that is not one (a private host, a sign-in, a port) is kept as words, never as a link.
    ...((() => { const d = [words(f.description, `${where}.description`), givenUrl && !url ? `Given as "${givenUrl}", which is not a public web address.` : ''].filter(Boolean).join(' '); return d ? { description: d } : {}; })()),
    because: list(f.because, `${where}.because`, 4, (r, w) => {
      const g = fields(r, ['aspect', 'note'], w);
      const note = words(g.note, `${w}.note`);
      if (!note) return null;
      return { aspect: choice(g.aspect, ASPECTS, `${w}.aspect`, { optional: false }), note };
    }).items,
  };
  if (liked) { const n = words(f.not_this, `${where}.not_this`); if (n) out.not_this = n; }
  // An address that is not one is kept as words, never as an address, and never guessed.
  if (givenUrl && !url) out.description = out.description || `Named as "${givenUrl}", which is not a full web address.`;
  if (!out.url && !out.description) out.description = out.name ? `${out.name}, named without an address.` : '';
  if (!out.url && !out.description && !out.name) return null;
  return out;
}

function rule(x, where) {
  const f = fields(x, ['text', 'kind', 'section', 'scope'], where);
  const text = words(f.text, `${where}.text`);
  if (!text) return null;
  return {
    text,
    kind: choice(f.kind, RULE_KINDS, `${where}.kind`, { optional: false }),
    ...(f.section != null ? { section: choice(f.section, SECTIONS, `${where}.section`) } : {}),
    ...(f.scope != null ? { scope: choice(f.scope, SCOPES, `${where}.scope`) } : {}),
  };
}

const ask = (about, text, opinion = false) => ({ about, ask: text, opinion });

// Addresses of pages elsewhere that say who someone is: kept as given when they are public web
// addresses; anything else is kept as words, to be asked about, and never written as an address.
function profilesOf(v, where, key) {
  const given = list(v, where, 5, (x, w) => words(x, w, 300) || null).items;
  const ok = [...new Set(given.map(address).filter(Boolean))];
  const bad = given.filter((g) => !address(g));
  return { ...(ok.length ? { [key]: ok } : {}), ...(bad.length ? { [`${key}_not_addresses`]: bad } : {}) };
}
// A person goes in by name: "the team", "our staff" or the company itself is no person, and is
// what a site without a named writer says already.
const NO_PERSON = /^(the\s+|our\s+)?(team|whole team|staff|editors?|editorial team|marketing( team)?|everyone|us|we|company|office|admin)$/i;
function personName(v, where) {
  const name = words(v, where, LIMITS.word);
  if (name && NO_PERSON.test(name.trim())) throw new InputError(`${where} is "${name}": a person goes here by name, as they want it shown. A team is no person; leave it out if they named nobody`);
  return name;
}
// The one person the site should name, as the person answering gave them. A name is never
// guessed: with no name there is no person.
function personOf(v) {
  if (v == null) return {};
  const f = fields(v, ['name', 'job_title', 'profiles', 'signs_articles'], 'reading.person');
  const name = personName(f.name, 'reading.person.name');
  if (!name) return {};
  const job = words(f.job_title, 'reading.person.job_title', LIMITS.word);
  const signs = bool(f.signs_articles, 'reading.person.signs_articles');
  return { person: { name, ...(job ? { job_title: job } : {}), ...profilesOf(f.profiles, 'reading.person.profiles', 'profiles'), ...(signs != null ? { signs_articles: signs } : {}) } };
}

// Who wrote a case study: a named person, as the person answering gave them.
function writerOf(v, where) {
  if (v == null) return null;
  const f = fields(v, ['name', 'job_title', 'profiles'], where);
  const name = personName(f.name, `${where}.name`);
  if (!name) return null;
  const job = words(f.job_title, `${where}.job_title`, LIMITS.word);
  return { name, ...(job ? { job_title: job } : {}), ...profilesOf(f.profiles, `${where}.profiles`, 'profiles') };
}
// The case studies a reading leaves without the day they were first published or who wrote
// them: search engines and AI assistants read both, and only the company can give them.
const caseStudiesLacking = (proof) => (proof || []).filter((p) => p.type === 'case_study' && p.may_show !== 'no' && (!p.published || !p.author));

// ---------------------------------------------------------------------------------------------
// The questions.
// ---------------------------------------------------------------------------------------------
export const QUESTIONS = [
  {
    n: 1, part: 'The business',
    words: () => 'Your company\'s name, the address of its present site if it has one, and what it does, in one sentence.',
    reading: { name: 'the company\'s name', current_site: 'the present site\'s web address, only if they gave one', one_liner: 'what it does, in one sentence, in their words' },
    required: 'a brief needs the company\'s name and what it does',
    read(r) {
      const f = fields(r, ['name', 'current_site', 'one_liner'], 'reading');
      const given = words(f.current_site, 'reading.current_site', 300);
      const site = given ? address(given) : null;
      return { name: words(f.name, 'reading.name', LIMITS.word), one_liner: words(f.one_liner, 'reading.one_liner', LIMITS.sentence), ...(site ? { current_site: site } : {}), ...(given && !site ? { site_not_an_address: given } : {}) };
    },
    thin(a) {
      if (!a.name) return ask('name', 'What is the company called?');
      if (!a.one_liner) return ask('one_liner', 'And what does it do, in one sentence a stranger would understand?');
      if (a.site_not_an_address) return ask('current_site', `"${a.site_not_an_address}" doesn't read as a web address. What is the address of the present site, if it has one?`);
      return null;
    },
    complete: (a) => Boolean(a?.name && a?.one_liner),
  },
  {
    n: 2, part: 'The business',
    words: (ctx) => `Your job. ${ctx.isDecider ? 'You were named as the one person who approves the design.' : `You were invited as one of the people whose views count; the ${ctx.deciderRole} approves the design.`}`,
    reading: { role: 'their job, never their name', lens: `the field their job covers: ${LENSES.join(', ')} (owner or director: commercial; marketing: brand; practises what is sold: subject_expert; sales or client services: sales; office or operations: operations; IT or the website: technical; legal or compliance: legal)` },
    read(r) {
      const f = fields(r, ['role', 'lens'], 'reading');
      return { role: words(f.role, 'reading.role', LIMITS.word), lens: choice(f.lens, LENSES, 'reading.lens') };
    },
    thin: (a) => (!a.role ? ask('role', 'What is your job there? A title is enough; no name.') : !a.lens ? ask('lens', 'Is that mainly running the business, marketing, doing the work itself, selling, operations, IT, or legal?') : null),
    complete: (a) => Boolean(a?.role),
  },
  {
    n: 3, part: 'The business',
    words: () => 'Who must the site win over? Their job or kind of person, what they want, and what worries them. Are they new to your field, familiar with it, or specialists?',
    reading: { buyers: 'a list, the main buyer first, up to three: {label, wants, worries, knows_the_field: new | familiar | specialist}' },
    required: 'a brief needs one buyer and what they want',
    read(r) {
      const f = fields(r, ['buyers'], 'reading');
      const { items, dropped } = list(f.buyers, 'reading.buyers', 3, (b, w) => {
        const g = fields(b, ['label', 'wants', 'worries', 'knows_the_field'], w);
        const label = words(g.label, `${w}.label`);
        if (!label) return null;
        return { label, wants: words(g.wants, `${w}.wants`, LIMITS.sentence), worries: words(g.worries, `${w}.worries`, LIMITS.sentence), knows: choice(g.knows_the_field, ['new', 'familiar', 'specialist'], `${w}.knows_the_field`) };
      });
      return { buyers: items, dropped };
    },
    thin(a) {
      if (!a.buyers.length) return ask('buyers', 'Who is the one kind of person the site most needs to win over?');
      const b = a.buyers.find((x) => !x.wants);
      if (b) return ask('wants', `What do ${b.label} want from you, when they come to the site?`);
      if (a.buyers.some((x) => !x.knows)) return ask('knows_the_field', 'Are they new to your field, familiar with it, or specialists?');
      return null;
    },
    complete: (a) => Boolean(a?.buyers?.some((b) => b.wants)),
  },
  {
    n: 4, part: 'The business',
    words: () => 'The one thing a visitor should do: phone you, book a call, ask for a demo, ask for a quote, fill in a form, subscribe, download something, or buy. One other thing, if there is one. And where should enquiries from the site land: an email inbox, your CRM, another system, or not decided? Then, once a buyer gets in touch: what happens first, and roughly how long does each step take? Which email address and phone number should a buyer use, and how soon do you reply?',
    reading: {
      primary_action: `{type: ${ACTIONS.join(' | ')}, label: what the button would say}`, secondary_actions: 'a list of up to two, the same shape', lead_delivery: DELIVERY.join(' | '),
      first_steps: 'a list of up to six, in order, from the buyer\'s first contact: {step: what happens, from the buyer\'s side, in their words, takes: how long it takes, only as they said it}',
      contact: '{email: the address a buyer should write to, only as they gave it, phone: the number, only as they gave it, reply_time: how soon they answer, as they said it}',
    },
    read(r) {
      const f = fields(r, ['primary_action', 'secondary_actions', 'lead_delivery', 'first_steps', 'contact'], 'reading');
      const action = (x, w) => { const g = fields(x, ['type', 'label'], w); const type = choice(g.type, ACTIONS, `${w}.type`); return type ? { type, label: words(g.label, `${w}.label`, LIMITS.word) || null } : null; };
      const c = fields(f.contact, ['email', 'phone', 'reply_time'], 'reading.contact');
      const email = words(c.email, 'reading.contact.email', 254);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError(`reading.contact.email is "${email}", which is not an email address. Pass it only as a whole address they gave; or leave it out, and the server asks.`);
      const phone = words(c.phone, 'reading.contact.phone', 40);
      const replyTime = words(c.reply_time, 'reading.contact.reply_time', LIMITS.word);
      return {
        primary: f.primary_action == null ? null : action(f.primary_action, 'reading.primary_action'),
        secondary: list(f.secondary_actions, 'reading.secondary_actions', 2, action).items,
        lead_delivery: choice(f.lead_delivery, DELIVERY, 'reading.lead_delivery') || 'not_decided',
        first_steps: list(f.first_steps, 'reading.first_steps', 6, (x, w) => {
          const g = fields(x, ['step', 'takes'], w);
          const step = words(g.step, `${w}.step`);
          if (!step) return null;
          const takes = words(g.takes, `${w}.takes`, LIMITS.word);
          return { step, ...(takes ? { takes } : {}) };
        }).items,
        contact: { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(replyTime ? { reply_time: replyTime } : {}) },
      };
    },
    thin(a) {
      if (a.primary && !a.primary.label) return ask('label', 'What should the button say?');
      if (a.secondary.some((s) => !s.label)) return ask('label', 'And what should the second button say?');
      // What an assistant is asked for a buyer: how it starts, and how to reach the business.
      if (!a.first_steps?.length) return ask('first_steps', 'Once a buyer gets in touch, what happens first, and roughly how long does each step take?');
      if (!a.contact?.email && !a.contact?.phone) return ask('contact', 'Which email address and phone number should a buyer use, and how soon do you reply?');
      const untimed = a.first_steps.find((x) => !x.takes);
      if (untimed) return ask('takes', `Roughly how long does "${untimed.step}" take?`);
      return null;
    },
  },
  {
    n: 5, part: 'The business',
    words: () => 'What you sell: up to five things, a few words each, the most important first. And what it costs: your prices or a starting price, or are prices given on request? Is anything free at the start?',
    reading: {
      offers: 'a list, most important first: {name: their few words, one_liner: the same as a short sentence}',
      pricing: '{published: true when they state prices a buyer may see, false when prices are on request; line: their prices, or how a price is reached, in one sentence of their words; free_first: anything a buyer gets free at the start, as they said it}',
    },
    required: 'a brief needs at least one thing the company sells',
    read(r) {
      const f = fields(r, ['offers', 'pricing'], 'reading');
      const { items, dropped } = list(f.offers, 'reading.offers', 5, (o, w) => {
        const g = fields(o, ['name', 'one_liner'], w);
        const name = words(g.name, `${w}.name`);
        return name ? { name, one_liner: words(g.one_liner, `${w}.one_liner`, LIMITS.sentence) || name } : null;
      });
      const p = fields(f.pricing, ['published', 'line', 'free_first'], 'reading.pricing');
      const pricing = { published: bool(p.published, 'reading.pricing.published'), line: words(p.line, 'reading.pricing.line', LIMITS.sentence), free_first: words(p.free_first, 'reading.pricing.free_first', LIMITS.sentence) };
      const given = pricing.published != null || pricing.line || pricing.free_first;
      return { offers: items, dropped, ...(given ? { pricing } : {}) };
    },
    thin(a) {
      if (!a.offers.length) return ask('offers', 'What is the main thing you sell, in a few words?');
      // What an assistant is asked for a buyer first: what it costs.
      if (!a.pricing || a.pricing.published == null) return ask('pricing', 'What does it cost: your prices, a starting price, or are prices given on request?');
      if (a.pricing.published && !a.pricing.line) return ask('pricing', 'What are the prices, in a line a buyer could quote?');
      return null;
    },
    complete: (a) => Boolean(a?.offers?.length),
  },
  {
    n: 6, part: 'The business',
    words: () => 'What would make a stranger believe you: figures, named clients, case studies, testimonials, awards, press, partners, certificates, publications, years in business. Up to five. For each: may it be shown as it stands (yes), only after you check it (ask first), or not at all (no)? If a public page proves it, its address. For each case study: the day it was first published, and who wrote it (their name as it should be shown, their job, and a public profile of theirs if they want it linked).',
    reading: { proof: `a list of up to five: {type: ${PROOF_TYPES.join(' | ')}, text, may_show: yes | confirm_first | no, source_url: only an address they gave, note: where it comes from when no page proves it, published: on a case study only, the day it was first published as YYYY-MM-DD, only a day they gave whole (year, month and day), author: on a case study only, {name: as they gave it, job_title, profiles: only addresses they gave}, a named person who wrote it, never "the team"}` },
    read(r) {
      const f = fields(r, ['proof'], 'reading');
      const { items, dropped } = list(f.proof, 'reading.proof', 5, (p, w) => {
        const g = fields(p, ['type', 'text', 'may_show', 'source_url', 'note', 'published', 'author'], w);
        const text = words(g.text, `${w}.text`, LIMITS.sentence);
        if (!text) return null;
        const type = choice(g.type, PROOF_TYPES, `${w}.type`, { optional: false });
        const given = words(g.source_url, `${w}.source_url`, 300);
        const url = given ? address(given) : null;
        // The day a case study was first published, and who wrote it: on a case study alone.
        const day = words(g.published, `${w}.published`, 20);
        if (day && type !== 'case_study') throw new InputError(`${w}.published: only a case study takes the day it was first published`);
        if (day && !realDay(day)) throw new InputError(`${w}.published is "${day}": write the day as YYYY-MM-DD, a day on the calendar, and only a day they gave whole`);
        const author = writerOf(g.author, `${w}.author`);
        if (author && type !== 'case_study') throw new InputError(`${w}.author: only a case study takes who wrote it`);
        const note = [words(g.note, `${w}.note`, LIMITS.sentence), given && !url ? `Source given as "${given}", which is not a full web address.` : ''].filter(Boolean).join(' ');
        return { type, text, may_show: choice(g.may_show, MAY_SHOW, `${w}.may_show`), ...(url ? { source_url: url } : {}), ...(note ? { note } : {}), ...(day ? { published: day } : {}), ...(author ? { author } : {}) };
      });
      return { proof: items, dropped };
    },
    // One follow-up: whether an item may be shown, and the day and the writer of each case
    // study that lacks them.
    thin(a) {
      const asks = [];
      const p = a.proof.find((x) => !x.may_show);
      if (p) asks.push(`"${p.text}": may it be shown as it stands, only after you check it, or not at all?`);
      const cases = caseStudiesLacking(a.proof);
      if (cases.length) {
        const which = cases.map((c) => `"${c.text}"`).join('; ');
        const want = [cases.some((c) => !c.published) && 'on what day it was first published', cases.some((c) => !c.author) && 'who wrote it: a named person, not "the team", with their job and a public profile if they want it linked'].filter(Boolean).join(', and ');
        asks.push(`${cases.length > 1 ? `For each case study (${which})` : `For the case study ${which}`}: ${want}? Search engines and AI assistants trust a case study that has both. If there is none, say so.`);
      }
      return asks.length ? ask(p ? 'may_show' : 'case_study', asks.join(' Then: ')) : null;
    },
  },
  {
    n: 7, part: 'The business',
    words: () => 'What exists already. A logo? Photos of your own? Brand colours: keep them exactly, freshen them, start again, or you have none? And should articles that you publish elsewhere appear on the site by themselves: through Yomli, through another feed, no, or not decided? Is there one person the site should name, such as the founder or your lead expert? If so: their name as they want it shown, their job, a public profile of theirs if they want it linked, and whether they sign your articles. And the addresses of the company\'s own pages elsewhere, such as its LinkedIn page.',
    reading: { logo: 'have | need | unknown', photos: 'have_own | need | none_wanted | unknown', brand_colours: `{policy: keep_exact | evolve | replace | none_exist | ${DONT_MIND}, colours: six-digit codes such as #0A6B4D, named: anything else they call them}`, articles_feed: FEEDS.join(' | '), brand_guidelines: 'have | none | unknown (unknown unless they said)', person: '{name: as they gave it, job_title, profiles: only addresses they gave, signs_articles: true only if they said this person signs the articles}, only if they named someone; never a name they did not give', company_profiles: 'a list of up to five addresses of the company\'s own pages elsewhere, only addresses they gave' },
    read(r) {
      const f = fields(r, ['logo', 'photos', 'brand_colours', 'articles_feed', 'brand_guidelines', 'person', 'company_profiles'], 'reading');
      const bc = fields(f.brand_colours, ['policy', 'colours', 'named'], 'reading.brand_colours');
      const policy = f.brand_colours == null ? null : choice(bc.policy, ['keep_exact', 'evolve', 'replace', 'none_exist'], 'reading.brand_colours.policy', { dontMind: true });
      const colours = list(bc.colours, 'reading.brand_colours.colours', 6, (c, w) => {
        const s = words(c, w, 20);
        if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw new InputError(`${w} is "${s}": a colour goes here only as six hex digits after #, such as #0A6B4D. Anything else goes under named`);
        return s.toUpperCase();
      }).items;
      const named = list(bc.named, 'reading.brand_colours.named', 6, (c, w) => words(c, w, LIMITS.word) || null).items;
      return {
        logo: choice(f.logo, ['have', 'need', 'unknown'], 'reading.logo') || 'unknown',
        photos: choice(f.photos, ['have_own', 'need', 'none_wanted', 'unknown'], 'reading.photos') || 'unknown',
        brand_guidelines: choice(f.brand_guidelines, ['have', 'none', 'unknown'], 'reading.brand_guidelines') || 'unknown',
        brand_colours: policy && policy !== DONT_MIND ? { policy, ...(colours.length ? { colours } : {}), ...(named.length ? { named } : {}) } : null,
        articles_feed: choice(f.articles_feed, FEEDS, 'reading.articles_feed') || 'not_decided',
        ...personOf(f.person),
        ...profilesOf(f.company_profiles, 'reading.company_profiles', 'company_profiles'),
      };
    },
    // One follow-up, for all that is open: a named person's job; an address that is not one;
    // and what search engines and AI assistants read that only the company can give: its own
    // pages elsewhere, and who writes its articles.
    thin(a) {
      const asks = [];
      if (a.person && !a.person.job_title) asks.push(`What is ${a.person.name}'s job, as the site should show it?`);
      const bad = a.person?.profiles_not_addresses?.[0] || a.company_profiles_not_addresses?.[0];
      if (bad) asks.push(`"${bad}" doesn't read as a web address. What is the address of that page?`);
      const facts = [
        !a.company_profiles?.length && !a.company_profiles_not_addresses?.length && 'the addresses of the company\'s own pages elsewhere, such as its LinkedIn page',
        !a.person ? 'who writes your articles: their name as it should be shown, and their job (a named person, not "the team")'
          : a.person.signs_articles !== true ? `whether ${a.person.name} writes your articles, or else who does: their name and job (a named person, not "the team")` : null,
      ].filter(Boolean);
      if (facts.length) asks.push(`Search engines and AI assistants read ${facts.length > 1 ? 'two things' : 'one thing'} only you can give: ${facts.join('; and ')}. If there is none, say so.`);
      return asks.length ? ask(a.person && !a.person.job_title ? 'person' : bad ? 'profiles' : 'schema_facts', asks.join(' ')) : null;
    },
  },
  {
    n: 8, part: 'What you like, and what you would turn down',
    words: () => 'One to three websites you like, from any field. A name or a description will do when you have no address. For each: what exactly you like about it. Then picture your own company\'s name on that page: what would feel wrong, or what would you leave behind?',
    reading: { sites: `a list of up to three: {url: only an address they gave, name, description: when there is no address, because: [{aspect: ${ASPECTS.join(' | ')}, note: their reason}], not_this: what would feel wrong with their name on it}` },
    read(r) {
      const f = fields(r, ['sites'], 'reading');
      const { items, dropped } = list(f.sites, 'reading.sites', 3, (x, w) => site(x, w, true));
      return { sites: items, dropped };
    },
    thin(a, ctx) {
      const none = a.sites.find((s) => !s.because.length);
      if (none) return ask('because', `What exactly do you like about ${label(none)}?`);
      if (ctx.opinionsLeft > 0) for (const s of a.sites) for (const b of s.because) { const w = bareOpinion(b.note); if (w) return ask('because', `You said ${label(s)} is "${b.note}". What on the screen makes it ${w}?`, true); }
      const nothing = a.sites.find((s) => !s.not_this);
      if (nothing) return ask('not_this', `Picture your own company's name on ${label(nothing)}: what would feel wrong, or what would you leave behind?`);
      return null;
    },
  },
  {
    n: 9, part: 'What you like, and what you would turn down',
    words: () => 'One or two sites, or kinds of site, that you would be embarrassed to resemble, and what makes them so.',
    reading: { sites: `a list of up to two: {url, name, description: a kind of site in their words, because: [{aspect, note}]}` },
    read(r) {
      const f = fields(r, ['sites'], 'reading');
      const { items, dropped } = list(f.sites, 'reading.sites', 2, (x, w) => site(x, w, false));
      return { sites: items, dropped };
    },
    thin(a, ctx) {
      const none = a.sites.find((s) => !s.because.length);
      if (none) return ask('because', `What makes ${label(none)} embarrassing to resemble?`);
      if (ctx.opinionsLeft > 0) for (const s of a.sites) for (const b of s.because) { const w = bareOpinion(b.note); if (w) return ask('because', `You said ${label(s)} is "${b.note}". What on the screen makes it ${w}?`, true); }
      return null;
    },
  },
  {
    n: 10, part: 'What you like, and what you would turn down',
    words: (ctx) => (ctx.hasSite ? 'Your present site: one thing to keep, and one thing to lose.' : 'If you have a present site: one thing to keep, and one thing to lose. If you have none, say so and we go on.'),
    reading: { keep: 'a list of up to three things to keep', lose: 'a list of up to three things to lose' },
    read(r) {
      const f = fields(r, ['keep', 'lose'], 'reading');
      const each = (x, w) => words(x, w) || null;
      return { keep: list(f.keep, 'reading.keep', 3, each).items, lose: list(f.lose, 'reading.lose', 3, each).items };
    },
    thin: () => null,
  },
  {
    n: 11, part: 'What you like, and what you would turn down',
    words: () => 'Six quick choices, in one message; answer in one line, and say "don\'t mind" to any. (a) The page: light, or dark? (b) Each screen: one idea with room around it, or a lot to scan? (c) Colour: quiet, or bold? (d) Pictures: photos of your own people; photos of your work, product or place; charts and diagrams; drawings; or almost none, and let the words carry it? (e) Movement on the page: none, or a little? (f) The first thing a stranger sees: one sentence that says what you stand for; a picture beside a few words; one striking figure; your latest article; or what you did for a customer? Then: which one or two of these would you fight for?',
    reading: {
      scheme: `light | dark | mixed (only if they ask for a dark top on a light page) | ${DONT_MIND}`,
      density: `airy (one idea) | dense (a lot to scan) | balanced (only if they say in between) | ${DONT_MIND}`,
      saturation: `muted (quiet) | vivid (bold) | moderate (only if they say in between) | ${DONT_MIND}`,
      imagery: `a list, most wanted first, of ${PICTURES.join(' | ')}; charts and diagrams are data_visualisation and diagram; drawings are illustration; "almost none" is typographic; or "${DONT_MIND}"`,
      motion: `none | subtle (a little) | expressive (only if they ask for a lot) | ${DONT_MIND}`,
      hero: `statement (one sentence) | split_media (a picture beside words) | data_led (a figure) | editorial_lead (latest article) | proof_led (a customer's result) | ${DONT_MIND}`,
      fight_for: 'a list of the one or two they would fight for, by key: scheme, density, saturation, imagery, motion, hero',
    },
    read(r) {
      const f = fields(r, ['scheme', 'density', 'saturation', 'imagery', 'motion', 'hero', 'fight_for'], 'reading');
      const out = {};
      for (const k of Object.keys(CHOICES)) out[k] = choice(f[k], CHOICES[k], `reading.${k}`, { dontMind: true }) || DONT_MIND;
      if (f.imagery === DONT_MIND || f.imagery == null) out.imagery = DONT_MIND;
      else {
        const kinds = list(f.imagery, 'reading.imagery', 4, (x, w) => choice(x, PICTURES, w, { optional: false })).items;
        out.imagery = kinds.length ? [...new Set(kinds)] : DONT_MIND;
      }
      out.fight_for = f.fight_for == null ? null : [...new Set(list(f.fight_for, 'reading.fight_for', 2, (x, w) => choice(x, [...Object.keys(CHOICES), 'imagery'], w, { optional: false })).items)];
      return out;
    },
    thin(a) {
      if (a.fight_for == null) return ask('fight_for', 'Which one or two of these would you fight for?');
      const empty = (a.fight_for || []).filter((k) => a[k] === DONT_MIND);
      if (empty.length) return ask('fight_for', `You'd fight for the ${empty.join(' and ')}, but said you don't mind it. Which way would you fight for?`);
      return null;
    },
  },
  {
    n: 12, part: 'What you like, and what you would turn down',
    words: (ctx) => `Your voice. Write one sentence about ${ctx.company || 'the company'} three ways: (1) plain and friendly, (2) businesslike, (3) formal and reserved, written about the firm from outside. Ask which sounds most like them. In the same message write its main claim three ways: (1) modest, letting the evidence speak, (2) confident, (3) bold. Ask which.`,
    reading: { voice: `plain | businesslike | formal | ${DONT_MIND}`, claim: `modest | confident | bold | ${DONT_MIND}` },
    read(r) {
      const f = fields(r, ['voice', 'claim'], 'reading');
      return { voice: choice(f.voice, ['plain', 'businesslike', 'formal'], 'reading.voice', { dontMind: true }) || DONT_MIND, claim: choice(f.claim, ['modest', 'confident', 'bold'], 'reading.claim', { dontMind: true }) || DONT_MIND };
    },
    thin: () => null,
  },
  {
    n: 13, part: 'Rules',
    words: () => 'What must the site have? And what must it never have, show or say, pictures and words included? As many as matter, up to five of each. Then: of everything you have said, which three at most would you walk away over?',
    reading: {
      must_haves: `a list of up to five: {text: in their words, kind: ${RULE_KINDS.join(' | ')}, section: the home section it asks for, if it is one (${SECTIONS.join(', ')}), scope: every_page | home_page | any_page, if they said where}`,
      must_nots: 'the same shape, up to five; a kind of picture never wanted goes under pictures_never instead, a word never used under words_never',
      pictures_never: 'a list of kinds of picture they never want to see',
      words_never: 'a list of words or phrases the company never uses',
      walk_away: `up to three, from: "m1".."m5" (a must-have, by its place), "n1".."n5" (a must-not), or ${WALK_AWAY.join(', ')}`,
    },
    read(r) {
      const f = fields(r, ['must_haves', 'must_nots', 'pictures_never', 'words_never', 'walk_away'], 'reading');
      const haves = list(f.must_haves, 'reading.must_haves', 5, rule);
      const nots = list(f.must_nots, 'reading.must_nots', 5, rule);
      const each = (x, w) => words(x, w) || null;
      const refs = [...Object.keys(CHOICES), 'imagery', 'voice', 'claim', 'brand_colours', 'pictures_never'];
      const walk = f.walk_away == null ? [] : list(f.walk_away, 'reading.walk_away', 6, (x, w) => {
        const s = words(x, w, 20);
        if (/^[mn][1-5]$/.test(s) || refs.includes(s)) return s;
        throw new InputError(`${w} is "${s}": name a must-have as m1 to m5, a must-not as n1 to n5, or one of ${refs.join(', ')}`);
      }).items;
      return { must_haves: haves.items, must_nots: nots.items, dropped: haves.dropped + nots.dropped, pictures_never: list(f.pictures_never, 'reading.pictures_never', 6, each).items, words_never: list(f.words_never, 'reading.words_never', 10, each).items, walk_away: [...new Set(walk)] };
    },
    thin(a) {
      if (a.walk_away.length > 3) return ask('walk_away', `That's ${a.walk_away.length}. If you had to choose, which three at most would you walk away over?`);
      const missing = a.walk_away.find((ref) => (ref[0] === 'm' && /\d/.test(ref) && !a.must_haves[Number(ref[1]) - 1]) || (ref[0] === 'n' && /\d/.test(ref) && !a.must_nots[Number(ref[1]) - 1]));
      if (missing) return ask('walk_away', `Which of the rules did you mean by ${missing}?`);
      return null;
    },
  },
];

export const byNumber = (n) => QUESTIONS.find((q) => q.n === n);

function label(s) {
  return s.name ? `"${s.name}"` : s.url ? s.url : s.description ? `"${s.description.slice(0, 60)}"` : 'that site';
}
