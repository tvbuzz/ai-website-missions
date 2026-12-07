// The eighth join: four pieces built apart on the seventh join's 0.13.0, joined on one branch.
// Two of them (two versions when a brief's people agree, and the client's logo) numbered the core
// 0.14.0 each; the join keeps one 0.14.0 with each line's entry under its own heading. The other
// two (facts to confirm on the review screen, and the assistant test's stripped copy) touch no
// file of the core. These tests hold the join where the pieces meet: the changelog, a review
// round of an agreed brief whose facts are answered, and an agreed brief with no logo built in
// both its versions. Every business and person is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, tmp } from './helpers.js';
import { buildSite } from '../core/index.js';
import { validate, tokenTable } from '../core/foundation/load.js';
import { directionsDistinct, agreedTooMuch } from '../core/theme/resolve.js';
import { buildReview, briefAsOf } from '../review/build.js';
import { applyOutcome } from '../review/next-round.js';
import { makeStore, scoreAll, sample, siteCopy, readBrief } from '../review/test/helpers.js';
import { server, call } from '../brief-chat/test/helpers.js';
import { createIntake, interviewStep, exportBriefs } from '../brief-chat/src/intake.js';
import { writeSite } from '../brief-chat/src/site-folder.js';
import * as fennick from '../brief-chat/test/pastes/fennick.js';

const text = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const leafAt = (taste, p) => p.split('/').slice(2).reduce((o, k) => o?.[k], taste);

test('0.14.0 is one version holding the agreed-versions and logo lines, and says no join will renumber it', () => {
  const log = text('core', 'CHANGELOG.md');
  const entry = (v) => log.split(/^## /m).find((s) => s.startsWith(`${v}\n`));
  const e = entry('0.14.0');
  assert.ok(e, 'a 0.14.0 entry');
  // The core has moved on since (0.15.0, the ninth join, then 0.15.1); the eighth join's entry stands, just under the ninth's.
  const heads = log.split(/^## /m).filter((s) => /^\d/.test(s)).map((s) => s.split('\n')[0]);
  assert.equal(heads[heads.indexOf('0.15.0') + 1], '0.14.0', 'the entry before the ninth join\'s');
  const linesOf = [...e.matchAll(/^### .*\(the (.+) line(?:, continued)?\)$/gm)].map((m) => m[1]);
  assert.deepEqual(linesOf, ['agreed-versions', 'logo']);
  // The introduction names the round, and the two pieces that touch no file of the core.
  assert.match(e.split(/^### /m)[0], /eighth round/);
  assert.match(e.split(/^### /m)[0], /to confirm/);
  assert.match(e.split(/^### /m)[0], /stripped copy/);
  // Each line once numbered itself; nothing in the entry still waits for a join to number it.
  assert.doesNotMatch(e, /renumber|On its own branch/);
  // The seventh join's entry stands as it was joined.
  assert.match(entry('0.13.0'), /^0\.13\.0\n\nThe seventh round of work, built apart, is one core here/);
});

// The sample's brief, as one its people agreed on: the figures first, the colour, the heading
// type, the kind of picture and the voice locked; the grid and the density left free. Two
// directions share what was agreed and are put together differently (as the agreed-versions
// line's own review test makes them).
const LOCKED = ['/taste/layout/hero', '/taste/colour/scheme', '/taste/type/heading_class', '/taste/imagery/kind', '/taste/tone/assertiveness'];
function agreed(brief) {
  const b = briefAsOf(brief, 1);
  b.conflicts = [];
  for (const p of [...LOCKED, '/taste/layout/grid', '/taste/density']) {
    const n = leafAt(b.taste, p);
    delete n.conflict;
    n.locked = LOCKED.includes(p);
    n.state = 'agreed';
  }
  const [d1, d2] = brief.directions;
  const kept = Object.fromEntries(LOCKED.map((p) => [p, leafAt(b.taste, p).value]));
  const swapped = [...d1.section_order];
  [swapped[1], swapped[3]] = [swapped[3], swapped[1]];
  b.directions = [
    { ...d1, name: 'Measured, with a panel of figures', carries: undefined, settings: { ...kept, '/taste/layout/grid': 'cards' } },
    { ...d2, id: 'd2', name: 'Measured, with a band of figures', organising_idea: 'The figures first, in a band under centred words, and what it offers before the proof.', carries: undefined, settings: { ...kept, '/taste/layout/grid': 'ruled_columns', '/taste/layout/align': 'centre' }, section_order: swapped },
  ].map((d) => JSON.parse(JSON.stringify(d)));
  return b;
}

test('an agreed brief\'s round lists the facts to confirm across both versions, and takes the second with its answers', async () => {
  const table = tokenTable();
  const site = siteCopy(sample, agreed);
  for (const f of ['content/home.md', 'content/pages/energy-audit.md']) {
    const file = path.join(site, f);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^ {2}d3:\n(?:(?: {4}.*)?\n)*/m, ''));
  }
  const brief = readBrief(site);
  assert.equal(agreedTooMuch(brief, table), true);
  assert.deepEqual(directionsDistinct(brief, table), []);

  const r1 = await buildReview({ siteDir: site, outDir: tmp('eighth-agreed-facts'), browser: false, quiet: true, previews: false });
  assert.deepEqual(r1.definition.versions.map((v) => v.id), ['d1', 'd2']);
  // The two invented facts that wait, each found on the home page of both versions' drafts.
  const facts = r1.definition.facts;
  assert.deepEqual(facts.map((f) => f.id), ['p7', 'p9']);
  for (const f of facts) assert.ok(f.on.includes('/'), `${f.id}: ${f.on.join()}`);

  const s = await makeStore();
  const opened = await s.open(r1.definition);
  const people = r1.definition.people.map((p) => [p, s.as(opened.links[p.id])]);
  const [, md] = people.find(([p]) => p.decider);
  await md.put('mark', { version: 'd2', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'Quieter.' });
  for (const [, p] of people) { await scoreAll(p, [['d1', 3], ['d2', 4]]); assert.equal((await p.post('hand-in')).status, 200); }
  // The decision-maker confirms the figure and drops the case study, then works from the second.
  assert.equal((await md.put('fact', { fact: 'p7', answer: 'confirm' })).status, 200);
  assert.equal((await md.put('fact', { fact: 'p9', answer: 'drop' })).status, 200);
  assert.equal((await md.put('base', { version: 'd2' })).status, 200);
  for (const l of (await md.state()).data.decide.lines) await md.put('answer', { line: l.key, answer: 'accept' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.version, 'd2');
  assert.deepEqual(outcome.facts.map((f) => [f.id, f.answer]), [['p7', 'confirm'], ['p9', 'drop']]);

  const { brief: next, version } = applyOutcome(brief, outcome);
  assert.equal(version, 'd2-r1');
  assert.equal(next.approval.chosen_direction, 'd2');
  assert.deepEqual(validate('brief.schema.json', next), []);
  assert.deepEqual(directionsDistinct(next, table), []);
  const line = (id) => next.proof.find((p) => p.id === id);
  assert.equal(line('p7').may_show, 'yes');
  assert.equal(line('p7').confirmed_by, outcome.decision.by);
  assert.equal(line('p9').may_show, 'no');
});

// One invented business's people, as their assistants would go (the business line's own test
// does the same): a restaurant whose people all wanted the food first.
async function intake(mod) {
  const srv = server();
  const made = createIntake(srv.store, { label: mod.INTAKE.label, deciderRole: mod.INTAKE.decider, today: srv.clock.today(), testData: true });
  const [decider, ...others] = mod.PEOPLE;
  const codes = { [decider.who]: made.code };
  for (const p of others) codes[p.who] = (await call(srv.handle, made.code, 'invite_stakeholder', { role: p.role })).data.invitation;
  for (const p of mod.PEOPLE) {
    const r = await call(srv.handle, codes[p.who], 'paste_my_brief', { text: p.text, ...p.reading });
    assert.equal(r.ok, true, `${p.who}: ${r.message}`);
    const chat = new Map((p.chat || []).map((t) => [t.question, t]));
    for (let guard = 0; chat.size && guard < 40; guard++) {
      const q = (await call(srv.handle, codes[p.who], 'start_interview')).data.question;
      if (!q?.number) break;
      const turn = chat.get(q.number);
      if (turn) chat.delete(q.number);
      const input = turn || (q.from_their_paste?.reading
        ? { question: q.number, said: [].concat(q.from_their_paste.their_words || []).join(' ') || 'As in my brief.', reading: q.from_their_paste.reading }
        : { question: q.number, said: 'skip', skipped: true });
      assert.equal((await call(srv.handle, codes[p.who], 'answer', input)).ok, true);
    }
  }
  for (const person of srv.store.read(made.intake).people) await interviewStep(srv.store, { intake: made.intake, person: person.id }, srv.clock.today(), 'hand_in');
  for (const s of mod.SETTLE) {
    const now = (await call(srv.handle, made.code, 'intake_status')).data.board;
    const c = now.find((x) => s.question.test(x.question) && x.state === 'open');
    assert.equal((await call(srv.handle, made.code, 'settle_disagreement', { card: c.card, value: s.value, ...(s.reason ? { reason: s.reason } : {}) })).ok, true);
  }
  return exportBriefs(srv.store, made.intake, srv.clock.today());
}

test('an agreed restaurant with no logo: both of its versions wear its own name and drawn mark, never the test fixture\'s', async () => {
  const out = await intake(fennick);
  assert.equal(out.logo, null, 'nobody sent a logo');
  const b = out.merged;
  assert.equal(b.directions.length, 2, 'two versions of one first screen');
  assert.equal(b.directions[0].settings['/taste/layout/hero'], b.directions[1].settings['/taste/layout/hero']);
  const dir = writeSite(path.join(tmp('eighth-fennick'), 'site'), b, fennick.SITE, { logo: out.logo });
  // The site's own drawn files, and none of the fixture's.
  const assets = fs.readdirSync(path.join(dir, 'assets'), { recursive: true }).map(String);
  assert.ok(assets.some((f) => /icon/.test(f)), assets.join());
  assert.ok(!assets.some((f) => /^logo\./.test(path.basename(f))), `no logo file: ${assets.join()}`);
  // The test fixture's drawn files are not this business's, and its names are nowhere.
  const fixture = path.join(root, 'test', 'fixtures', 'minimal-site', 'assets');
  for (const f of ['icon.svg', 'icons/icon-192.png']) assert.ok(!fs.readFileSync(path.join(dir, 'assets', f)).equals(fs.readFileSync(path.join(fixture, f))), `${f} is drawn for this business`);
  for (const d of b.directions) {
    const outDir = path.join(path.dirname(dir), `dist-${d.id}`);
    await buildSite({ siteDir: dir, outDir, direction: d.id, quiet: true });
    const home = fs.readFileSync(path.join(outDir, 'public', 'index.html'), 'utf8');
    assert.match(home, /brand--wordmark/, `${d.id}: the header's brand is the name`);
    const org = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => JSON.parse(m[1])['@graph']).find((n) => String(n['@id']).endsWith('#org'));
    assert.equal(org['@type'], 'Restaurant');
    assert.match(org.logo.url, /\/assets\/icons\/icon-192\.[0-9a-f]{8}\.png$/, `${d.id}: the icon stands in as the logo`);
    assert.doesNotMatch(home, /Tidewater|Larkfield/, `${d.id}: no name of the fixtures'`);
  }
});
