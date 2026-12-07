// The review store, on the database stand-in: three people mark a round, the one named to
// decide decides, and everything is kept and read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, definition, scoreAll, ADMIN, MONDAY, DAY } from './helpers.js';
import { workingDaysAfter } from '../src/days.js';

const iso = (ms) => new Date(ms).toISOString();

test('a round opens only with the admin token, from a definition that names one decision-maker', async () => {
  const s = await makeStore();
  assert.equal((await s.call(null, 'POST', '/v1/rounds', definition())).status, 401);
  assert.equal((await s.call('rv_p_not-a-token-of-this-store-0123456789abcdef', 'POST', '/v1/rounds', definition())).status, 401);
  const two = definition({ people: [{ id: 's1', role: 'Managing director', decider: true }, { id: 's2', role: 'Lead energy assessor', decider: true }] });
  const refused = await s.call(ADMIN, 'POST', '/v1/rounds', two);
  assert.equal(refused.status, 422);
  assert.match(refused.data.message, /exactly one person decides/);
  const opened = await s.open();
  assert.match(opened.round, /^rv_r_/);
  assert.match(opened.manage, /^rv_m_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Object.keys(opened.links).sort(), ['s1', 's2', 's3']);
  for (const t of Object.values(opened.links)) assert.match(t, /^rv_p_[A-Za-z0-9_-]{43}$/);
  // Five working days on: Monday 09:00 to the next Monday 09:00.
  assert.equal(opened.passed_over_at, '2026-03-09T09:00:00.000Z');
  // No token is kept, only its SHA-256.
  const kept = JSON.stringify([...(await s.db.prepare('SELECT * FROM people').all()).results, ...(await s.db.prepare('SELECT * FROM rounds').all()).results]);
  for (const t of [opened.manage, ...Object.values(opened.links)]) assert.ok(!kept.includes(t), 'a token is kept as it is');
});

test('three people mark the versions, part by part, comment and score; each sees the others only once they have handed in their own', async () => {
  const s = await makeStore();
  const { links } = await s.open();
  const [md, assessor, office] = [s.as(links.s1), s.as(links.s2), s.as(links.s3)];

  // The assessor: keeps the first screen of d1, wants the method higher and calmer colours on the proof bar.
  assert.equal((await assessor.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep', comment: 'The numbers are what owners ask for first.' })).status, 200);
  assert.equal((await assessor.put('mark', { version: 'd1', page: '/', part: 'method', verdict: 'change', aspect: 'layout', way: 'move_up', comment: 'Show how a survey works before anything else.' })).status, 200);
  assert.equal((await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer' })).status, 200);
  await scoreAll(assessor, [['d1', 4, 'The figures, first'], ['d2', 3], ['d3', 2, '', 'Reads like a magazine, not a surveyor']]);
  // The office manager: more pictures in the first screen, no questions on the home page, d2's type, shorter words on About.
  assert.equal((await office.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'change', aspect: 'pictures', way: 'more', comment: 'A real building says who we are.' })).status, 200);
  assert.equal((await office.put('mark', { version: 'd1', page: '/', part: 'faq', verdict: 'drop', comment: 'Nobody reads it there.' })).status, 200);
  assert.equal((await office.put('mark', { version: 'd1', page: '/about/', part: 'body', verdict: 'change', aspect: 'words', way: 'shorter' })).status, 200);
  assert.equal((await office.put('borrow', { into: 'd1', from: 'd2', set: 'type' })).status, 200);
  assert.equal((await office.put('mark', { version: 'd2', page: '/', part: 'hero', verdict: 'keep', comment: 'This is us.' })).status, 200);
  await scoreAll(office, [['d1', 3], ['d2', 5, 'The building in the first screen'], ['d3', 2]]);

  // Nobody sees another's marks before handing in their own.
  const before = (await assessor.state()).data;
  assert.equal(before.others, null);
  assert.equal(before.mine.marks.length, 3);
  assert.equal((await assessor.post('hand-in')).status, 200);
  const after = (await assessor.state()).data;
  assert.deepEqual(after.others.marks, [], 'the office manager has not handed in: their marks are still theirs');
  assert.equal((await office.post('hand-in')).status, 200);
  const both = (await assessor.state()).data;
  assert.equal(both.others.marks.length, 4);
  assert.ok(both.others.marks.every((m) => m.by === 's3'));
  assert.deepEqual(both.others.borrows.map((b) => [b.into, b.from, b.set]), [['d1', 'd2', 'type']]);

  // A mark can be changed, or taken back, until the round is decided: one mark a part, the last one kept.
  assert.equal((await md.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'drop' })).status, 200);
  assert.equal((await md.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'Quieter, please.' })).status, 200);
  const mine = (await md.state()).data.mine.marks;
  assert.deepEqual(mine.map((m) => [m.part, m.verdict, m.aspect, m.way, m.comment]), [['proof_bar', 'change', 'colour', 'calmer', 'Quieter, please.']]);
  // The decision-maker hands in only with every version scored.
  const early = await md.post('hand-in');
  assert.equal(early.status, 409);
  assert.match(early.data.message, /Give each version a score first: Measured, On site, Briefing/);
  await scoreAll(md, [['d1', 5, 'It looks like what we do'], ['d2', 3], ['d3', 1]]);
  assert.equal((await md.post('hand-in')).status, 200);

  // All of it read back, as each person's screen shows it.
  const state = (await md.state()).data;
  assert.deepEqual(state.people.map((p) => [p.role, p.state]), [['Managing director', 'handed_in'], ['Lead energy assessor', 'handed_in'], ['Office and marketing manager', 'handed_in']]);
  assert.equal(state.others.marks.length, 7);
  assert.equal(state.others.scores.length, 6);
});

test('what people ask becomes one list for the chosen version: the same ask is one line, a setting goes one step, the order of the home page moves, a record is kept for a person', async () => {
  const s = await makeStore();
  const opened = await s.open();
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep' });
  await assessor.put('mark', { version: 'd1', page: '/', part: 'method', verdict: 'change', aspect: 'layout', way: 'move_up', comment: 'Show how a survey works first.' });
  await assessor.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer' });
  await office.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'change', aspect: 'pictures', way: 'more', comment: 'A real building says who we are.' });
  await office.put('mark', { version: 'd1', page: '/', part: 'faq', verdict: 'drop' });
  await office.put('mark', { version: 'd1', page: '/about/', part: 'body', verdict: 'change', aspect: 'words', way: 'shorter', comment: 'Half as long.' });
  await office.put('mark', { version: 'd1', page: '/', part: 'cta_band', verdict: 'change', aspect: 'colour', way: 'stronger' });
  await office.put('borrow', { into: 'd1', from: 'd2', set: 'type' });
  await office.put('borrow', { into: 'd1', from: 'd2', set: 'voice' });
  await md.put('mark', { version: 'd1', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'colour', way: 'calmer', comment: 'Quieter.' });
  for (const [p, scores] of [[assessor, [['d1', 4], ['d2', 3], ['d3', 2]]], [office, [['d1', 3], ['d2', 5], ['d3', 2]]], [md, [['d1', 5], ['d2', 3], ['d3', 1]]]]) { await scoreAll(p, scores); assert.equal((await p.post('hand-in')).status, 200); }

  assert.equal((await md.put('base', { version: 'd9' })).status, 422);
  assert.equal((await md.put('base', { version: 'd1' })).status, 200);
  const d = (await md.state()).data.decide;
  const byKey = Object.fromEntries(d.lines.map((l) => [l.key, l]));
  assert.deepEqual(Object.keys(byKey).sort(), [
    'borrow:d2:type', 'borrow:d2:voice', 'borrow:d2:voice:locked', 'note:/about/:body:change:words:shorter', 'order:drop:faq', 'order:move_up:method',
    'set:/taste/colour/saturation:"muted"', 'set:/taste/colour/saturation:"vivid"', 'set:/taste/imagery/amount:"rich"',
  ]);
  const calmer = byKey['set:/taste/colour/saturation:"muted"'];
  assert.deepEqual(calmer.asked_by, ['s2', 's1'], 'two people, one line');
  assert.deepEqual(calmer.changes, [{ setting: '/taste/colour/saturation', from: 'moderate', to: 'muted' }]);
  assert.match(calmer.what, /^Calmer colours: strength of colour from moderate to muted, on every page$/);
  assert.deepEqual(calmer.alternatives, ['set:/taste/colour/saturation:"vivid"'], 'calmer and stronger pull one setting two ways');
  assert.deepEqual(byKey['set:/taste/imagery/amount:"rich"'].kept_by, ['s2'], 'the assessor marked that part "keep"');
  assert.deepEqual(byKey['order:move_up:method'].changes[0].to, ['hero', 'proof_bar', 'problem', 'method', 'offers', 'faq', 'cta_band', 'contact_form']);
  assert.equal(byKey['note:/about/:body:change:words:shorter'].kind, 'record');
  assert.match(byKey['note:/about/:body:change:words:shorter'].what, /^Main text on About Larkfield: Words, shorter$/);
  assert.deepEqual(byKey['borrow:d2:type'].changes.map((c) => c.setting), ['/taste/type/heading_class', '/taste/type/heading_weight']);
  // A locked setting is never borrowed in passing: d2's technicality is a line of its own, which reopens that point.
  assert.deepEqual(byKey['borrow:d2:voice'].changes, [{ setting: '/taste/tone/warmth', from: 4, to: 5 }]);
  assert.deepEqual(byKey['borrow:d2:voice:locked'].changes, [{ setting: '/taste/tone/technicality', from: 2, to: 3 }]);
  assert.deepEqual(byKey['borrow:d2:voice:locked'].reopens, ['The trade terms was agreed and locked in the brief']);
  assert.deepEqual(d.send, ['9 changes have no answer yet.', 'No change is accepted: to keep a version as it is, approve it.']);

  // Calmer and stronger cannot both be accepted.
  assert.equal((await md.put('answer', { line: calmer.key, answer: 'accept' })).status, 200);
  const clash = await md.put('answer', { line: 'set:/taste/colour/saturation:"vivid"', answer: 'accept' });
  assert.equal(clash.status, 409);
  assert.match(clash.data.message, /You accepted another change to the same thing/);
  for (const [line, answer] of [['set:/taste/colour/saturation:"vivid"', 'decline'], ['set:/taste/imagery/amount:"rich"', 'decline'], ['order:drop:faq', 'accept'], ['order:move_up:method', 'accept'], ['note:/about/:body:change:words:shorter', 'accept'], ['borrow:d2:type', 'later'], ['borrow:d2:voice', 'decline'], ['borrow:d2:voice:locked', 'decline']]) {
    const r = await md.put('answer', { line, answer });
    assert.equal(r.status, 200, `${line}: ${r.text}`);
  }
  // Only the decision-maker decides.
  const notTheirs = await assessor.post('send');
  assert.equal(notTheirs.status, 403);
  assert.match(notTheirs.data.message, /Only Managing director decides in this round/);
  const sent = await md.post('send');
  assert.equal(sent.status, 200, sent.text);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.format, 'review-outcome/1');
  assert.deepEqual([outcome.site, outcome.brief_id, outcome.round], ['sample', 'sample-larkfield', 1]);
  assert.deepEqual({ ...outcome.decision, account: undefined, at: undefined }, { kind: 'next_round', by: 's1', account: undefined, link: 'opening', moves: [], at: undefined, version: 'd1' });
  // In the brief's own form for a round's changes. The home page's order: leaving out first, then moving.
  assert.deepEqual(outcome.changes.map((c) => [c.setting ?? null, c.from ?? null, c.to ?? null, c.asked_by]), [
    ['/taste/colour/saturation', 'moderate', 'muted', 's2'],
    [null, null, null, 's3'],
    ['/section_order', ['hero', 'proof_bar', 'problem', 'offers', 'method', 'faq', 'cta_band', 'contact_form'], ['hero', 'proof_bar', 'problem', 'offers', 'method', 'cta_band', 'contact_form'], 's3'],
    ['/section_order', ['hero', 'proof_bar', 'problem', 'offers', 'method', 'cta_band', 'contact_form'], ['hero', 'proof_bar', 'problem', 'method', 'offers', 'cta_band', 'contact_form'], 's2'],
  ]);
  assert.equal(outcome.changes[0].what, 'Calmer colours: strength of colour from moderate to muted, on every page (asked by Lead energy assessor, Managing director)');
  assert.equal(outcome.changes[0].problem, 'Managing director: Quieter.');
  assert.equal(outcome.changes[1].problem, 'Office and marketing manager: Half as long.');
  assert.deepEqual(outcome.later.map((l) => l.key), ['borrow:d2:type']);
  assert.deepEqual(outcome.declined.map((l) => l.key).sort(), ['borrow:d2:voice', 'borrow:d2:voice:locked', 'set:/taste/colour/saturation:"vivid"', 'set:/taste/imagery/amount:"rich"']);
  assert.equal(outcome.scores.length, 9);

  // Once decided, nothing more is marked here: a late view counts in the next round.
  const late = await office.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep' });
  assert.equal(late.status, 409);
  assert.equal(late.data.message, 'This round is decided. Your view counts in the next round.');
  // Every act, in order, as it came: the mark the managing director changed is there twice.
  const history = (await s.manage(opened.manage).get('round')).data.history;
  assert.equal(history[0].act, 'open');
  assert.equal(history.at(-1).act, 'send');
  assert.ok(history.every((h, i) => i === 0 || h.seq > history[i - 1].seq));
  assert.equal(history.filter((h) => h.act === 'hand-in').length, 3);
});

test('a change that reopens a settled point is accepted only as a reopening, and goes to the brief as a record, never made by the build', async () => {
  const s = await makeStore();
  const opened = await s.open();
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await office.put('mark', { version: 'd1', page: '/', part: 'method', verdict: 'drop', comment: 'Too long.' });
  for (const [p, sc] of [[assessor, 3], [office, 3], [md, 4]]) { await scoreAll(p, [['d1', sc], ['d2', sc], ['d3', sc]]); await p.post('hand-in'); }
  await md.put('base', { version: 'd1' });
  const [line] = (await md.state()).data.decide.lines;
  assert.equal(line.key, 'order:drop:method');
  assert.deepEqual(line.breaks, [{ rule: 'm2', list: 'must_have', text: 'Show how a survey works, step by step' }]);
  const plain = await md.put('answer', { line: line.key, answer: 'accept' });
  assert.equal(plain.status, 409);
  assert.match(plain.data.message, /This change reopens a settled point: the must-have "Show how a survey works, step by step"/);
  assert.equal((await md.put('answer', { line: line.key, answer: 'accept', reopen: true })).status, 200);
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.changes.length, 1);
  assert.equal(outcome.changes[0].setting, undefined, 'a record: the build does not make it');
  assert.match(outcome.changes[0].what, /^Reopen, with the decision-maker's agreement: the must-have "Show how a survey works, step by step"\. Asked: Leave How it works out of the home page \(asked by Office and marketing manager\)$/);
});

test('a person silent for five working days is passed over: the decision goes on without them, and what they hand in later is marked late', async () => {
  const s = await makeStore();
  const opened = await s.open();
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  await assessor.put('mark', { version: 'd2', page: '/', part: 'proof_bar', verdict: 'change', aspect: 'space', way: 'more_room' });
  await scoreAll(assessor, [['d1', 3], ['d2', 4], ['d3', 2]]);
  await assessor.post('hand-in');
  await scoreAll(md, [['d1', 3], ['d2', 4], ['d3', 2]]);
  await md.post('hand-in');
  await md.put('base', { version: 'd2' });
  await md.put('answer', { line: 'set:/taste/density:"airy"', answer: 'accept' });
  const waiting = await md.post('send');
  assert.equal(waiting.status, 409);
  assert.match(waiting.data.message, /Waiting for Office and marketing manager\. Anyone still silent on 2026-03-09 is passed over\./);
  // Friday afternoon: four working days. Still waiting.
  s.time.ms = Date.parse('2026-03-06T17:00:00Z');
  assert.equal((await md.post('send')).status, 409);
  // Monday 09:00, five working days: passed over.
  s.time.ms = Date.parse('2026-03-09T09:00:00Z');
  assert.equal((await md.state()).data.people.find((p) => p.id === 's3').state, 'passed_over');
  // What they hand in now is late, and the line it makes says so.
  await office.put('mark', { version: 'd2', page: '/', part: 'faq', verdict: 'drop' });
  await scoreAll(office, [['d1', 2], ['d2', 5], ['d3', 1]]);
  assert.equal((await office.post('hand-in')).status, 200);
  assert.equal((await md.state()).data.people.find((p) => p.id === 's3').state, 'handed_in_late');
  const late = (await md.state()).data.decide.lines.find((l) => l.key === 'order:drop:faq');
  assert.equal(late.late, true);
  await md.put('answer', { line: late.key, answer: 'decline' });
  assert.equal((await md.post('send')).status, 200);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.match(outcome.declined[0].what, /\(asked by Office and marketing manager, late\)$/);
});

test('the decision-maker approves a version as it is: seen at both widths, what only a person can check ticked, with the sentence shown', async () => {
  const s = await makeStore();
  const opened = await s.open();
  const [md, assessor, office] = [s.as(opened.links.s1), s.as(opened.links.s2), s.as(opened.links.s3)];
  for (const p of [assessor, office]) { await scoreAll(p, [['d1', 4], ['d2', 3], ['d3', 2]]); await p.post('hand-in'); }
  await scoreAll(md, [['d1', 5], ['d2', 3], ['d3', 1]]);
  // Not before their own marks are in.
  assert.equal((await md.post('approve', { version: 'd1', statement: 'x' })).status, 409);
  await md.post('hand-in');
  const why = (await md.state()).data.decide.approve.d1;
  assert.deepEqual(why.why, ["Open Measured at a desktop's width first.", "Open Measured at a phone's width first.", 'Confirm that each thing banned is not on this version: "No stock photographs of handshakes".']);
  assert.equal(why.statement, 'I approve version d1 of Measured as the design of our site. The full site will now be built from it.');
  assert.match((await md.state()).data.decide.approve.d3.why.join(' '), /Some facts on the pages still wait for the company to confirm them \(line p7 of the brief's proof\)/);
  await md.post('view', { version: 'd1', width: 'desktop' });
  await md.post('view', { version: 'd1', width: 'phone' });
  assert.equal((await md.put('tick', { version: 'd1', rule: 'n3' })).status, 200);
  assert.deepEqual((await md.state()).data.decide.approve.d1.why, []);
  // The press carries the sentence it was shown with, for this version.
  const other = await md.post('approve', { version: 'd1', statement: 'I approve version d2 of On site as the design of our site. The full site will now be built from it.' });
  assert.equal(other.status, 422);
  // Nobody else's press counts.
  const notTheirs = await assessor.post('approve', { version: 'd1', statement: why.statement });
  assert.equal(notTheirs.status, 403);
  s.later(1);
  const approved = await md.post('approve', { version: 'd1', statement: why.statement });
  assert.equal(approved.status, 200, approved.text);
  const outcome = (await s.manage(opened.manage).get('outcome')).data;
  assert.equal(outcome.decision.kind, 'approved');
  assert.equal(outcome.decision.version, 'd1');
  assert.equal(outcome.decision.by, 's1');
  assert.equal(outcome.decision.at, iso(MONDAY + DAY));
  assert.deepEqual(outcome.decision.viewed, { desktop: true, phone: true });
  assert.deepEqual(outcome.decision.checks, { must_haves_met: true, must_nots_clear: true, proof_confirmed: true });
  assert.deepEqual(outcome.decision.human_checks, [{ rule: 'n3', by: 's1', at: '2026-03-02' }]);
  assert.equal(outcome.decision.statement, why.statement);
  // The account that pressed is the one of the decision-maker's own link, recorded with the act.
  const history = (await s.manage(opened.manage).get('round')).data.history;
  const press = history.find((h) => h.act === 'approve');
  assert.equal(press.by, 's1');
  assert.equal(press.account, outcome.decision.account);
  assert.match(press.account, /^rv_a_/);
  assert.equal((await md.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep' })).data.message, 'This round ended with an approval: nothing more can be marked here.');
});

test('a decision-maker silent for five working days can be replaced by the account holder, and not before; the new one starts the list again', async () => {
  const s = await makeStore();
  const opened = await s.open();
  const holder = s.manage(opened.manage);
  const early = await holder.post('decider', { to: 's2' });
  assert.equal(early.status, 409);
  assert.match(early.data.message, /once they have been silent for five working days: from 2026-03-09/);
  // A person's link opens nothing of the account holder's.
  assert.equal((await s.call(opened.links.s1, 'POST', '/v1/round/decider', { to: 's2' })).status, 403);
  s.time.ms = Date.parse('2026-03-09T09:00:00Z');
  const moved = await holder.post('decider', { to: 's2' });
  assert.equal(moved.status, 200, moved.text);
  // The person named gets a link of their own that decides, given with the naming; their old one stops.
  assert.match(moved.data.link, /^rv_p_[A-Za-z0-9_-]{43}$/);
  assert.equal((await s.as(opened.links.s2).state()).status, 401);
  const people = (await s.as(moved.data.link).state()).data.people;
  assert.deepEqual(people.map((p) => [p.id, p.decider]), [['s1', false], ['s2', true], ['s3', false]]);
  assert.equal((await s.as(opened.links.s1).put('base', { version: 'd1' })).status, 403);
  const record = (await holder.get('round')).data.history.at(-1);
  assert.deepEqual([record.act, record.by, record.body.from, record.body.to, record.body.silent_since, record.body.link], ['decider', 'account', 's1', 's2', '2026-03-02T09:00:00.000Z', 'named']);
});

test('a link names one person in one round; a new link stops the old one, and the marks stay theirs', async () => {
  const s = await makeStore();
  const a = await s.open();
  const b = await s.open();
  await s.as(a.links.s2).put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep' });
  assert.equal((await s.as(b.links.s2).state()).data.mine.marks.length, 0, 'the other round knows nothing of it');
  const fresh = await s.manage(a.manage).post('link', { person: 's2' });
  assert.equal(fresh.status, 200);
  assert.equal((await s.as(a.links.s2).state()).status, 401);
  assert.equal((await s.as(fresh.data.link).state()).data.mine.marks.length, 1);
  // The round's manage token reads its own round alone.
  assert.equal((await s.manage(b.manage).get('round')).data.round.id, b.round);
});

test('what a person types is bounded and cleaned, and a character that shows as nothing is refused', async () => {
  const s = await makeStore();
  const { links } = await s.open();
  const p = s.as(links.s2);
  const mark = (comment) => p.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'keep', comment });
  for (const hidden of ['look​here', 'evil‮txt.exe', 'one two', 'tag\u{E0041}', 'blank⠀', 'private']) {
    const r = await mark(hidden);
    assert.equal(r.status, 422, JSON.stringify(hidden));
    assert.match(r.data.message, /holds a character that shows as nothing or turns the text around/);
  }
  assert.equal((await mark('x'.repeat(601))).status, 422);
  // Control characters go, blanks become one space, and markup stays text: nothing here reads it.
  assert.equal((await mark('A\u0007 bell\t and a  gap\r\n\r\n\r\n\r\nend')).status, 200);
  assert.equal((await p.state()).data.mine.marks[0].comment, 'A bell and a gap\n\nend');
  assert.equal((await mark('<img src=x onerror=alert(1)>')).status, 200);
  assert.equal((await p.state()).data.mine.marks[0].comment, '<img src=x onerror=alert(1)>');
  // A score's lines are one line each.
  assert.equal((await p.put('score', { version: 'd1', score: 4, works: 'The\nfigures', turn_down: '' })).status, 200);
  assert.equal((await p.state()).data.mine.scores[0].works, 'The figures');
  // Only JSON, and only what the round has.
  assert.equal((await s.call(links.s2, 'PUT', '/api/review/mark', 'verdict=keep', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await p.put('mark', { version: 'd1', page: '/', part: 'pricing', verdict: 'keep' })).status, 422);
  assert.equal((await p.put('mark', { version: 'd1', page: '/', part: 'hero', verdict: 'change', aspect: 'colour', way: 'purple' })).status, 422);
  assert.equal((await p.put('score', { version: 'd1', score: 6 })).status, 422);
  assert.equal((await s.call(links.s2, 'PUT', '/api/review/mark', 'x'.repeat(9000))).status, 413);
});

test('working days are Monday to Friday, in UTC, and the time of day carries over', () => {
  const at = (s) => Math.floor(Date.parse(s) / 1000);
  const after = (s) => new Date(workingDaysAfter(at(s)) * 1000).toISOString();
  assert.equal(after('2026-03-02T09:00:00Z'), '2026-03-09T09:00:00.000Z', 'Monday to Monday');
  assert.equal(after('2026-03-06T15:00:00Z'), '2026-03-13T15:00:00.000Z', 'Friday to Friday');
  assert.equal(after('2026-03-07T10:00:00Z'), '2026-03-13T10:00:00.000Z', 'Saturday to the Friday after');
  assert.equal(after('2026-03-08T10:00:00Z'), '2026-03-13T10:00:00.000Z', 'Sunday to the Friday after');
  assert.equal(after('2026-03-04T23:30:00Z'), '2026-03-11T23:30:00.000Z', 'Wednesday to Wednesday');
});
