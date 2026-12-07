// One person's interview: follow-ups by rule and their caps, resuming, going back, readings
// that must quote the person, and readings the server will not take.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { server, call } from './helpers.js';
import { createIntake } from '../src/intake.js';

const Q1 = { question: 1, said: 'Fernhollow Bakery. Sourdough for cafes in town.', reading: { name: 'Fernhollow Bakery', one_liner: 'Sourdough for cafes in town.' } };
const Q4 = { question: 4, said: 'Ask for a quote, to email. First we talk about what you need, then a week of trial deliveries. Write to orders@fernhollow.example, we answer the same day.', reading: { primary_action: { type: 'get_quote', label: 'Ask for a quote' }, lead_delivery: 'email', first_steps: [{ step: 'A talk about what you need', takes: 'a few minutes' }, { step: 'Trial deliveries', takes: 'a week' }], contact: { email: 'orders@fernhollow.example', reply_time: 'the same day' } } };
const Q5 = { question: 5, said: 'Sourdough, delivered daily. We price by the size of the daily order, on request.', reading: { offers: [{ name: 'Daily sourdough', one_liner: 'Delivered by seven.' }], pricing: { published: false, line: 'We price by the size of the daily order.' } } };

function fresh() {
  const srv = server();
  const made = createIntake(srv.store, { label: 'Fernhollow Bakery', deciderRole: 'Owner', today: srv.clock.today(), testData: true });
  const ask = (tool, args) => call(srv.handle, made.code, tool, args);
  return { srv, made, ask };
}

// Answers questions 1 to 7 plainly, so a test can start at the question it is about.
async function through7(ask) {
  await ask('answer', Q1);
  await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'commercial' } });
  await ask('answer', { question: 3, said: 'Cafe owners who want bread by seven.', reading: { buyers: [{ label: 'Cafe owners', wants: 'Bread delivered by seven.', knows_the_field: 'familiar' }] } });
  await ask('answer', Q4);
  await ask('answer', Q5);
  await ask('answer', { question: 6, said: 'Nothing yet.', skipped: true });
  await ask('answer', { question: 7, said: 'Logo yes. No photos. Colours I do not mind. No articles.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' }, articles_feed: 'none' } });
  // The follow-up asks for the pages elsewhere and who writes the articles; none is an answer.
  await ask('answer', { question: 7, said: 'None.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' }, articles_feed: 'none' } });
}

test('a new conversation is told the first question and how to run the interview', async () => {
  const { ask } = fresh();
  const r = await ask('start_interview');
  assert.equal(r.data.state, 'new');
  assert.equal(r.data.question.number, 1);
  assert.equal(r.data.you_are.approves_the_design, true);
  assert.ok(r.data.how_to_run_it.some((l) => /Never open, fetch or describe a site/.test(l)));
});

test('only the current question can be answered', async () => {
  const { ask } = fresh();
  const r = await ask('answer', { question: 3, said: 'Cafes.', reading: { buyers: [{ label: 'Cafes', wants: 'Bread.' }] } });
  assert.equal(r.ok, false);
  assert.match(r.message, /current question is 1/);
});

test('a skipped question the brief needs is asked once more, then accepted as skipped', async () => {
  const { ask } = fresh();
  const a = await ask('answer', { question: 1, said: 'skip', skipped: true });
  assert.ok(a.data.follow_up, 'asked once more');
  const b = await ask('answer', { question: 1, said: 'skip again', skipped: true });
  assert.equal(b.data.question.number, 2, 'then the interview goes on');
});

test('a thin answer gets one follow-up, and the answer after it is taken as it is', async () => {
  const { ask } = fresh();
  await ask('answer', Q1);
  await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'commercial' } });
  const a = await ask('answer', { question: 3, said: 'Cafes.', reading: { buyers: [{ label: 'Cafes' }] } });
  assert.match(a.data.follow_up.ask, /What do Cafes want/);
  const b = await ask('answer', { question: 3, said: 'Not sure.', reading: { buyers: [{ label: 'Cafes' }] } });
  assert.equal(b.data.question.number, 4, 'no second follow-up on one question');
});

test('a bare opinion about a liked site is followed up, at most three times in an interview', async () => {
  const { ask } = fresh();
  await through7(ask);
  const bare = (q) => ({ question: q, said: `Site ${q}. It is nice.`, reading: { sites: [{ name: `Site ${q}`, because: [{ aspect: 'overall_feel', note: 'nice' }] }] } });
  const a = await ask('answer', bare(8));
  assert.match(a.data.follow_up.ask, /What on the screen makes it/);
  await ask('answer', bare(8));
  const b = await ask('answer', bare(9));
  assert.ok(b.data.follow_up, 'second');
  await ask('answer', bare(9));
  // Questions 10 to 13, then back to 8 and 9 twice more: the cap is three in the interview.
  const r1 = await ask('revisit_question', { question: 8 });
  assert.equal(r1.data.question.number, 8);
  const c = await ask('answer', bare(8));
  assert.ok(c.data.follow_up, 'third');
  await ask('answer', bare(8));
  await ask('revisit_question', { question: 9 });
  const d = await ask('answer', bare(9));
  assert.equal(d.data.follow_up, undefined, 'no fourth');
});

test('a conversation that stops picks up where it was, with what was said so far', async () => {
  const { ask } = fresh();
  await ask('answer', Q1);
  const r = await ask('start_interview');
  assert.equal(r.data.state, 'resuming');
  assert.equal(r.data.question.number, 2);
  assert.ok(JSON.stringify(r.data.so_far).includes('Fernhollow Bakery'));
});

test('a pending follow-up survives a break: the new conversation asks it', async () => {
  const { ask } = fresh();
  await ask('answer', Q1);
  await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'commercial' } });
  await ask('answer', { question: 3, said: 'Cafes.', reading: { buyers: [{ label: 'Cafes' }] } });
  const r = await ask('start_interview');
  assert.ok(r.data.question.this_is_a_follow_up);
  assert.match(r.data.question.ask, /What do Cafes want/);
});

test('going back to a question replaces its answer and returns to the first open question', async () => {
  const { ask } = fresh();
  await ask('answer', Q1);
  await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'commercial' } });
  const back = await ask('revisit_question', { question: 1 });
  assert.equal(back.data.before.reading.name, 'Fernhollow Bakery');
  const r = await ask('answer', { question: 1, said: 'Fernhollow Bakehouse. Sourdough for cafes.', reading: { name: 'Fernhollow Bakehouse', one_liner: 'Sourdough for cafes.' } });
  assert.equal(r.data.question.number, 3);
  const later = await ask('revisit_question', { question: 9 });
  assert.equal(later.ok, false, 'a question not yet reached cannot be gone back to');
});

test('a reading takes only the fields and choices the question lists', async () => {
  const { ask } = fresh();
  const extra = await ask('answer', { question: 1, said: 'Fernhollow.', reading: { name: 'Fernhollow', one_liner: 'Bread.', founded: 1999 } });
  assert.equal(extra.ok, false);
  assert.match(extra.message, /founded/);
  await ask('answer', Q1);
  const lens = await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'chief' } });
  assert.equal(lens.ok, false);
  assert.match(lens.message, /commercial/);
  const deep = { a: {} };
  let n = deep.a;
  for (let i = 0; i < 2000; i++) { n.a = {}; n = n.a; }
  const nested = await ask('answer', { question: 2, said: 'Owner.', reading: deep });
  assert.equal(nested.ok, false, 'a deeply nested reading is refused, not a crash');
});

test('a colour is taken only as six hex digits; anything else goes under named', async () => {
  const { ask } = fresh();
  await through7(ask);
  await ask('revisit_question', { question: 7 });
  const r = await ask('answer', { question: 7, said: 'Our green.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'keep_exact', colours: ['green'] }, articles_feed: 'none' } });
  assert.equal(r.ok, false);
  assert.match(r.message, /six hex digits/);
});

async function toPlayback(ask) {
  await through7(ask);
  await ask('answer', { question: 8, said: 'The miller down the road: big photos of loaves.', reading: { sites: [{ name: 'The miller down the road', because: [{ aspect: 'imagery', note: 'Big photos of loaves.' }], not_this: 'Their prices on the home page.' }] } });
  await ask('answer', { question: 9, skipped: true });
  await ask('answer', { question: 10, skipped: true });
  await ask('answer', { question: 11, said: 'Light, airy, muted, photos of bread, no movement, a big photo. Fight for the photos.', reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['photo_places_things'], motion: 'none', hero: 'split_media', fight_for: ['imagery'] } });
  await ask('answer', { question: 12, said: 'Plain, modest.', reading: { voice: 'plain', claim: 'modest' } });
  return ask('answer', { question: 13, said: 'Never stock photos.', reading: { must_haves: [], must_nots: [], pictures_never: ['stock photos'] } });
}

test('readings between the lines must quote the person and touch only what they did not say', async () => {
  const { ask } = fresh();
  const last = await toPlayback(ask);
  assert.equal(last.ok, true, last.message);
  assert.match(last.data.next_step, /show_draft_brief/);
  const draft = await ask('show_draft_brief');
  assert.ok(draft.data.heard);
  assert.ok(draft.data.readings_you_may_offer.settings['/taste/layout/grid']);
  assert.equal(draft.data.readings_you_may_offer.settings['/taste/colour/scheme'], undefined, 'what they said is not open to a reading');

  const made = await ask('finish_my_brief', { confirmed: true, readings: [{ setting: '/taste/layout/grid', value: 'cards', because: 'they like neat boxes' }] });
  assert.equal(made.ok, false, 'words they never said');
  assert.match(made.message, /quote/i);
  const said = await ask('finish_my_brief', { confirmed: true, readings: [{ setting: '/taste/colour/scheme', value: 'dark', because: 'big photos of loaves' }] });
  assert.equal(said.ok, false, 'a setting they stated is theirs, not a reading');
  const bad = await ask('finish_my_brief', { confirmed: true, readings: [{ setting: '/taste/layout/grid', value: 'hexagons', because: 'big photos of loaves' }] });
  assert.equal(bad.ok, false, 'only the listed values');
  const key = await ask('finish_my_brief', { confirmed: true, key_messages: ['We are the best bakery in the country.'] });
  assert.equal(key.ok, false, 'a key message is theirs, word for word');
  const ok = await ask('finish_my_brief', { confirmed: true, readings: [{ setting: '/taste/layout/grid', value: 'asymmetric', because: 'Big photos of loaves.' }] });
  assert.equal(ok.ok, true, ok.message);
  const again = await ask('answer', { question: 1, said: 'x', reading: { name: 'X', one_liner: 'Y' } });
  assert.equal(again.ok, false, 'a handed-in brief is not changed in a chat');
  const st = await ask('start_interview');
  assert.equal(st.data.state, 'finished');
});

test('a brief cannot be handed in before every question is asked, or without agreement', async () => {
  const { ask } = fresh();
  await ask('answer', Q1);
  const early = await ask('finish_my_brief', { confirmed: true });
  assert.equal(early.ok, false);
  assert.match(early.message, /not yet asked/);
  const no = await ask('finish_my_brief', { confirmed: false });
  assert.equal(no.ok, false);
});
