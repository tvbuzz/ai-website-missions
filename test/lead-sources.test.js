// What brought a lead goes with it only as the visitor's choice allows. The form function
// (lead-handler.js) works out one word for each lead, source_basis, and with any word but
// "recorded" the lead reaches the store with no campaign tag, no landing page and no referring
// site, whatever the page or a hand-made post sent. The page and the offer of the form go with
// every lead. Every person and address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleLead, validateLead } from '../core/index.js';
import { TRAP_FIELD } from '../core/foundation/forms/names.js';
import { CHOICE_FIELD, UNASKED } from '../core/foundation/forms/choice.js';
import { root } from './helpers.js';

const ORIGIN = 'https://site.example';
const base = { name: 'Ada Reader', email: 'ada@example.org', message: 'Hello', page: '/contact/', offers: ['audit-checklist'], [TRAP_FIELD]: '', elapsed_ms: 4000 };
const VISIT = { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'spring', landing: '/spring-offer/', from: 'www.linkedin.com' };
const plainEnv = { LEAD_STORE_URL: 'https://store.example/leads', LEAD_STORE_TOKEN: 'test-token-not-a-secret' };
const json = (body, headers = {}) => new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const form = (body, headers = {}) => new Request(`${ORIGIN}/api/lead`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });

// The lead as the store would get it.
async function sent(request, env) {
  const calls = [];
  const fetch = async (url, init) => { calls.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); };
  const res = await handleLead(request, { ...plainEnv, ...env }, { fetch });
  assert.ok([200, 303].includes(res.status), `answered ${res.status}`);
  assert.equal(calls.length, 1, 'the enquiry itself is always kept');
  return calls[0];
}
const NOTHING = { campaign: {}, landing: '', referrer: '' };
const sourceOf = (lead) => ({ campaign: lead.campaign, landing: lead.landing, referrer: lead.referrer });
const ALL = { campaign: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'spring' }, landing: '/spring-offer/', referrer: 'www.linkedin.com' };

test('on a site that waits for a yes, nothing of what brought the visitor is kept before the yes, whatever the post carries', async () => {
  const site = { CAMPAIGN_TAGS: 'after_yes' };
  // A post that names no choice, the page's own word that it kept nothing, an empty choice, a
  // made-up word, the word of a site that does not wait: each is "before a yes" here.
  for (const body of [{ ...base, campaign: VISIT }, { ...base, campaign: VISIT, source: 'withheld' }, { ...base, [CHOICE_FIELD]: '', campaign: VISIT }, { ...base, [CHOICE_FIELD]: 'maybe', campaign: VISIT }, { ...base, [CHOICE_FIELD]: 'yes', source: 'withheld', campaign: VISIT }, { ...base, [CHOICE_FIELD]: UNASKED, source: 'recorded', campaign: VISIT }]) {
    const lead = await sent(json(body), site);
    assert.equal(lead.source_basis, 'withheld', JSON.stringify(body));
    assert.deepEqual(sourceOf(lead), NOTHING, JSON.stringify(body));
    // The enquiry itself is whole: its page and its offer.
    assert.equal(lead.page, '/contact/');
    assert.deepEqual(lead.offers, ['audit-checklist']);
  }
  // A plain post from such a site, with the tags among its fields: none kept.
  const plain = await sent(form({ name: 'Ada Reader', email: 'ada@example.org', page: '/contact/', utm_source: 'flat', [TRAP_FIELD]: '', elapsed_ms: '4000' }, { referer: `${ORIGIN}/contact/?utm_source=address` }), { ...site, CAMPAIGN_FROM_ADDRESS: 'on' });
  assert.deepEqual([plain.source_basis, plain.campaign], ['withheld', {}]);
  // After the yes, all three go with the lead.
  const yes = await sent(json({ ...base, [CHOICE_FIELD]: 'yes', source: 'recorded', campaign: VISIT }), site);
  assert.equal(yes.source_basis, 'recorded');
  assert.deepEqual(sourceOf(yes), ALL);
  // A form of a site whose forms carry no field for the visitor's choice (one with a gate that
  // does not greet returning visitors) has its page's script's word alone, which it says after a yes.
  const scriptSaid = await sent(json({ ...base, source: 'recorded', campaign: VISIT }), site);
  assert.deepEqual([scriptSaid.source_basis, sourceOf(scriptSaid)], ['recorded', ALL]);
  // A field for the choice, where the form carries one, is what counts: empty is before a yes.
  const fieldEmpty = await sent(json({ ...base, [CHOICE_FIELD]: '', source: 'recorded', campaign: VISIT }), site);
  assert.deepEqual([fieldEmpty.source_basis, sourceOf(fieldEmpty)], ['withheld', NOTHING]);
});

test('the browser\'s privacy signal outweighs an Accept: with Global Privacy Control nothing of the visit is kept, on every kind of site and post', async () => {
  for (const way of ['after_yes', 'unasked']) {
    for (const request of [
      json({ ...base, [CHOICE_FIELD]: 'yes', source: 'recorded', campaign: VISIT }, { 'sec-gpc': '1' }),
      json({ ...base, [CHOICE_FIELD]: UNASKED, source: 'recorded', campaign: VISIT }, { 'sec-gpc': '1' }),
      json({ ...base, source: 'recorded', campaign: VISIT }, { 'sec-gpc': '1' }),
      form({ ...base, offers: 'audit-checklist', [CHOICE_FIELD]: 'yes', source: 'recorded', utm_source: 'flat' }, { 'sec-gpc': '1', referer: `${ORIGIN}/contact/?utm_source=address` }),
    ]) {
      const lead = await sent(request, { CAMPAIGN_TAGS: way, CAMPAIGN_FROM_ADDRESS: 'on' });
      assert.equal(lead.source_basis, 'withheld', way);
      assert.deepEqual(sourceOf(lead), NOTHING, way);
    }
  }
  // "Sec-GPC: 0" is no signal; the same post then keeps what the yes allowed.
  const lead = await sent(json({ ...base, [CHOICE_FIELD]: 'yes', source: 'recorded', campaign: VISIT }, { 'sec-gpc': '0' }), { CAMPAIGN_TAGS: 'after_yes' });
  assert.deepEqual([lead.source_basis, sourceOf(lead)], ['recorded', ALL]);
});

test('a no keeps nothing; a site that keeps nothing keeps nothing; a site whose settings say no consent rule applies keeps it unasked', async () => {
  const no = await sent(json({ ...base, [CHOICE_FIELD]: 'no', source: 'recorded', campaign: VISIT }), { CAMPAIGN_TAGS: 'after_yes' });
  assert.deepEqual([no.source_basis, sourceOf(no)], ['withheld', NOTHING]);
  for (const way of ['none', ' NONE ']) {
    const off = await sent(json({ ...base, [CHOICE_FIELD]: 'yes', source: 'recorded', campaign: VISIT }), { CAMPAIGN_TAGS: way });
    assert.deepEqual([off.source_basis, sourceOf(off)], ['off', NOTHING]);
  }
  const unasked = await sent(json({ ...base, [CHOICE_FIELD]: UNASKED, campaign: VISIT }), { CAMPAIGN_TAGS: 'unasked' });
  assert.deepEqual([unasked.source_basis, sourceOf(unasked)], ['recorded', ALL]);
  // A post with no field for the choice, on such a site (a form of an older build, or one made by hand): kept unless its page said it kept nothing.
  const bare = await sent(json({ ...base, campaign: VISIT }), { CAMPAIGN_TAGS: 'unasked' });
  assert.deepEqual([bare.source_basis, sourceOf(bare)], ['recorded', ALL]);
  const pageSaidNothing = await sent(json({ ...base, source: 'withheld', campaign: VISIT }), { CAMPAIGN_TAGS: 'unasked' });
  assert.deepEqual([pageSaidNothing.source_basis, sourceOf(pageSaidNothing)], ['withheld', NOTHING]);
  // Unasked, with scripts off: the tags are read from the posting page's address where the site asks for that.
  const plain = await sent(form({ name: 'Ada Reader', email: 'ada@example.org', page: '/contact/', [CHOICE_FIELD]: UNASKED, [TRAP_FIELD]: '', elapsed_ms: '4000' }, { referer: `${ORIGIN}/contact/?utm_source=address` }), { CAMPAIGN_TAGS: 'unasked', CAMPAIGN_FROM_ADDRESS: 'on' });
  assert.deepEqual([plain.source_basis, plain.campaign], ['recorded', { utm_source: 'address' }]);
});

test('the landing page is a path of this site and the referring site a host alone, or nothing; the store holds the same rule for the host', () => {
  const take = (visit) => { const r = validateLead({ ...base, campaign: { ...VISIT, ...visit } }); return [r.lead.landing, r.lead.referrer]; };
  assert.deepEqual(take({}), ['/spring-offer/', 'www.linkedin.com']);
  assert.deepEqual(take({ from: 'WWW.LinkedIn.COM' }), ['/spring-offer/', 'www.linkedin.com']);
  for (const from of ['https://www.linkedin.com/feed/', 'linkedin.com/in/someone', 'linkedin.com:443', 'localhost', 'a b.example', `${'x'.repeat(250)}.example`, 'mail@linkedin.com']) assert.equal(take({ from })[1], '', from);
  for (const landing of ['//evil.example/', 'https://site.example/a/', '/a?b=c', 'spring-offer/', '/a.html']) assert.equal(take({ landing })[0], '', landing);
  // The two rules for a host, the form function's and the store's, are the same text.
  const of = (file) => /const REFERRER_HOST = (\/.*\/);/.exec(fs.readFileSync(path.join(root, file), 'utf8'))?.[1];
  const here = of('core/foundation/forms/lead-handler.js');
  assert.ok(here);
  assert.equal(here, /export const REFERRER_HOST = (\/.*\/);/.exec(fs.readFileSync(path.join(root, 'lead-store', 'src', 'validate.js'), 'utf8'))[1]);
});
