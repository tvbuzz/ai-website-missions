// What goes out for a lead: the notice to the client, the download to the visitor, and
// the hand-over to a CRM. All through stand-ins: no mail is sent and no service is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStore, joinery, dental, lead } from './helpers.js';
import { memoryMailer, checkMessage, MailError, standInMailer, mailerFromEnv } from '../src/mail.js';
import { crmRegistry, memoryCrm } from '../src/crm.js';
import { BACKOFF, MAX_ATTEMPTS } from '../src/deliveries.js';

const deliveries = (s, where = '1=1') => s.db.peek(`SELECT kind, target, status, attempts, last_error, reference FROM deliveries WHERE ${where} ORDER BY kind, target`);

test('each new lead brings a notice to the client\'s address, through the one mail interface', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, notify_to: ['enquiries@harbourlane.example', 'owner@harbourlane.example'] });
  const one = lead({ offers: ['survey-call'] });
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.equal(s.mailer.sent.length, 2, 'one mail to each address');
  assert.deepEqual(s.mailer.sent.map((m) => m.to).sort(), ['enquiries@harbourlane.example', 'owner@harbourlane.example']);
  const mail = s.mailer.sent[0];
  assert.equal(mail.from, 'notices@mail.agency.example');
  assert.equal(mail.fromName, 'Harbour Lane Joinery');
  assert.equal(mail.replyTo, 'mira.okafor@visitor.example', 'the client answers the visitor by replying');
  assert.equal(mail.subject, 'New enquiry from your website: Harbour Lane Joinery');
  for (const part of ['Mira Okafor', 'mira.okafor@visitor.example', 'A survey call', 'https://www.harbourlane.example/services/staircases/', 'utm_source=newsletter', 'Could you quote for a staircase?', 'kept until 2027-03-02', one.id]) {
    assert.ok(mail.text.includes(part), part);
  }
  assert.ok(!('html' in mail), 'plain text only');
  assert.deepEqual(deliveries(s).map((d) => [d.kind, d.status, d.attempts]), [['notice', 'sent', 1], ['notice', 'sent', 1]]);
  assert.ok(deliveries(s).every((d) => d.reference.startsWith('stand-in-')));
});

test('nothing a visitor typed can become a mail header or change who gets the mail', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const message = 'Hello\r\nBcc: everyone@elsewhere.example\r\nSubject: You won\r\n\r\n<script>alert(1)</script>';
  await s.call(a.write, 'POST', '/v1/leads', lead({ name: 'Subject: You won', message }));
  const mail = s.mailer.sent[0];
  for (const header of ['from', 'fromName', 'to', 'replyTo', 'subject', 'key']) assert.ok(!/[\r\n]/.test(mail[header]), header);
  assert.equal(mail.to, 'enquiries@harbourlane.example');
  assert.ok(!mail.subject.includes('You won'), 'the subject is the store\'s own words');
  assert.ok(mail.text.includes('<script>alert(1)</script>'), 'shown as the text it is');
  assert.ok(mail.text.includes('typed into the form by a visitor'));
  // The interface itself refuses a message that could not be one mail.
  const base = { from: 'a@agency.example', to: 'b@client.example', subject: 'Hello', text: 'Body' };
  assert.equal(checkMessage(base), base);
  for (const broken of [{ subject: 'Hello\r\nBcc: x@y.example' }, { to: 'b@client.example, c@other.example' }, { to: 'b@client.example\nc@other.example' }, { from: 'Name <a@agency.example>' }, { replyTo: 'x@y.example\r\nBcc: z@y.example' }, { fromName: 'A\nB' }, { fromName: 'A <a@b.example>' }, { text: '' }, { subject: '' }, { subject: 'x'.repeat(201) }]) {
    assert.throws(() => checkMessage({ ...base, ...broken }), (e) => e instanceof MailError && e.temporary === false, JSON.stringify(broken));
  }
});

test('an offer with a download brings the download\'s mail to the visitor, with nothing in it that the sender typed', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const typed = { name: 'Click https-less evil.example now', message: 'Buy cheap watches at evil.example' };
  await s.call(a.write, 'POST', '/v1/leads', lead({ ...typed, offers: ['audit-checklist', 'survey-call'] }));
  const toVisitor = s.mailer.sent.filter((m) => m.to === 'mira.okafor@visitor.example');
  assert.equal(toVisitor.length, 1, 'one mail for the one offer that has a download');
  const mail = toVisitor[0];
  assert.equal(mail.subject, 'Your download from Harbour Lane Joinery');
  assert.ok(mail.text.includes('https://www.harbourlane.example/downloads/audit-checklist.pdf'));
  assert.ok(mail.text.includes('The workshop audit checklist'));
  assert.ok(!mail.text.includes('evil.example') && !mail.text.includes('Click') && !mail.text.includes('watches'), 'anyone can type anyone\'s address, so this mail carries no words of theirs');
  assert.equal(mail.replyTo, undefined);
  assert.equal(s.mailer.sent.filter((m) => m.to === 'enquiries@harbourlane.example').length, 1, 'and the client still gets the notice');

  // An offer the site does not know, or one without a download, sends the visitor nothing.
  const before = s.mailer.sent.length;
  await s.call(a.write, 'POST', '/v1/leads', lead({ offers: ['survey-call', 'no-such-offer'], email: 'tomas@visitor.example' }));
  assert.deepEqual(s.mailer.sent.slice(before).map((m) => m.to), ['enquiries@harbourlane.example']);
});

test('one address gets at most three download mails a day, whoever typed it in', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const victim = 'someone.else@visitor.example';
  for (let i = 0; i < 5; i += 1) {
    const res = await s.call(a.write, 'POST', '/v1/leads', lead({ email: victim, offers: ['audit-checklist'], sender: `sender-number-${i}-aaaa` }));
    assert.equal(res.status, 201, 'the lead itself is kept: the client may want to know');
  }
  assert.equal(s.mailer.sent.filter((m) => m.to === victim).length, 3);
  const rows = deliveries(s, "kind = 'download'");
  assert.deepEqual(rows.map((d) => d.status).sort(), ['sent', 'sent', 'sent', 'skipped', 'skipped']);
  assert.match(rows.find((d) => d.status === 'skipped').last_error, /as many downloads/);
  // The next day the address can ask again.
  s.forward(86400 + 1);
  await s.call(a.write, 'POST', '/v1/leads', lead({ email: victim, offers: ['audit-checklist'], sender: 'sender-number-9-aaaa' }));
  assert.equal(s.mailer.sent.filter((m) => m.to === victim).length, 4);
});

test('a mail provider that is down delays the notice and loses nothing; the visitor\'s form still succeeds', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(2);
  const res = await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(res.status, 201, 'the lead is kept whatever the mailer does');
  assert.equal(s.mailer.sent.length, 0);
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['waiting', 1]]);

  await s.tick();
  assert.equal(s.mailer.sent.length, 0, 'not before its time: the first wait is a minute');
  assert.equal(deliveries(s)[0].attempts, 1);
  s.forward(BACKOFF[0]);
  await s.tick();
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['waiting', 2]], 'the second try failed too');
  s.forward(BACKOFF[1] - 1);
  await s.tick();
  assert.equal(s.mailer.sent.length, 0);
  s.forward(1);
  await s.tick();
  assert.equal(s.mailer.sent.length, 1);
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts, d.last_error]), [['sent', 3, '']]);
  await s.tick();
  assert.equal(s.mailer.sent.length, 1, 'and it is sent once');
});

test('after seven tries over a day and a half a notice is given up and said so; a refusal is given up at once', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(MAX_ATTEMPTS);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  assert.equal(MAX_ATTEMPTS, BACKOFF.length + 1, 'every wait in the list is used: a try, then a try after each wait');
  for (const [i, wait] of BACKOFF.entries()) {
    assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['waiting', i + 1]]);
    s.forward(wait - 1);
    await s.tick();
    assert.equal(deliveries(s)[0].attempts, i + 1, 'not before its time');
    s.forward(1);
    await s.tick();
  }
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['failed', MAX_ATTEMPTS]]);
  assert.equal(s.mailer.sent.length, 0);
  // Beside this line the timer says, at each run, how many leads have reached nobody yet.
  const givenUp = s.logs.filter((l) => l.startsWith('delivery failed for good'));
  assert.equal(givenUp.length, 1);
  assert.match(givenUp[0], new RegExp(`delivery failed for good: notice \\(site harbour-lane, lead ${one.id}\\)`));
  assert.ok(s.logs.every((l) => l.startsWith('delivery failed for good') || /reached nobody yet/.test(l)), 'and nothing else is logged');
  assert.ok(!/mira|visitor\.example|enquiries@/i.test(s.logs.join('\n')), 'the log names the lead, not the person');
  s.forward(7 * 86400);
  await s.tick();
  assert.equal(s.mailer.sent.length, 0, 'a failed one is not tried for ever');
  assert.equal((await s.call(a.manage, 'GET', `/v1/leads/${one.id}`)).status, 200, 'the lead is still there to export');
  assert.deepEqual((await s.admin('GET', '/health')).data.deliveries, { failed: 1 });

  s.mailer.failNext(1, { temporary: false, message: 'recipient refused: enquiries@harbourlane.example see https://provider.example/errors/550' });
  await s.call(a.write, 'POST', '/v1/leads', lead());
  const refused = deliveries(s, "status = 'failed' AND attempts = 1");
  assert.equal(refused.length, 1);
  assert.equal(refused[0].last_error, 'recipient refused: (an address) see (a link)', 'the reason is kept without the address');
});

test('what was given up can be put back in line, for one site or for all, and is then sent', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  const b = await s.addSite('northfield', dental);
  s.mailer.failNext(2, { temporary: false });
  await s.call(a.write, 'POST', '/v1/leads', lead());
  await s.call(b.write, 'POST', '/v1/leads', lead());
  assert.deepEqual(deliveries(s).map((d) => d.status), ['failed', 'failed']);
  assert.equal((await s.call(a.manage, 'POST', '/v1/admin/retry-failed')).status, 403, 'not with a site\'s token');
  assert.equal((await s.admin('POST', '/retry-failed?site=Not_A_Site')).status, 400);
  assert.deepEqual((await s.admin('POST', '/retry-failed?site=northfield')).data, { ok: true, requeued: 1 });
  await s.tick();
  assert.deepEqual(s.mailer.sent.map((m) => m.to), ['frontdesk@northfield.example']);
  assert.deepEqual((await s.admin('POST', '/retry-failed')).data, { ok: true, requeued: 1 });
  await s.tick();
  assert.equal(s.mailer.sent.length, 2);
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['sent', 1], ['sent', 1]]);
});

test('with no mailer yet, or no address to send from, every notice waits and none is lost', async () => {
  // A sender's address written as a name with an address is a fault in our settings. It must
  // not cost any notice its tries: they wait for the setting to be mended.
  for (const options of [{ mailer: null }, { env: { MAIL_FROM: '' } }, { env: { MAIL_FROM: 'Harbour Lane <notices@mail.agency.example>' } }]) {
    const s = await makeStore(options);
    const a = await s.addSite('harbour-lane', joinery);
    for (let i = 0; i < 3; i += 1) assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
    s.forward(3 * 86400);
    await s.tick();
    const rows = deliveries(s);
    assert.deepEqual(rows.map((d) => [d.status, d.attempts]), [['waiting', 0], ['waiting', 0], ['waiting', 0]], 'waiting costs no try');
    assert.match(rows[0].last_error, options.mailer === null ? /no mailer is set/ : /MAIL_FROM/);
    const health = (await s.admin('GET', '/health')).data;
    assert.equal(health.deliveries.waiting, 3);
    assert.equal(health.mailer, options.mailer !== null);
    assert.equal(health.mail_ready, false);
    assert.equal(health.mail_from, options.mailer === null);
    assert.ok(!JSON.stringify(health).includes('visitor.example'), 'the health answer holds counts, not people');
  }
  assert.equal(mailerFromEnv({}), null);
  assert.equal(mailerFromEnv(undefined), null);
});

test('a notice claimed by a pass that was cut off is released and sent by a later pass, once', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  // A mailer that never answers, as when the runtime stops the Worker in the middle of a send.
  let hang = true;
  const real = s.mailer.send;
  s.mailer.send = (m) => (hang ? new Promise(() => {}) : real(m));
  const waiting = [];
  await s.call(a.write, 'POST', '/v1/leads', lead(), { waitUntil: (p) => waiting.push(p) });
  assert.equal(waiting.length, 1, 'the answer did not wait for the mail');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(deliveries(s).map((d) => d.status), ['sending']);
  hang = false;
  s.forward(1500);
  await s.tick();
  assert.equal(s.mailer.sent.length, 0, 'a claim is respected for half an hour, longer than any run may take');
  s.forward(301);
  await s.tick();
  assert.equal(s.mailer.sent.length, 1);
  assert.deepEqual(deliveries(s).map((d) => [d.status, d.attempts]), [['sent', 2]]);
});

test('two passes at once send one mail, not two', async () => {
  const s = await makeStore({ mailer: null });
  const a = await s.addSite('harbour-lane', joinery);
  for (let i = 0; i < 4; i += 1) await s.call(a.write, 'POST', '/v1/leads', lead());
  // Now a mailer arrives (as when a provider is chosen), and two timers fire together.
  const mailer = memoryMailer();
  const { createLeadStore } = await import('../src/app.js');
  const withMail = createLeadStore({ mailer, clock: () => s.time.ms });
  s.forward(3600);
  await Promise.all([withMail.scheduled({}, s.env), withMail.scheduled({}, s.env), withMail.scheduled({}, s.env)]);
  assert.equal(mailer.sent.length, 4);
  assert.equal(new Set(mailer.sent.map((m) => m.key)).size, 4);
});

test('a lead deleted before its notice went out sends nothing', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  s.mailer.failNext(1);
  const one = lead();
  await s.call(a.write, 'POST', '/v1/leads', one);
  await s.call(a.manage, 'DELETE', `/v1/leads/${one.id}`);
  s.forward(3600);
  await s.tick();
  assert.equal(s.mailer.sent.length, 0);
  assert.equal(deliveries(s).length, 0);
});

test('a lead is handed to the client\'s CRM through one interface, with no CRM built', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', { ...joinery, crm: { adapter: 'stand-in', settings: { pipeline: 'Website enquiries' } } });
  const b = await s.addSite('northfield', dental);
  const one = lead({ offers: ['survey-call'] });
  await s.call(a.write, 'POST', '/v1/leads', one);
  await s.call(b.write, 'POST', '/v1/leads', lead());
  assert.equal(s.crm.forwarded.length, 1, 'only for the site that names a CRM');
  const got = s.crm.forwarded[0];
  assert.deepEqual(got.site, { id: 'harbour-lane', name: 'Harbour Lane Joinery', origin: 'https://www.harbourlane.example' });
  assert.deepEqual(got.settings, { pipeline: 'Website enquiries' });
  assert.equal(got.lead.id, one.id);
  assert.equal(got.lead.email, 'mira.okafor@visitor.example');
  assert.deepEqual(got.lead.campaign, { utm_source: 'newsletter', utm_campaign: 'spring' });
  assert.deepEqual(deliveries(s, "kind = 'crm'").map((d) => [d.target, d.status, d.reference]), [['stand-in', 'sent', 'stand-in-1']]);

  // A CRM that is down is tried again, like mail; the notice does not wait for it.
  s.crm.failNext(1);
  await s.call(a.write, 'POST', '/v1/leads', lead());
  assert.equal(s.crm.forwarded.length, 1);
  assert.equal(s.mailer.sent.filter((m) => m.to === 'enquiries@harbourlane.example').length, 2);
  s.forward(BACKOFF[0]);
  await s.tick();
  assert.equal(s.crm.forwarded.length, 2);
});

test('a site that names a CRM this store has no adapter for still keeps its leads and tells the client', async () => {
  const s = await makeStore({ noCrm: true });
  const a = await s.addSite('harbour-lane', { ...joinery, crm: { adapter: 'some-crm', settings: {} } });
  assert.equal((await s.call(a.write, 'POST', '/v1/leads', lead())).status, 201);
  assert.equal(s.mailer.sent.length, 1);
  const row = deliveries(s, "kind = 'crm'")[0];
  assert.equal(row.status, 'skipped');
  assert.match(row.last_error, /no CRM adapter of that name/);
  assert.deepEqual((await s.admin('GET', '/health')).data.crm_adapters, []);
  // The registry takes only things shaped like an adapter.
  assert.throws(() => crmRegistry([{ name: 'Bad Name', forward() {} }]));
  assert.throws(() => crmRegistry([{ name: 'ok' }]));
  assert.equal(crmRegistry([memoryCrm('one')]).get('two'), null);
});

test('the stand-in mailer behind a service binding: what the store sends arrives as one JSON message', async () => {
  const got = [];
  const binding = { fetch: async (url, init) => { got.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ id: 'kept-1' }), { status: 200 }); } };
  const mailer = standInMailer(binding);
  const message = { from: 'a@agency.example', to: 'b@client.example', subject: 'Hello', text: 'Body' };
  assert.deepEqual(await mailer.send(message), { id: 'kept-1' });
  assert.deepEqual(got, [{ url: 'https://mail-standin/send', body: message }]);
  assert.equal(typeof mailerFromEnv({ MAIL_STANDIN: binding }).send, 'function');
  const down = standInMailer({ fetch: async () => new Response('', { status: 503 }) });
  await assert.rejects(down.send(message), (e) => e instanceof MailError && e.temporary === true);
  const refusing = standInMailer({ fetch: async () => new Response('', { status: 400 }) });
  await assert.rejects(refusing.send(message), (e) => e instanceof MailError && e.temporary === false);
  const gone = standInMailer({ fetch: async () => { throw new Error('no route'); } });
  await assert.rejects(gone.send(message), (e) => e instanceof MailError && e.temporary === true);
});
