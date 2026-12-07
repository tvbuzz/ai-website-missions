// A must-have no site built here can have is said as soon as it is given: in the reply to
// question 13, in the playback, after a pasted brief is read, and on the decision-maker's board.
// It stays in the brief as the person said it. Every company, person and answer is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { server, call } from './helpers.js';
import { createIntake } from '../src/intake.js';
import * as fennick from './pastes/fennick.js';

const FEED = 'Our Instagram feed on the home page';

function fresh(label = 'Fernhollow Bakery') {
  const srv = server();
  const made = createIntake(srv.store, { label, deciderRole: 'Owner', today: srv.clock.today(), testData: true });
  return { srv, made, ask: (tool, args) => call(srv.handle, made.code, tool, args) };
}

async function to12(ask) {
  await ask('answer', { question: 1, said: 'Fernhollow Bakery. Sourdough for cafes in town.', reading: { name: 'Fernhollow Bakery', one_liner: 'Sourdough for cafes in town.' } });
  await ask('answer', { question: 2, said: 'Owner.', reading: { role: 'Owner', lens: 'commercial' } });
  await ask('answer', { question: 3, said: 'Cafe owners who want bread by seven.', reading: { buyers: [{ label: 'Cafe owners', wants: 'Bread delivered by seven.', knows_the_field: 'familiar' }] } });
  await ask('answer', { question: 4, said: 'Ask for a quote, to email. First we talk about what you need, then a week of trial deliveries. Write to orders@fernhollow.example, we answer the same day.', reading: { primary_action: { type: 'get_quote', label: 'Ask for a quote' }, lead_delivery: 'email', first_steps: [{ step: 'A talk about what you need', takes: 'a few minutes' }, { step: 'Trial deliveries', takes: 'a week' }], contact: { email: 'orders@fernhollow.example', reply_time: 'the same day' } } });
  await ask('answer', { question: 5, said: 'Sourdough, delivered daily. We price by the size of the daily order, on request.', reading: { offers: [{ name: 'Daily sourdough', one_liner: 'Delivered by seven.' }], pricing: { published: false, line: 'We price by the size of the daily order.' } } });
  await ask('answer', { question: 6, said: 'Nothing yet.', skipped: true });
  await ask('answer', { question: 7, said: 'Logo yes. No photos. Colours I do not mind. No articles.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' }, articles_feed: 'none' } });
  // The follow-up asks for the pages elsewhere and who writes the articles; none is an answer.
  await ask('answer', { question: 7, said: 'None.', reading: { logo: 'have', photos: 'need', brand_colours: { policy: 'dont_mind' }, articles_feed: 'none' } });
  await ask('answer', { question: 8, said: 'The miller down the road: big photos of loaves.', reading: { sites: [{ name: 'The miller down the road', because: [{ aspect: 'imagery', note: 'Big photos of loaves.' }], not_this: 'Their prices on the home page.' }] } });
  await ask('answer', { question: 9, skipped: true });
  await ask('answer', { question: 10, skipped: true });
  await ask('answer', { question: 11, said: 'Light, airy, muted, photos of bread, no movement, a big photo. Fight for the photos.', reading: { scheme: 'light', density: 'airy', saturation: 'muted', imagery: ['photo_places_things'], motion: 'none', hero: 'split_media', fight_for: ['imagery'] } });
  await ask('answer', { question: 12, said: 'Plain, modest.', reading: { voice: 'plain', claim: 'modest' } });
}

test('question 13: a must-have we can\'t build is said at once, with why and what we can do instead, and is kept as the person said it', async () => {
  const { ask } = fresh();
  await to12(ask);
  const r = await ask('answer', { question: 13, said: 'Our Instagram feed on the home page. Never online ordering.', reading: { must_haves: [{ text: FEED, kind: 'integration', scope: 'home_page' }], must_nots: [{ text: 'Online ordering', kind: 'feature' }] } });
  assert.equal(r.ok, true, r.message);
  const c = r.data.notice.cannot_build;
  assert.deepEqual(c.items.map((i) => [i.must_have, i.what]), [[FEED, 'A live feed of posts from Instagram']]);
  assert.match(c.items[0].why, /runs no other company's code/);
  assert.match(c.items[0].we_can_instead[0], /^A link to your Instagram page/);
  assert.match(c.how, /Never drop one yourself/);
  assert.match(c.how, /revisit_question 13/);
  // The playback says it again, and the brief keeps the must-have; the ban is no such thing.
  const d = await ask('show_draft_brief');
  assert.deepEqual(d.data.cannot_build.items.map((i) => i.must_have), [FEED]);
  assert.match(d.data.how, /"cannot_build": what we can't build/);
  assert.deepEqual(d.data.brief.must_haves.map((m) => m.text), [FEED]);
  assert.deepEqual(d.data.brief.must_nots.map((m) => m.text), ['Online ordering']);
  // Changed by the person to what we can build, it is no longer said.
  await ask('revisit_question', { question: 13 });
  const again = await ask('answer', { question: 13, said: 'A link to our Instagram, then.', reading: { must_haves: [{ text: 'A link to our Instagram', kind: 'integration' }], must_nots: [] } });
  assert.equal(again.data.notice?.cannot_build, undefined);
  assert.equal((await ask('show_draft_brief')).data.cannot_build, undefined);
});

test('a pasted brief: the reply says what we can\'t build of it; the decision-maker\'s board says it once the briefs are merged', async () => {
  const { srv, made, ask } = fresh(fennick.INTAKE.label);
  const marketing = fennick.PEOPLE.find((p) => p.who === 'marketing');
  const invite = (await ask('invite_stakeholder', { role: marketing.role })).data.invitation;
  const r = await call(srv.handle, invite, 'paste_my_brief', { text: marketing.text, ...marketing.reading });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.data.cannot_build.items.map((i) => i.must_have), [FEED]);
  // The owner, who decides, answers alone; the marketing lead hands in as their paste stands.
  await to12(ask);
  await ask('answer', { question: 13, said: 'Never online ordering.', reading: { must_haves: [], must_nots: [{ text: 'Online ordering', kind: 'feature' }] } });
  assert.equal((await ask('finish_my_brief', { confirmed: true })).ok, true);
  // What the paste left open is answered in the chat, as the restaurant's own test does.
  const chat = new Map(marketing.chat.map((t) => [t.question, t]));
  for (let guard = 0; chat.size && guard < 40; guard++) {
    const q = (await call(srv.handle, invite, 'start_interview')).data.question;
    if (!q?.number) break;
    const turn = chat.get(q.number);
    if (turn) chat.delete(q.number);
    const input = turn || (q.from_their_paste?.reading
      ? { question: q.number, said: [].concat(q.from_their_paste.their_words || []).join(' ') || 'As in my brief.', reading: q.from_their_paste.reading }
      : { question: q.number, said: 'skip', skipped: true });
    assert.equal((await call(srv.handle, invite, 'answer', input)).ok, true);
  }
  const { interviewStep } = await import('../src/intake.js');
  const person = srv.store.read(made.intake).people.find((p) => !p.is_decider);
  await interviewStep(srv.store, { intake: made.intake, person: person.id }, srv.clock.today(), 'hand_in');
  const board = (await ask('intake_status')).data;
  assert.equal(board.merged, true, JSON.stringify(board));
  assert.deepEqual(board.cannot_build.items.map((i) => i.must_have), [FEED]);
  assert.match(board.cannot_build.how, /When you approve a version, you choose for each what the site does in its place/);
  // Nobody but the decision-maker is told on the board.
  assert.equal((await call(srv.handle, invite, 'intake_status')).data.cannot_build, undefined);
});
