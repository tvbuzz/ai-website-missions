// Two edges of lead capture that a review of the joined work found, each with the test that
// fails when the mend is taken out:
//   - an address pasted with an unseen mark at one end (a zero-width blank, a turning mark)
//     was refused, though a blank there was taken off, and the visitor could not see why;
//   - a visitor's long name could fold so that a line reading "Email: someone else's address"
//     stood above the true address in the notice to the site's owner.
// Every person, company and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeStore, joinery, lead, here } from './helpers.js';
import { isEmail, tidyEmail, EMAIL_EDGES } from '../src/util.js';
import { checkLead } from '../src/validate.js';
import { noticeMessage } from '../src/notify.js';
import { validateLead } from '../../core/foundation/forms/lead-handler.js';

const TRUE_ADDRESS = 'mira.okafor@visitor.example';
// Each kind of letter that shows as nothing and that a paste can bring along: blanks, the
// braille blank and the fillers, zero-width and turning marks, the soft hyphen, selectors and
// tags, control characters, the line separator.
const AT_THE_ENDS = [0x20, 0x09, 0x0a, 0x0d, 0xa0, 0x2003, 0x3000, 0x2800, 0x3164, 0x115f, 0x1160, 0xffa0, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0xad, 0x34f, 0x180e,
  0x200e, 0x200f, 0x61c, 0x202a, 0x202e, 0x2066, 0x2069, 0xfe0f, 0xe0061, 0xe0100, 0x1d173, 0x00, 0x1b, 0x7f, 0x85, 0x2028];
const pasted = [];
for (const code of AT_THE_ENDS) {
  const mark = String.fromCodePoint(code);
  const name = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  pasted.push([`${name} at the end`, `${TRUE_ADDRESS}${mark}`], [`${name} in front`, `${mark}${TRUE_ADDRESS}`], [`${name} at both ends, three times`, `${mark.repeat(3)} ${TRUE_ADDRESS} ${mark.repeat(3)}`]);
}

test('an address pasted with an unseen mark at an end is taken, as one with a blank there is: the same by the form function and the store', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  for (const [i, [what, address]] of pasted.entries()) {
    const onSite = validateLead({ name: 'Mira Okafor', email: address });
    assert.equal(onSite.fields.email, undefined, `the form function takes it: ${what}`);
    assert.equal(onSite.lead.email, TRUE_ADDRESS, `and passes on the address that shows: ${what}`);
    const inStore = checkLead(lead({ email: address }));
    assert.equal(inStore.errors.email, undefined, `the store's check takes it: ${what}`);
    assert.equal(inStore.lead.email, TRUE_ADDRESS, what);
    assert.equal(tidyEmail(address), TRUE_ADDRESS, what);
    // And as the store is called: the lead is kept with the address as it shows.
    const res = await s.call(a.write, 'POST', '/v1/leads', lead({ email: address, message: `Pasted, ${what}.`, sender: `sender-${i}` }));
    assert.equal(res.status, 201, what);
  }
  const kept = s.db.peek('SELECT DISTINCT email FROM leads');
  assert.deepEqual(kept, [{ email: TRUE_ADDRESS }], 'every lead holds the address with nothing unseen around it');
  // The owner's notice answers to that address.
  assert.ok(s.mailer.sent.filter((m) => m.to === 'enquiries@harbourlane.example').every((m) => m.replyTo === TRUE_ADDRESS));
  // Deleting a person's leads by an address pasted the same way finds them.
  const erased = await s.call(a.manage, 'POST', '/v1/leads/erase', { email: `\u200b${TRUE_ADDRESS}\u200b` });
  assert.equal(erased.status, 200);
  assert.equal(erased.data.deleted, pasted.length);
});

test('a mark inside an address is still refused, wherever else marks stand; and the rule of the ends is the same text in both files', () => {
  for (const [what, inside] of [['zero-width blank', 'mira\u200bokafor@visitor.example'], ['turning mark', 'mira\u202e.okafor@visitor.example'], ['soft hyphen', 'mira\u00adokafor@visitor.example'], ['in the domain', 'mira@visi\u200btor.example']]) {
    for (const address of [inside, `\u200b${inside}\u200b`, ` ${inside} `]) {
      assert.ok(validateLead({ name: 'Mira Okafor', email: address }).fields.email, what);
      assert.ok(checkLead(lead({ email: address })).errors.email, what);
      assert.ok(!isEmail(tidyEmail(address)), what);
    }
  }
  // Nothing but marks is no address, and is asked for as a missing one by the form.
  assert.equal(validateLead({ name: 'Mira Okafor', email: '\u200b\u200e \u2800' }).fields.email, 'Please give your email address.');
  // A letter of private use or half a pair shows as a box, not as nothing: refused, ends or not.
  for (const odd of ['\ue000', '\ud83d']) assert.ok(validateLead({ name: 'Mira Okafor', email: `${TRUE_ADDRESS}${odd}` }).fields.email);
  const handler = fs.readFileSync(path.join(here, '..', '..', 'core', 'foundation', 'forms', 'lead-handler.js'), 'utf8');
  assert.ok(handler.includes(`const EMAIL_EDGES = ${EMAIL_EDGES};`), 'the handler takes off the same ends as the store');
  assert.ok(handler.includes(".replace(EMAIL_EDGES, '')"), 'and uses the rule on the address');
});

// --- The notice ---------------------------------------------------------------------------
const site = { id: 'harbour-lane', name: 'Harbour Lane Joinery', origin: 'https://www.harbourlane.example', offers: { 'survey-call': { title: 'A survey call' } } };
const plain = {
  id: '0b61bd43-bfc5-4a5c-a22d-3ce6f75d1004', name: 'Mira Okafor', email: TRUE_ADDRESS, message: 'Could you quote for a staircase?',
  offers: ['survey-call'], offers_unlisted: [], page: '/contact/', campaign: {}, returning_visitor: true, received_at: '2026-03-02T09:00:00.000Z', expires_at: '2027-03-02T09:00:00.000Z',
};
const notice = (over) => noticeMessage({ site, lead: { ...plain, ...over }, to: 'enquiries@harbourlane.example', from: 'notices@mail.agency.example' });
// The words our own lines begin with, marked or not.
const OURS = ['Name:', 'Email:', 'Asked for:', 'Returning:', 'Received:', 'Page:', 'Campaign:', 'Named as an offer', 'Message:', 'Sent along', 'A new enquiry', 'Reply to', 'This enquiry', 'The name, the address'];
const LABELLED = ['> Name:      ', '> Email:     ', '> Page:      ', '> Campaign:  ', '> Named as an offer, and not one of this site\'s: '];
// Every line above the message that begins with a mark and then a letter is one of our labelled
// first lines, each label once; and no line anywhere in the notice but ours begins with words of ours.
function noLookAlikes(mail, what) {
  const lines = mail.text.split('\n');
  const head = lines.slice(0, lines.indexOf('Message:'));
  const starts = head.filter((l) => /^> \S/.test(l));
  for (const l of starts) assert.ok(LABELLED.some((label) => l.startsWith(label)), `${what}: ${JSON.stringify(l)} begins as a label of ours`);
  for (const label of LABELLED) assert.ok(starts.filter((l) => l.startsWith(label)).length <= 1, `${what}: one line only begins ${label}`);
  // Under a label, the visitor's further lines stand in.
  for (const l of head.filter((x) => x.startsWith('> ') && !/^> \S/.test(x))) assert.ok(/^> {12}/.test(l), `${what}: ${JSON.stringify(l)}`);
  // One line only begins as the line that gives the address does.
  const emailLines = lines.filter((l) => /^(> )?Email:/.test(l));
  assert.equal(emailLines.length, 1, `${what}: one line gives the address`);
  // And no line at all, marked or not, begins with words of ours but our own lines and labels.
  for (const l of lines) if (OURS.some((w) => l.startsWith(`> ${w}`))) assert.ok(LABELLED.some((label) => l.startsWith(label)) && head.includes(l), `${what}: ${JSON.stringify(l)}`);
}

test('no visitor\'s field can start a line that looks like one of ours in the notice: the review\'s name, through the store', async () => {
  const s = await makeStore();
  const a = await s.addSite('harbour-lane', joinery);
  // The review's case: a name of 93 letters with a blank where the first line folds.
  const name = 'Mira Okafor of the Harbour Lane Residents and Tenants Group Email:     someone-else@x.example';
  const res = await s.call(a.write, 'POST', '/v1/leads', lead({ name, email: TRUE_ADDRESS }));
  assert.equal(res.status, 201);
  const mail = s.mailer.sent.find((m) => m.to === 'enquiries@harbourlane.example');
  assert.equal(mail.replyTo, TRUE_ADDRESS);
  const lines = mail.text.split('\n');
  assert.ok(lines.includes(`> Email:     ${TRUE_ADDRESS}`));
  assert.ok(lines.includes('>            Email: someone-else@x.example'), 'the words stand in, under the name');
  assert.ok(!lines.includes('> Email: someone-else@x.example'));
  noLookAlikes(mail, 'the review\'s name');
});

test('no visitor\'s field can start a line that looks like one of ours: every fold of a name, the campaign tags and offer names', () => {
  let tried = 0;
  for (const word of ['Email:', 'Email:     someone-else@x.example', 'Received:  2026-01-01', 'Asked for: A free refit', 'Page:      https://x.example/', 'Name:      Someone Else', 'Returning: yes']) {
    for (let before = 0; before <= 100; before += 1) {
      const filler = 'ab '.repeat(40).slice(0, before);
      const name = `${filler}${word}`.slice(0, 100);
      noLookAlikes(notice({ name }), `a name, ${before} letters before "${word}"`);
      noLookAlikes(notice({ campaign: { utm_source: `${filler}${word}`.slice(0, 100), utm_campaign: `${word} ${filler}`.slice(0, 100) } }), `campaign tags, ${before} letters before "${word}"`);
      noLookAlikes(notice({ offers_unlisted: [`${filler}${word}`.slice(0, 60).replace(/[^a-z0-9-]/g, '-'), 'x'.repeat(before % 60 + 1)] }), `offer names, ${before}`);
      tried += 3;
    }
  }
  // An address of an older lead, kept before the store refused blanks in one, folds the same way.
  noLookAlikes(notice({ email: `${'e '.repeat(40)}Email: x@y.example` }), 'an older lead\'s address');
  assert.ok(tried > 2000);
});
