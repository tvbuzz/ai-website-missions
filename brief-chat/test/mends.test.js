// The faults a separate check found in the first version, each tried again the way the check
// showed it. Every company, person and answer here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { server, rpc, call, connect, runScript, BASE } from './helpers.js';
import { createIntake, exportBriefs } from '../src/intake.js';
import { createApp } from '../src/app.js';
import * as quillmere from './scripts/quillmere.js';

const Q = quillmere;
const convs = () => structuredClone(Q.CONVERSATIONS);
// The last answer to one question in one conversation, to change it.
const turn = (turns, q) => turns.filter(([t, a]) => t === 'answer' && a.question === q).at(-1)[1];
const merged = (run) => exportBriefs(run.srv.store, run.intake, run.srv.clock.today()).merged;
const board = async (run, who) => (await call(run.srv.handle, run.codes[who], 'intake_status')).data;
const form = (body) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });

// ---- 1. An assistant can connect: OAuth sign-in, as Claude, ChatGPT and Gemini need -------------
test('an assistant finds the sign-in from a 401, signs in with the code typed once, and gets a token for that person only', async () => {
  const srv = server();
  const made = createIntake(srv.store, { label: 'Fernhollow Bakery', deciderRole: 'Owner', today: srv.clock.today(), testData: true });
  const anon = await srv.handle(new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(anon.status, 401);
  const challenge = anon.headers.get('www-authenticate');
  const meta = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  assert.equal(meta, `${BASE}/.well-known/oauth-protected-resource/mcp`, 'the 401 names where to sign in');
  const pr = await (await srv.handle(new Request(meta))).json();
  assert.equal(pr.resource, `${BASE}/mcp`, 'the resource is the server\'s own address, exactly');
  const as = await (await srv.handle(new Request(`${pr.authorization_servers[0]}/.well-known/oauth-authorization-server`))).json();
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.ok(as.registration_endpoint, 'automatic registration, which all three assistants can use');

  const c = await connect(srv.handle, made.code);
  assert.ok(c.token, 'signed in');
  assert.equal(c.iss, BASE);
  assert.equal(c.state, 'st');
  const r = await rpc(srv.handle, c.token, 'tools/call', { name: 'start_interview', arguments: {} });
  assert.equal(r.body.result.structuredContent.you_are.role_invited_as, 'Owner');

  // The code itself is never a token.
  const raw = await srv.handle(new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${made.code}`, 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }));
  assert.equal(raw.status, 401, 'a code sent as a token is refused');

  // Refresh: a new pair; the old refresh token shown again cuts the grant off.
  const refresh = (rt) => srv.handle(new Request(`${BASE}/token`, form({ grant_type: 'refresh_token', refresh_token: rt, client_id: c.client_id })));
  const fresh = await (await refresh(c.refresh)).json();
  assert.ok(fresh.access_token && fresh.refresh_token && fresh.refresh_token !== c.refresh);
  const reused = await refresh(c.refresh);
  assert.equal(reused.status, 400);
  assert.equal((await rpc(srv.handle, fresh.access_token, 'tools/list')).status, 401, 'reuse of a replaced refresh token ends the grant');

  // Nothing in the files works as a token or a code.
  const files = fs.readdirSync(srv.dir, { recursive: true }).map((f) => `${srv.dir}/${f}`).filter((f) => fs.statSync(f).isFile());
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const secret of [c.token, c.refresh, fresh.access_token, c.own]) assert.ok(!text.includes(secret), `${f} holds no token or code in the clear`);
  }
});

test('the sign-in refuses what the flow does not allow', async () => {
  const srv = server();
  const made = createIntake(srv.store, { label: 'Fernhollow Bakery', deciderRole: 'Owner', today: srv.clock.today() });
  const reg = await (await srv.handle(new Request(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) }))).json();
  assert.equal(reg.error, 'invalid_redirect_uri', 'plain http is only for this machine');
  const ok = await (await srv.handle(new Request(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://assistant.example/cb'] }) }))).json();
  const noPkce = await srv.handle(new Request(`${BASE}/authorize?${new URLSearchParams({ response_type: 'code', client_id: ok.client_id, redirect_uri: 'https://assistant.example/cb' })}`, { redirect: 'manual' }));
  assert.equal(noPkce.status, 303);
  assert.match(noPkce.headers.get('location'), /error=invalid_request/);
  const elsewhere = await srv.handle(new Request(`${BASE}/authorize?${new URLSearchParams({ response_type: 'code', client_id: ok.client_id, redirect_uri: 'https://other.example/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })}`));
  assert.equal(elsewhere.status, 400, 'an unregistered return address gets a page, not a redirect');
  // Five wrong codes end the sign-in.
  const page = await (await srv.handle(new Request(`${BASE}/authorize?${new URLSearchParams({ response_type: 'code', client_id: ok.client_id, redirect_uri: 'https://assistant.example/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })}`))).text();
  const request = /name="request" value="([^"]+)"/.exec(page)[1];
  let last;
  for (let i = 0; i < 5; i++) last = await (await srv.handle(new Request(`${BASE}/authorize/code`, form({ request, code: `bc_${'x'.repeat(30)}${i}` })))).text();
  assert.match(last, /Too many wrong codes/);
  const after = await (await srv.handle(new Request(`${BASE}/authorize/code`, form({ request, code: made.code })))).text();
  assert.match(after, /expired/, 'the right code no longer helps on that sign-in');
});

// ---- 2. A reworded figure does not get round the expert's "no" ---------------------------------------
test('the same figure in other words is one claim: one card, and the expert\'s "no" stands', async () => {
  const c = convs();
  const ac = turn(c[1].turns, 6);
  ac.reading.proof[0].text = 'More than 300 classrooms surveyed';
  ac.reading.proof[0].may_show = 'no';
  c.splice(5, 1); // the acoustician does not come back to settle
  const run = await runScript({ ...Q, CONVERSATIONS: c });
  const m = merged(run);
  const figures = m.proof.filter((p) => /300/.test(p.text));
  assert.equal(figures.length, 1, 'one claim, not two');
  assert.equal(figures[0].may_show, 'no');
  assert.match(figures[0].note, /More than 300 classrooms surveyed/, 'the other wording is kept on record');
  const card = m.conflicts.find((x) => x.field === `/proof/${m.proof.indexOf(figures[0])}/may_show`);
  assert.ok(card, 'the difference is a card');
  assert.deepEqual(card.positions.map((p) => p.value).sort(), ['no', 'yes']);
});

// The fourth join's check: one person who gives the same figure twice made two items, and the
// expert's "no" landed on the first only, so the second could be shown and the brief was ready.
// One person's repeated claim is one item, with their other wording on record.
test('one person who gives the same figure twice makes one claim: the expert\'s "no" covers every wording of it', async () => {
  const c = convs();
  turn(c[0].turns, 6).reading.proof.push({ type: 'statistic', text: 'Surveyed 300 classrooms', may_show: 'yes' });
  const ac = turn(c[1].turns, 6);
  ac.reading.proof[0].text = 'More than 300 classrooms surveyed';
  ac.reading.proof[0].may_show = 'no';
  c.splice(5, 1); // the acoustician does not come back to settle
  const run = await runScript({ ...Q, CONVERSATIONS: c });
  const m = merged(run);
  const figures = m.proof.filter((p) => /300/.test(p.text));
  assert.deepEqual(figures.map((p) => [p.text, p.may_show]), [['Over 300 classrooms surveyed', 'no']], 'one claim, and it may not be shown');
  assert.match(figures[0].note, /Surveyed 300 classrooms/, 'the person\'s other wording is kept on record');
  assert.match(figures[0].note, /More than 300 classrooms surveyed/);
  const cards = m.conflicts.filter((x) => /300/.test(x.question));
  assert.equal(cards.length, 1, 'one card for the claim');
  assert.deepEqual(cards[0].positions.map((p) => [p.value, p.by.length]).sort(), [['no', 1], ['yes', 1]], 'each person once');
  // The brief may be ready, but with no wording of the figure left to show.
  assert.equal(m.proof.filter((p) => /300/.test(p.text) && p.may_show !== 'no').length, 0, 'no wording of the figure may be shown');
});

// One person who says the same figure twice, once "yes" and once "no", is held to the more careful word.
test('one person\'s two words on one figure: the more careful stands', async () => {
  const c = convs();
  const md = turn(c[0].turns, 6);
  md.reading.proof.push({ type: 'statistic', text: 'Surveyed 300 classrooms', may_show: 'no' });
  const m = merged(await runScript({ ...Q, CONVERSATIONS: c }));
  const figures = m.proof.filter((p) => /300/.test(p.text));
  assert.equal(figures.length, 1);
  assert.notEqual(figures[0].may_show, 'yes');
});

// ---- 3. The expert's own "no" is not turned to "yes" by silence ------------------------------------------
test('the person whose field it is settles a fact by their own brief at once; silence changes nothing; the decision-maker may overrule', async () => {
  const c = convs();
  turn(c[1].turns, 6).reading.proof[0].may_show = 'no';
  const settles = c.splice(4, 2); // neither the marketing manager nor the acoustician comes back
  const run = await runScript({ ...Q, CONVERSATIONS: c });
  const field = (m) => m.conflicts.find((x) => x.question === 'May "Over 300 classrooms surveyed" be shown?');
  let m = merged(run);
  assert.equal(field(m).resolution.state, 'settled');
  assert.equal(field(m).resolution.method, 'lens_owner');
  assert.equal(m.proof[0].may_show, 'no');
  run.srv.clock.set('2026-12-17');
  m = merged(run);
  assert.equal(m.proof[0].may_show, 'no', 'eight working days later, still the expert\'s "no"');
  assert.equal(field(m).resolution.method, 'lens_owner');
  // The decision-maker may overrule; it is recorded as theirs.
  const st = await board(run, 'md');
  const card = st.board.find((x) => x.question === 'May "Over 300 classrooms surveyed" be shown?');
  assert.equal(card.you_may_settle, true);
  const over = await call(run.srv.handle, run.codes.md, 'settle_disagreement', { card: card.card, value: 'yes', reason: 'Our survey log shows 312.' });
  assert.equal(over.data.how, 'decider');
  assert.equal(merged(run).proof[0].may_show, 'yes');
  assert.ok(settles.length);
});

// ---- 4. A reading holds only figures and names the person said ----------------------------------------------
test('a figure nobody said is kept as "confirm first"; a name nobody said is refused', async () => {
  const srv = server();
  const made = createIntake(srv.store, { label: 'Quillmere Acoustics', deciderRole: 'Managing director', today: srv.clock.today(), testData: true });
  const ask = (tool, args) => call(srv.handle, made.code, tool, args);
  for (const [, a] of Q.CONVERSATIONS[0].turns.filter(([t, x]) => t === 'answer' && x.question <= 5)) await ask('answer', a);
  const r = await ask('answer', { question: 6, said: 'We have done a lot of schools.', reading: { proof: [{ type: 'statistic', text: '97% of classrooms pass the standard after our work', may_show: 'yes' }] } });
  assert.equal(r.ok, true);
  assert.match(JSON.stringify(r.data.notice), /97/);
  const back = await ask('revisit_question', { question: 6 });
  assert.equal(back.data.before.reading.proof[0].may_show, 'confirm_first', 'never shown on the assistant\'s word');
  assert.match(back.data.before.reading.proof[0].note, /Not in their own words: 97/);
  const name = await ask('answer', { question: 6, said: 'A council liked our work.', reading: { proof: [{ type: 'client_name', text: 'Hartfield Council', may_show: 'yes' }] } });
  assert.equal(name.ok, true);
  const back2 = await ask('revisit_question', { question: 6 });
  assert.equal(back2.data.before.reading.proof[0].may_show, 'confirm_first');
  // Words they said in another order are theirs: no false alarm.
  const own = await ask('answer', { question: 6, said: 'Both of us are chartered physiotherapists.', reading: { proof: [{ type: 'certification', text: 'Both physiotherapists are chartered', may_show: 'yes' }] } });
  assert.equal(own.ok, true);
  assert.equal((await ask('revisit_question', { question: 6 })).data.before.reading.proof[0].may_show, 'yes');
  const offer = await ask('answer', { question: 6, said: 'Nothing yet.', skipped: true });
  assert.equal(offer.ok, true);
  await ask('revisit_question', { question: 5 });
  const invented = await ask('answer', { question: 5, said: 'Surveys.', reading: { offers: [{ name: 'Acoustic surveys', one_liner: 'Certified by Soundmark in 24 hours.' }] } });
  assert.equal(invented.ok, false);
  assert.match(invented.message, /Soundmark/);
  assert.match(invented.message, /24/);
});

// ---- 5. Must-have against must-never is the decision-maker's card ------------------------------------------
test('one person\'s walk-away section against another\'s "never" is a hard clash for the decision-maker', async () => {
  const c = convs();
  const mk = turn(c[2].turns, 13);
  mk.said = 'Must have our classroom photos. Never a carousel. Never a results section, figures scare people.';
  mk.reading.must_nots.push({ text: 'Never a results section.', kind: 'section', section: 'results' });
  const run = await runScript({ ...Q, CONVERSATIONS: c.slice(0, 6) });
  let m = merged(run);
  const card = m.conflicts.find((x) => x.field === '/content/home_sections');
  assert.ok(card, 'a card');
  assert.equal(card.kind, 'hard_clash');
  assert.ok(card.positions.some((p) => p.strength === 'must'));
  assert.notEqual(m.status, 'ready', 'no directions while it is open');
  assert.equal(m.directions, undefined);
  const st = await board(run, 'md');
  assert.ok(st.rules_in_words_to_read.some((r) => /carousel/.test(r.rule)), 'rules in words are listed for the decision-maker to read');
  const b = st.board.find((x) => x.kind === 'hard_clash');
  assert.equal(b.you_may_settle, true);
  const other = await call(run.srv.handle, run.codes.mk, 'settle_disagreement', { card: b.card, value: 'leave_out' });
  assert.equal(other.ok, false, 'only the decision-maker');
  await call(run.srv.handle, run.codes.md, 'settle_disagreement', { card: b.card, value: 'leave_out' });
  m = merged(run);
  assert.equal(m.status, 'ready');
  assert.ok(!m.content.home_sections.some((s) => s.type === 'results'));
  assert.ok(!m.must_haves.some((r) => r.check?.target === 'results'), 'the losing rule leaves the list');
  assert.match(JSON.stringify(m.conflicts.find((x) => x.field === '/content/home_sections').positions), /Measured results for each project/, 'and stays on the card\'s record');
});

// ---- 6. An invitation works once, never in the decision-maker's chat, and can be withdrawn ------------------
test('an invitation is no token, works once on the sign-in page, and can be withdrawn; the invited job stays beside the stated one', async () => {
  const run = await runScript({ ...Q, CONVERSATIONS: [convs()[0]] });
  const { srv } = run;
  const invitation = run.codes.ac;
  // In the decision-maker's chat, the invitation is just text: as a token it is refused.
  const raw = await srv.handle(new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${invitation}`, 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_interview', arguments: {} } }) }));
  assert.equal(raw.status, 401);
  // First use, by the acoustician's assistant: spent, and swapped for their own code.
  const first = await connect(srv.handle, invitation, { clientName: 'Their assistant' });
  assert.ok(first.token && first.own && first.own !== invitation);
  const again = await connect(srv.handle, invitation);
  assert.ok(again.refused);
  assert.match(again.refused, /used already/);
  const second = await connect(srv.handle, first.own, { clientName: 'Their other assistant' });
  assert.ok(second.token, 'their own code connects another assistant');
  const st = await board(run, 'md');
  const acRow = st.people.find((p) => p.who === 'Principal acoustician');
  assert.equal(acRow.signed_in.length, 2, 'the decision-maker sees each sign-in');
  assert.match(acRow.signed_in[0], /Their assistant/);

  // A colleague's own answer to question 2 does not replace the job they were invited as.
  const mk = await connect(srv.handle, run.codes.mk);
  for (const [t, a] of convs()[2].turns) {
    if (t !== 'answer' && t !== 'finish_my_brief') continue;
    const args = t === 'answer' && a.question === 2 ? { question: 2, said: 'Head of brand and marketing.', reading: { role: 'Head of brand and marketing', lens: 'brand' } } : a;
    await call(srv.handle, mk.token, t, args);
  }
  const st2 = await board(run, 'md');
  const mkRow = st2.people.find((p) => p.invited_as === 'Marketing manager');
  assert.equal(mkRow.who, 'Head of brand and marketing');

  // Withdrawn: every assistant of theirs is cut off, their codes are dead, nobody waits for them.
  const w = await call(srv.handle, run.codes.md, 'withdraw_stakeholder', { who: 'Principal acoustician' });
  assert.equal(w.ok, true);
  assert.equal((await rpc(srv.handle, first.token, 'tools/list')).status, 401);
  assert.equal((await rpc(srv.handle, second.token, 'tools/list')).status, 401);
  assert.ok((await connect(srv.handle, first.own)).refused);
  const notMine = await call(srv.handle, mk.token, 'withdraw_stakeholder', { who: 'Managing director' });
  assert.equal(notMine.ok, false, 'only the decision-maker withdraws');
  const st3 = await board(run, 'md');
  assert.equal(st3.merged, true, 'nobody waits for a withdrawn person');
  const m = merged(run);
  assert.ok(!m.stakeholders.some((s) => s.role.startsWith('Principal acoustician')));
  assert.equal(m.stakeholders.find((s) => s.id === 's3').role, 'Head of brand and marketing (invited as Marketing manager)');
});

// ---- 7. No request ends the server ---------------------------------------------------------------------
test('a fault inside any request is answered with a 500, and the server goes on', async () => {
  const srv = server();
  const broken = { ...srv.store, signin() { throw new Error('the disk is gone'); } };
  const app = createApp({ store: broken, base: BASE, log: () => {} });
  const r = await app.handle(new Request(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://assistant.example/cb'] }) }));
  assert.equal(r.status, 500);
  const after = await app.handle(new Request(`${BASE}/.well-known/oauth-protected-resource`));
  assert.equal(after.status, 200);
  assert.equal((await after.json()).resource, `${BASE}/mcp`, 'its addresses come from the fixed base');
});

// ---- 8. More than five key messages: a priority card, and none lost --------------------------------------------
test('with more than five key messages, whose come first is the decision-maker\'s card, and every message stays on record', async () => {
  const c = convs();
  const fin = (turns, km) => { turns.find(([n]) => n === 'finish_my_brief')[1].key_messages = km; };
  fin(c[1].turns, ['We measure rooms and say what to fix', 'Architects who specify acoustic treatment in new schools', 'They want numbers they can put in a specification']);
  fin(c[2].turns, ['Acoustic consultants for schools and offices', 'Facilities managers at schools and colleges', 'who want quieter classrooms and fear disruption during term']);
  const run = await runScript({ ...Q, CONVERSATIONS: c.slice(0, 6) });
  let m = merged(run);
  const card = m.conflicts.find((x) => x.field === '/content/key_messages');
  assert.ok(card, 'a card');
  assert.equal(card.kind, 'priority');
  assert.ok(JSON.stringify(m).includes('fear disruption during term'), 'the seventh message is on record');
  assert.notEqual(m.status, 'ready');
  const st = await board(run, 'md');
  const b = st.board.find((x) => x.kind === 'priority' && /key messages/.test(x.question));
  const theirs = b.sides.find((s) => s.who.includes('Marketing manager')).value;
  await call(run.srv.handle, run.codes.md, 'settle_disagreement', { card: b.card, value: theirs });
  m = merged(run);
  assert.equal(m.status, 'ready');
  assert.deepEqual(m.content.key_messages.slice(0, 3), theirs);
  assert.equal(m.content.key_messages.length, 5);
});

// ---- the smaller points ----------------------------------------------------------------------------
test('a reading quotes at least three words, one of them a word that carries meaning; a settled value has a shape', async () => {
  const { quotes } = await import('../src/text.js');
  assert.equal(quotes('we were at the shop', 'at the'), false);
  assert.equal(quotes('we were at the end of it', 'at the end'), false, 'no word that carries meaning');
  assert.equal(quotes('plain heavy headings are good', 'plain heavy headings'), true);
  const run = await runScript({ ...Q, CONVERSATIONS: convs().slice(0, 3) });
  const deep = JSON.parse('['.repeat(2000) + ']'.repeat(2000));
  const r = await call(run.srv.handle, run.codes.md, 'settle_disagreement', { card: 'c1', value: deep });
  assert.equal(r.ok, false);
  assert.match(r.message, /could not use those arguments/);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.dependencies?.ajv, 'the schema checker it imports is declared');
});
