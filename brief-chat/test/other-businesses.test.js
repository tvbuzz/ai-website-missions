// Three businesses unlike the consultancies the interview was first written for: a restaurant
// and bakery, a firm of solicitors and a software product. Each has four people, who paste
// briefs that partly disagree; their assistants read the pastes, the interview asks what the
// pastes left open, the decision-maker settles what is theirs, and the merged brief builds in
// every direction. Every company, person, place and line is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { server, call, tempDir } from './helpers.js';
import { writeSite } from './site.js';
import { untraced } from './pastes/audit.js';
import { createIntake, exportBriefs, interviewStep } from '../src/intake.js';
import { allSaid } from '../src/brief.js';
import { stem } from '../src/merge.js';
import { validate, tokenTable } from '../../core/foundation/load.js';
import { buildSite } from '../../core/build.js';
import { directionsDistinct, tasteLeaves, structureApart } from '../../core/theme/resolve.js';
import * as fennick from './pastes/fennick.js';
import * as wrenfield from './pastes/wrenfield.js';
import * as rotaquill from './pastes/rotaquill.js';

// One business's people, as their assistants would go: each paste read and checked against its
// words; what it left open answered in the chat, in the interview's order; each brief handed in;
// the decision-maker's choices on the board (SETTLE in the module).
async function intake(mod) {
  const srv = server();
  const made = createIntake(srv.store, { label: mod.INTAKE.label, deciderRole: mod.INTAKE.decider, today: srv.clock.today(), testData: true });
  const [decider, ...others] = mod.PEOPLE;
  const codes = { [decider.who]: made.code };
  for (const p of others) codes[p.who] = (await call(srv.handle, made.code, 'invite_stakeholder', { role: p.role })).data.invitation;
  const pasted = {};
  for (const p of mod.PEOPLE) {
    const r = await call(srv.handle, codes[p.who], 'paste_my_brief', { text: p.text, ...p.reading });
    assert.equal(r.ok, true, `${p.who}: ${r.message}`);
    pasted[p.who] = r.data;
    const chat = new Map((p.chat || []).map((t) => [t.question, t]));
    for (let guard = 0; chat.size && guard < 40; guard++) {
      const q = (await call(srv.handle, codes[p.who], 'start_interview')).data.question;
      if (!q?.number) break;
      const turn = chat.get(q.number);
      if (turn) chat.delete(q.number);
      const input = turn || (q.from_their_paste?.reading
        ? { question: q.number, said: [].concat(q.from_their_paste.their_words || []).join(' ') || 'As in my brief.', reading: q.from_their_paste.reading }
        : { question: q.number, said: 'skip', skipped: true });
      const a = await call(srv.handle, codes[p.who], 'answer', input);
      assert.equal(a.ok, true, `${p.who}, question ${q.number}: ${a.message}`);
    }
    assert.equal(chat.size, 0, `${p.who}: every chat turn was asked`);
  }
  for (const person of srv.store.read(made.intake).people) await interviewStep(srv.store, { intake: made.intake, person: person.id }, srv.clock.today(), 'hand_in');
  const board = (await call(srv.handle, made.code, 'intake_status')).data.board;
  for (const s of mod.SETTLE) {
    const now = (await call(srv.handle, made.code, 'intake_status')).data.board;
    const c = now.find((x) => s.question.test(x.question) && x.state === 'open');
    assert.ok(c, `an open card for ${s.question}: ${JSON.stringify(now.map((x) => x.question))}`);
    const r = await call(srv.handle, made.code, 'settle_disagreement', { card: c.card, value: s.value, ...(s.reason ? { reason: s.reason } : {}) });
    assert.equal(r.ok, true, r.message);
  }
  const out = exportBriefs(srv.store, made.intake, srv.clock.today());
  const words = Object.fromEntries(srv.store.read(made.intake).people.map((p) => [p.id, allSaid(p.interview)]));
  return { board, pasted, out, words };
}

async function builds(mod, brief) {
  const dir = writeSite(path.join(tempDir(`other-${mod.INTAKE.label.split(' ')[0].toLowerCase()}-`), 'site'), brief, mod.SITE);
  const homes = [];
  for (const d of brief.directions) {
    const outDir = path.join(path.dirname(dir), `dist-${d.id}`);
    const built = await buildSite({ siteDir: dir, outDir, direction: d.id, quiet: true });
    assert.equal(built.draft, false, `${d.id} is a full build`);
    // Every page is reached from the home page: the menu leads to the articles' listing, and the words to any page the menu leaves out.
    assert.deepEqual(built.warnings.filter((n) => /^no link leads to/.test(n)), [], `${d.id}: every page is reached`);
    assert.ok(built.site.navigation.some((n) => n.href === mod.SITE.article.section), `${d.id}: the menu leads to the articles`);
    homes.push(fs.readFileSync(path.join(outDir, 'public/index.html'), 'utf8'));
  }
  return homes;
}
const business = (home) => JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'].find((n) => n['@id'].endsWith('#org'));
const names = (brief) => brief.offers.map((o) => o.name);

test('one word in its forms is one word, for telling that two rules speak of one thing', () => {
  for (const [a, b] of [['order', 'ordering'], ['orders', 'ordered'], ['price', 'pricing'], ['shop', 'shopping'], ['booking', 'booked'], ['plans', 'planning'], ['class', 'classes'], ['wills', 'will']]) assert.equal(stem(a), stem(b), `${a} and ${b}`);
  for (const [a, b] of [['need', 'ne'], ['staff', 'staf'], ['dress', 'dres'], ['sell', 'sel']]) assert.notEqual(stem(a), b, `${a} keeps its letters`);
});

test('a restaurant and bakery: bread ordering against "never online ordering" is one subject for the owner to settle', async () => {
  const { board, out, words } = await intake(fennick);
  // "A way to order bread online for collection" and "Online ordering" are the same subject.
  const order = board.find((c) => /order bread online/.test(c.question));
  assert.ok(order, JSON.stringify(board.map((c) => c.question)));
  assert.deepEqual(order.sides.map((s) => [s.value, s.who]), [['include', ['Head baker']], ['leave_out', ['Owner and head chef']]]);
  const b = out.merged;
  assert.equal(b.status, 'ready');
  assert.deepEqual(validate('brief.schema.json', b), []);
  assert.deepEqual(untraced(b, words), []);
  // Each offer once, in its first wording: "Private dining" is the owner's private dining for up to 14.
  assert.deepEqual(names(b), ['Dinner, Wednesday to Saturday', 'Weekend brunch', 'The bakery counter', 'Private dining for up to 14 people', 'Sourdough and rye loaves', 'Pastries', 'Celebration cakes to order', 'The tasting menu on Fridays']);
  // Everyone wanted the food first, and the same density: the first screen is agreed, and no two
  // directions can differ on four of the seven main settings. Two are still made: the second keeps
  // what was agreed, takes the other side of each carried look, and is put together differently.
  assert.equal(b.directions.length, 2, 'two versions, though everyone agreed on the first screen');
  const [d1, d2] = b.directions;
  for (const [p, n] of Object.entries(tasteLeaves(b.taste))) if (n.locked) for (const d of b.directions) assert.deepEqual(d.settings[p] ?? n.value, n.value, `${d.id} keeps ${p}`);
  assert.equal(d2.settings['/taste/layout/hero'], d1.settings['/taste/layout/hero']);
  assert.deepEqual(directionsDistinct(b, tokenTable()), []);
  assert.ok(structureApart(b, tokenTable(), d1, d2).distance >= 3);
  assert.deepEqual([d1.name, d2.name], ['The Showcase, side by side', 'The Showcase, stacked']);
  assert.notEqual(d2.organising_idea, d1.organising_idea);
  const homes = await builds(fennick, b);
  const first = (h) => h.match(/class="hero hero--[a-z-]+ fs-([a-z-]+)/)[1];
  assert.deepEqual(homes.map(first), ['split', 'stacked']);
  const sections = (h) => [...h.matchAll(/data-section="([a-z_]+)"/g)].map((m) => m[1]);
  assert.notDeepEqual(sections(homes[1]), sections(homes[0]), 'the home pages take their sections in another order');
  const [home] = homes;
  const org = business(home);
  assert.equal(org['@type'], 'Restaurant');
  assert.equal(org.openingHoursSpecification.length, 3);
  assert.match(home, /Dinner: Wednesday to Saturday, 18:00 to 22:00/);
  assert.doesNotMatch(home, /<h3>Weekend brunch<\/h3><p>Weekend brunch<\/p>/, 'an offer is not said twice');
});

test('a firm of solicitors: the decision-maker settles tone and action, and the firm is a LegalService', async () => {
  const { out, words } = await intake(wrenfield);
  const b = out.merged;
  assert.equal(b.status, 'ready');
  assert.deepEqual(untraced(b, words), []);
  assert.equal(b.taste.tone.person.value, 'third_person');
  assert.ok(!names(b).includes('Conveyancing') && !names(b).includes('Wills'), JSON.stringify(names(b)));
  assert.ok(b.directions.length >= 2);
  const homes = await builds(wrenfield, b);
  for (const home of homes) {
    assert.equal(business(home)['@type'], 'LegalService');
    assert.match(home, /Monday to Friday, 09:00 to 17:30/);
    assert.match(home, /authorised and regulated by the Solicitors Regulation Authority/);
    assert.match(home, /<a href="\/complaints\/">Complaints procedure<\/a>/, 'the complaints procedure is linked from the footer');
  }
});

test('a software product: three directions, and the plans and features each named once', async () => {
  const { out, words } = await intake(rotaquill);
  const b = out.merged;
  assert.equal(b.status, 'ready');
  assert.deepEqual(untraced(b, words), []);
  assert.ok(!names(b).includes('Team') && !names(b).includes('Multi-site'), JSON.stringify(names(b)));
  assert.equal(b.directions.length, 3);
  const homes = await builds(rotaquill, b);
  for (const home of homes) {
    assert.equal(business(home)['@type'], 'OnlineBusiness');
    assert.match(home, /<html lang="en-US"/);
    assert.doesNotMatch(home, /site-footer__hours/);
  }
});
