// Where the lines of work that were built apart meet. Each line's own tests passed without
// the others; these try the places where one line's change has to hold in another's part.
// All of it runs in Node, with no browser and no hosting runtime. Every person, company and
// address here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSite, handOver, pageForDisk, BuildError } from '../core/index.js';
import { TRAP_FIELD } from '../core/foundation/forms/names.js';
import { leadLetters } from '../lead-store/src/site-leads.js';
import { makeStore } from '../lead-store/test/helpers.js';
import { root, sample, tmp, built, copyOf } from './helpers.js';

const filesOf = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(dir, f)).isFile());
// A copy of the sample whose settings say that it serves only places with no consent rule.
const unasked = () => copyOf(sample, (edit) => edit('site.json', (site) => { site.serves = { only_places_without_consent_rule: true }; }));

// The design range's folder to hand over, and the forms line's script for campaign tags.
test('a folder handed over as files holds no script for campaign tags, whatever the site\'s settings say of them', async () => {
  // The sample has a consent gate, so as it comes its pages with no form load campaign.js.
  const asItComes = await built(sample, { direction: 'd1', draft: true });
  assert.equal(asItComes.manifest.campaign_tags, 'after_yes');
  assert.match(fs.readFileSync(path.join(asItComes.pub, 'about/index.html'), 'utf8'), /<script src="\/assets\/campaign\.[0-9a-f]+\.js" defer><\/script>/, 'the build itself loads the script on a page with no form');
  for (const [name, site, way] of [['as it comes', sample, 'after_yes'], ['unasked', unasked(), 'unasked']]) {
    const out = path.join(tmp('handed'), 'folder');
    const handed = await handOver({ siteDir: site, outDir: out, directions: ['d1'] });
    const dir = path.join(out, handed.directions[0].id);
    const all = filesOf(dir);
    const pages = all.filter((f) => f.endsWith('.html'));
    assert.ok(pages.length > 20, `${name}: the pages were read`);
    assert.deepEqual(all.filter((f) => /(?:^|\/)(?:campaign|forms|consent)\.[0-9a-f]+\.js$/.test(f)), [], `${name}: no such script is in the folder`);
    for (const file of pages) {
      const page = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.doesNotMatch(page, /<script\b[^>]*\bsrc=/, `${name}: ${file} loads a script`);
      assert.doesNotMatch(page, /campaign\.[0-9a-f]+\.js/, `${name}: ${file} names the script`);
    }
    // The build that the folder is made from did take that way: the folder leaves it out.
    assert.equal((await built(site, { direction: 'd1', draft: true })).manifest.campaign_tags, way, name);
  }
  // One page, by itself: the tag is taken out whole, and nothing else of the page is.
  const page = '<script src="/assets/consent.0a1b2c3d.js" defer></script>\n<script src="/assets/campaign.0a1b2c3d.js" defer></script>\n<p>x</p>';
  assert.equal(pageForDisk(page, 'about/index.html', () => true, 'https://site.example'), '<p>x</p>');
});

// The generator line's rule for a look setting, and the design range's reading of the same
// settings for a direction's structure.
test('a look setting named like a built-in of the language stops the build in plain words, also where the structure reads it', async () => {
  for (const key of ['/taste/layout/hero', '/taste/layout/grid', '/taste/layout/nav', '/taste/density']) {
    for (const name of ['constructor', '__proto__', 'toString']) {
      const dir = copyOf(sample, (edit) => edit('brief.json', (b) => { b.directions[0].settings[key] = name; }));
      await assert.rejects(buildSite({ siteDir: dir, outDir: tmp('x'), quiet: true, direction: 'd1' }), (e) => {
        assert.ok(e instanceof BuildError, `${key}=${name}: ${e.stack}`);
        assert.ok(e.message.includes(`${key} has the value "${name}", which the token table does not know`), e.message);
        return true;
      });
    }
  }
});

// The form function as a build writes it (the forms line's settings for campaign tags, the
// lead-store line's rule for an address), handing on to the lead store as it is now (each
// notice's row with the size of its lead's text). In Cloudflare's local runtime this is
// test/lead-capture.test.js; here the built script and the store run in Node, joined by a
// stand-in for the service binding, with the store on its stand-in database.
async function siteWithStore(siteDir, id) {
  const b = await built(siteDir);
  const script = await import(pathToFileURL(path.join(b.out, 'worker', 'lead-handler.js')).href);
  assert.equal(fs.readFileSync(path.join(b.out, 'worker', 'lead-handler.js'), 'utf8'), fs.readFileSync(path.join(root, 'core', 'foundation', 'forms', 'lead-handler.js'), 'utf8'), 'the built script is the core\'s file');
  // The plain settings that the build wrote down for its site's script, as a host would be given them.
  const vars = JSON.parse(fs.readFileSync(path.join(b.out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars;
  const s = await makeStore();
  const made = await s.addSite(id, { name: b.site.name, origin: b.site.origin, notify_to: ['office@larkfield.example'] });
  const reached = [];
  const env = {
    ...vars,
    LEAD_STORE_TOKEN: made.write,
    LEAD_STORE: { fetch: (url, init) => { reached.push(JSON.parse(init.body)); return s.store.fetch(new Request(url, init), s.env); } },
  };
  const origin = b.site.origin;
  const post = (body, headers = {}, type = 'application/x-www-form-urlencoded') => script.default.fetch(new Request(`${origin}${vars.LEAD_PATH}`, {
    method: 'POST', redirect: 'manual',
    headers: { origin, 'content-type': type, ...headers },
    body: type === 'application/json' ? JSON.stringify(body) : new URLSearchParams(body).toString(),
  }), env, { waitUntil() {} });
  return { b, s, made, vars, reached, origin, post };
}
const enquiry = { name: 'Mira Okafor', email: 'mira.okafor@visitor.example', message: 'Could you look at our office building in March?', page: '/contact/', thanks: '/thanks/', [TRAP_FIELD]: '' };
const tagged = (origin) => ({ referer: `${origin}/contact/?utm_source=newsletter&utm_campaign=spring` });

test('the built form function and the lead store: a site as it comes hands on no campaign tag, the notice\'s row holds the size of the lead\'s text, and the timed run sends it by that size', async () => {
  const { b, s, made, vars, reached, origin, post } = await siteWithStore(sample, 'larkfield');
  assert.equal(b.manifest.campaign_tags, 'after_yes');
  assert.ok(!('CAMPAIGN_FROM_ADDRESS' in vars), 'the build does not ask its script to read tags from an address');
  // The mail provider is down for the first two tries, so neither notice below is sent with
  // its lead: each waits in its row for the timed run, which reads the rows by their size.
  s.mailer.failNext(2);
  // With scripts off, from a page whose address still carries the tags the visitor came with.
  const res = await post(enquiry, tagged(origin));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/thanks/');
  assert.equal(reached.length, 1);
  assert.deepEqual(reached[0].campaign, {}, 'the script read no tag from the address of the page');
  const leads = s.db.peek('SELECT id, email, page, campaign, length(message) + length(name) + length(email) + length(page) + length(campaign) + length(offers) + length(offers_unlisted) + length(landing) + length(referrer) AS size FROM leads');
  assert.equal(leads.length, 1);
  assert.equal(leads[0].email, enquiry.email);
  assert.deepEqual(JSON.parse(leads[0].campaign), {});
  // The row of the notice that has to go out holds the size, counted by the store's own rule.
  assert.match(leadLetters('l'), /^length\(l\.message\) \+ length\(l\.name\) \+ length\(l\.email\) \+ length\(l\.page\) \+ length\(l\.campaign\) \+ length\(l\.offers\) \+ length\(l\.offers_unlisted\) \+ length\(l\.landing\) \+ length\(l\.referrer\)$/, 'the size is counted here as the store counts it');
  const rows = s.db.peek('SELECT kind, target, status, letters, long FROM deliveries');
  assert.deepEqual(rows, [{ kind: 'notice', target: 'office@larkfield.example', status: 'waiting', letters: leads[0].size, long: 0 }]);
  // The same count, added up here by hand from what was sent: the message, the name, the
  // address and the page, and two each for the empty lists of tags, offers and other keys.
  assert.equal(rows[0].letters, enquiry.message.length + enquiry.name.length + enquiry.email.length + '/contact/'.length + 6);
  assert.equal(rows[0].letters, 100);
  assert.equal(s.mailer.sent.length, 0, 'nothing went out with the lead');
  // A second enquiry, with a message long enough for the table to mark its notice as long.
  const long = { ...enquiry, email: 'tomas.reyes@visitor.example', name: 'Tomas Reyes', message: `${'We have nine units on one meter and would like each looked at. '.repeat(11)}Thank you.` };
  assert.ok(long.message.length > 600);
  assert.equal((await post(long, tagged(origin))).status, 303);
  const two = s.db.peek('SELECT d.letters, d.long, d.status, l.email FROM deliveries d JOIN leads l ON l.id = d.lead_id ORDER BY d.letters');
  assert.deepEqual(two.map((r) => [r.email, r.long, r.status]), [[enquiry.email, 0, 'waiting'], [long.email, 1, 'waiting']]);
  assert.equal(s.mailer.sent.length, 0, 'nor with the second lead');
  assert.equal(two[1].letters, long.message.length + long.name.length + long.email.length + '/contact/'.length + 6);
  // The timed run takes what waits, the short notice and the long one, and neither names a campaign.
  s.forward(120);
  await s.tick();
  const first = s.mailer.sent.filter((m) => /office building in March/.test(m.text));
  assert.equal(first.length, 1, 'the short notice went out once, with the timed run');
  assert.equal(first[0].to, 'office@larkfield.example');
  assert.equal(s.mailer.sent.filter((m) => /nine units on one meter/.test(m.text)).length, 1, 'and the long one');
  assert.equal(s.mailer.sent.length, 2);
  for (const m of s.mailer.sent) assert.doesNotMatch(m.text, /newsletter|spring|utm_/);
  assert.deepEqual(s.db.peek('SELECT status FROM deliveries').map((r) => r.status), ['sent', 'sent']);
  // The client reads both with the site's own token.
  const listed = await s.call(made.manage, 'GET', '/v1/leads');
  assert.equal(listed.status, 200);
  assert.equal(listed.data.leads.length, 2);
});

test('the built form function and the lead store: a site that keeps campaign tags unasked hands them on from the page\'s address, and the notice shows them', async () => {
  const { b, s, vars, reached, origin, post } = await siteWithStore(unasked(), 'larkfield');
  assert.equal(b.manifest.campaign_tags, 'unasked');
  assert.equal(vars.CAMPAIGN_FROM_ADDRESS, 'on');
  const res = await post(enquiry, tagged(origin));
  assert.equal(res.status, 303);
  assert.deepEqual(reached[0].campaign, { utm_source: 'newsletter', utm_campaign: 'spring' });
  const leads = s.db.peek('SELECT campaign, length(message) + length(name) + length(email) + length(page) + length(campaign) + length(offers) + length(offers_unlisted) + length(landing) + length(referrer) AS size FROM leads');
  assert.deepEqual(JSON.parse(leads[0].campaign), { utm_source: 'newsletter', utm_campaign: 'spring' });
  // The tags count towards the size of the notice, as they are kept: the 100 of the same
  // enquiry with no tag, less the two of an empty list, and the tags as the store writes them down.
  assert.equal(s.db.peek('SELECT letters FROM deliveries')[0].letters, leads[0].size);
  assert.equal(leads[0].size, 98 + leads[0].campaign.length);
  assert.ok(leads[0].campaign.length >= '{"utm_source":"newsletter","utm_campaign":"spring"}'.length);
  assert.equal(s.mailer.sent.length, 1, 'the notice went out with the lead');
  await s.tick();
  assert.equal(s.mailer.sent.length, 1, 'and the timed run sends no second one');
  assert.match(s.mailer.sent[0].text, /newsletter/);
  assert.match(s.mailer.sent[0].text, /spring/);
});

test('the built form function and the lead store refuse the same address: one with an unseen letter reaches no table by either way', async () => {
  const { s, made, reached, post } = await siteWithStore(sample, 'larkfield');
  const unseen = 'mira​okafor@visitor.example';
  const res = await post({ ...enquiry, email: unseen, elapsed_ms: 4000 }, { accept: 'application/json' }, 'application/json');
  assert.equal(res.status, 422);
  assert.deepEqual((await res.json()).fields, { email: 'That email address does not look right.' });
  assert.equal(reached.length, 0, 'the built script did not ask the store');
  // The same lead, sent straight to the store with the site's write token, as a leaked token would allow.
  const straight = await s.call(made.write, 'POST', '/v1/leads', { id: '6f0b2c0e-3f5d-4a51-9a53-0c1f1e2d3c4b', received_at: '2026-03-02T09:00:00.000Z', site: 'larkfield.example', name: enquiry.name, email: unseen, message: enquiry.message, offers: [], page: '/contact/', campaign: {} });
  assert.equal(straight.status, 422, straight.text);
  assert.deepEqual(Object.keys(straight.data.fields), ['email'], 'and for the address alone');
  for (const table of ['leads', 'deliveries', 'sends']) assert.equal(s.db.peek(`SELECT count(*) AS n FROM ${table}`)[0].n, 0, table);
  // And an ordinary address in another script passes both.
  const fine = await post({ ...enquiry, email: 'мира@visitor.example', elapsed_ms: 4000 }, { accept: 'application/json' }, 'application/json');
  assert.equal(fine.status, 200);
  assert.equal(s.db.peek('SELECT email FROM leads')[0].email, 'мира@visitor.example');
});

// The generator line lets a form have a path of the site's own choosing, and the check now
// serves it there. The go-live module reads the form's path from the build's record of it
// (build.json, "form"), and its script has to run first there; a script given no settings
// answers at its own default alone. The build says so, as it does for the cookie.
test('a form at a path of the site\'s own choosing: the build records the path for go-live, and the script given no settings does not answer it', async () => {
  const goLive = /The go-live module reads that path from this build and gives it to the form function/;
  const at = (action) => copyOf(sample, (edit) => edit('site.json', (site) => { site.forms.action = action; }));
  const own = await buildSite({ siteDir: at('/api/contact'), outDir: tmp('own'), quiet: true });
  const said = own.warnings.filter((w) => goLive.test(w));
  assert.equal(said.length, 1, own.warnings.join('\n'));
  assert.match(said[0], /this site's form is sent to \/api\/contact \(forms\.action\)/);
  const vars = JSON.parse(fs.readFileSync(path.join(own.out, 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars;
  assert.equal(vars.LEAD_PATH, '/api/contact');
  assert.equal(own.manifest.form.path, '/api/contact', 'the record that go-live reads names the same path');
  // The built script, as a host that was handed the build's settings runs it, and as go-live does.
  const script = await import(pathToFileURL(path.join(own.out, 'worker', 'lead-handler.js')).href);
  const origin = own.site.origin;
  const files = { fetch: () => new Response('the files answered', { status: 404 }) };
  const post = (env) => script.default.fetch(new Request(`${origin}/api/contact`, {
    method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...enquiry, [TRAP_FIELD]: 'filled by a bot' }).toString(),
  }), { ASSETS: files, ...env });
  const withSettings = await post(vars);
  assert.notEqual(await withSettings.text(), 'the files answered', 'with the build\'s settings the script takes the form');
  const without = await post({});
  assert.equal(await without.text(), 'the files answered', 'with none it hands the form to the files');
  // No such warning where the script's own default is the form's path, also written in full,
  // nor where the form goes to another host, which this script never serves.
  for (const action of ['/api/lead', `${origin}/api/lead`, 'https://forms.example.com/lead']) {
    const b = await buildSite({ siteDir: at(action), outDir: tmp('other'), quiet: true });
    assert.deepEqual(b.warnings.filter((w) => goLive.test(w)), [], action);
  }
  // A full address on the site's own host, with another path, is the same case.
  const full = await buildSite({ siteDir: at(`${origin}/api/enquiry`), outDir: tmp('full'), quiet: true });
  assert.equal(full.warnings.filter((w) => goLive.test(w) && w.includes('/api/enquiry')).length, 1);
});
