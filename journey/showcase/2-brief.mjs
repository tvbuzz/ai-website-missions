// Step 2: the brief. The brief interview's server runs here (brief-chat's own app, on
// 127.0.0.1:8790, its address as its tests know it), with a clock fixed to a day. Four invented
// people of Fennick & Rye each paste the brief their own assistant wrote for them, and answer in
// the chat what the paste left open; the owner, who decides, signs in through the real sign-in
// pages in Chromium, invites the other three, sends the logo through the real upload page,
// reads the board of disagreements and settles what is theirs to settle. The assistants' side
// is the brief interview's own test script (brief-chat/test/pastes/fennick.js): no model is
// called. Every server reply below is the server's own.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openBrowser, shot, serveHandler, writeJson, WORK, here } from './lib.js';
import { CLIENT } from './client.js';
import { server, call } from '../../brief-chat/test/helpers.js';
import { createIntake, interviewStep, exportBriefs } from '../../brief-chat/src/intake.js';
import { writeSite } from '../../brief-chat/src/site-folder.js';
import * as fennick from '../../brief-chat/test/pastes/fennick.js';

// One change to the test's four briefs: the marketing lead's must-have "our Instagram feed on the
// home page" is left out of their paste and its reading. The generator builds no Instagram feed,
// so the decision-maker could not truthfully tick it, and approval would be held for good
// (as it was at the eighth join). The showcase says so beside the screens.
const INSTAGRAM = '\n\n**Must have:** our Instagram feed on the home page.';
const mod = {
  ...fennick,
  PEOPLE: fennick.PEOPLE.map((p) => p.who !== 'marketing' ? p : {
    ...p,
    text: (() => { if (!p.text.includes(INSTAGRAM)) throw new Error('the marketing paste changed'); return p.text.replace(INSTAGRAM, ''); })(),
    reading: { ...p.reading, answers: p.reading.answers.filter((a) => a.question !== 13) },
  }),
};

const work = path.join(WORK, 'fennick');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'brief'), { recursive: true });
const srv = server({ dir: fs.mkdtempSync(path.join(WORK, 'brief-data-')) });
const served = await new Promise((resolve, reject) => serveHandler((req) => srv.handle(req, { caller: '127.0.0.1' }), { port: 8790 }).then(resolve, reject));
// Served on 127.0.0.1:8790, the address the brief server's own tests give it.
const BASE = 'http://127.0.0.1:8790';
const transcript = [];
const said = (who, tool, args, result, note) => transcript.push({ who, tool, args, result, ...(note ? { note } : {}) });
const tcall = async (who, codeOrToken, tool, args = {}) => { const r = await call(srv.handle, codeOrToken, tool, args); said(who, tool, args, r.ok ? r.data : { error: r.message }); return r; };

const made = createIntake(srv.store, { label: mod.INTAKE.label, deciderRole: mod.INTAKE.decider, today: srv.clock.today(), testData: true });
const { browser, context, page, problems } = await openBrowser();
const via = (u) => u.replace(BASE, served.origin);
try {
  // ---- the owner's assistant signs in: the real sign-in pages, in a browser ------------------
  const redirect = 'https://assistant.example/callback';
  const reg = await (await srv.handle(new Request(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Your assistant', redirect_uris: [redirect] }) }))).json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st', resource: `${BASE}/mcp`, scope: 'brief' });
  await page.goto(via(`${BASE}/authorize?${q}`));
  const codeBox = page.locator('input[name="code"]');
  await codeBox.fill(made.code);
  // A sign-in code goes in no picture: it is blurred, on this page and the next.
  await page.addStyleTag({ content: 'input[name="code"]{filter:blur(6px)}' });
  await shot(page, '08-brief-sign-in.png', { full: true, maxHeight: 1400, step: 'brief', how: 'The brief server\'s own sign-in page, opened by an assistant\'s sign-in. The code is the one the brief\'s mail carries.' });
  // A form posts to the server's base address: send it to the port the browser can reach.
  await page.locator('form').filter({ has: codeBox }).locator('button[type="submit"], button').first().click();
  await page.waitForLoadState();
  await page.addStyleTag({ content: '.own,code,input[name="code"]{filter:blur(6px)}' });
  await shot(page, '09-brief-consent.png', { full: true, maxHeight: 1400, step: 'brief', how: 'The page that asks whether this assistant may take the owner\'s part of the brief.' });
  const back = page.waitForRequest(/assistant\.example/);
  await page.getByRole('button', { name: /allow/i }).first().click();
  const code = new URL((await back).url()).searchParams.get('code');
  // The assistant's own address is not reached from here: the browser stops on an error page.
  await page.waitForTimeout(500);
  await page.goto('about:blank');
  const tok = await (await srv.handle(new Request(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }).toString() }))).json();
  if (!tok.access_token) throw new Error(`no token: ${JSON.stringify(tok)}`);
  const ownerToken = tok.access_token;

  // ---- the owner starts, invites the other three, and pastes their brief ---------------------
  await tcall('owner', ownerToken, 'start_interview');
  const [decider, ...others] = mod.PEOPLE;
  const codes = { [decider.who]: ownerToken };
  for (const p of others) { const r = await tcall('owner', ownerToken, 'invite_stakeholder', { role: p.role }); if (!r.ok) throw new Error(r.message); codes[p.who] = r.data.invitation; }
  for (const p of mod.PEOPLE) {
    const first = await tcall(p.who, codes[p.who], 'paste_my_brief', { text: p.text });
    if (!first.ok) throw new Error(first.message);
    const r = await tcall(p.who, codes[p.who], 'paste_my_brief', { text: p.text, ...p.reading });
    if (!r.ok) throw new Error(`${p.who}: ${r.message}`);
    // What the paste left open, asked in the chat, answered in the person's words.
    const chat = new Map((p.chat || []).map((t) => [t.question, t]));
    let guard = 0;
    while (chat.size && guard++ < 40) {
      const st = await tcall(p.who, codes[p.who], 'start_interview');
      const qq = st.data.question;
      if (!qq || !qq.number) break;
      const turn = chat.get(qq.number);
      let input;
      if (turn) { input = turn; chat.delete(qq.number); } else if (qq.from_their_paste?.reading) input = { question: qq.number, said: [].concat(qq.from_their_paste.their_words || []).join(' ') || 'As in my brief.', reading: qq.from_their_paste.reading };
      else input = { question: qq.number, said: 'skip', skipped: true };
      const a = await tcall(p.who, codes[p.who], 'answer', input);
      if (!a.ok) throw new Error(`${p.who} answer ${qq.number}: ${a.message}`);
    }
    if (p.who === 'owner') {
      // The logo: the server gives the owner a link of their own, and they pick the file.
      const l = await tcall('owner', ownerToken, 'send_logo', {});
      const link = l.data?.upload_link || l.data?.link || JSON.stringify(l.data).match(/https?:\/\/[^"\s]+\/logo\/lg_[A-Za-z0-9_-]+/)?.[0];
      if (!link) throw new Error(`no logo link: ${JSON.stringify(l)}`);
      await page.goto(via(link));
      await shot(page, '10-logo-upload.png', { full: true, maxHeight: 1400, step: 'brief', how: 'The upload page the owner\'s logo link opens: one file, for one day.' });
      await page.locator('input[type="file"]').setInputFiles(path.join(here, 'logo.svg'));
      await page.locator('button[type="submit"], button').first().click();
      await page.waitForLoadState();
      await shot(page, '11-logo-received.png', { full: true, maxHeight: 1400, step: 'brief', how: 'The same page after the file passed the logo check. The logo is invented for this showcase.' });
    }
  }
  for (const person of srv.store.read(made.intake).people) { const r = await interviewStep(srv.store, { intake: made.intake, person: person.id }, srv.clock.today(), 'hand_in'); said(person.role || person.id, 'hand in (as bin/intake.js hand-in does)', {}, r); }

  // ---- the owner reads the board of disagreements and settles what is theirs -----------------
  const board = await tcall('owner', ownerToken, 'intake_status');
  for (const s of mod.SETTLE) {
    const now = await call(srv.handle, ownerToken, 'intake_status');
    const c = now.data.board.find((x) => s.question.test(x.question) && x.state === 'open');
    if (!c) { console.log(`settle: no open card matches ${s.question}`); continue; }
    await tcall('owner', ownerToken, 'settle_disagreement', { card: c.card, value: s.value, ...(s.reason ? { reason: s.reason } : {}) });
  }
  const after = await tcall('owner', ownerToken, 'intake_status');
  const out = exportBriefs(srv.store, made.intake, srv.clock.today());
  writeJson(path.join(work, 'brief', 'brief.json'), out.merged);
  writeSite(path.join(work, 'site-before-samples'), out.merged, mod.SITE, { logo: out.logo });
  writeJson(path.join(WORK, 'brief-transcript.json'), { intake: made.intake, people: srv.store.read(made.intake).people.map((p) => ({ id: p.id, role: p.role })), transcript });
  console.log(`merged: ${out.merged.status}; directions ${out.merged.directions.map((d) => `${d.id} ${d.name}`).join('; ')}; logo ${out.logo ? 'yes' : 'no'}; board ${board.data.board?.length} cards, open after ${after.data.board.filter((c) => c.state === 'open').length}`);
} finally {
  if (problems.length) console.log('browser problems:', problems);
  await browser.close();
  await served.close();
}
