// What a buyer asks first, on every site: what it costs, how it starts and how long each step
// takes, and how to reach the business; and a contact address that Cloudflare's email
// obfuscation leaves readable to a reader that runs no script.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSite } from '../core/index.js';
import { validate } from '../core/foundation/load.js';
import { cloudflareHides, cloudflareRewrite, keepAddressesReadable, mailLink } from '../core/foundation/email-off.js';
import { spawnSync } from 'node:child_process';
import { sample, minimal, tmp, built, copyOf, read, generatorCopy } from './helpers.js';

const build = (siteDir, options = {}) => buildSite({ siteDir, outDir: tmp('buying'), quiet: true, ...options });
const graphOf = (page) => JSON.parse(page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'];
const block = (page) => page.match(/<section class="section section--buying[^"]*" data-section="buying">[\s\S]*?<\/section>/)?.[0];
// What a reader that runs no script reads of a page: no markup, no comments, entities as words.
const words = (page) => page.replace(/<head\b[\s\S]*?<\/head>/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&#160;|&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const briefOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));

test('buying: the home page, the contact page and llms.txt say what it costs, the first steps with their times, and how to reach the business, in the brief\'s words', async () => {
  const b = await built(sample);
  const { buying } = briefOf(sample);
  const llms = read(b, 'llms.txt');
  for (const file of ['index.html', 'contact/index.html']) {
    const page = read(b, file);
    const shown = words(block(page) || '');
    assert.ok(shown, `${file} has the buying block`);
    assert.match(shown, /What does it cost\? Pricing on request\. Our only income is the fee for the survey and the report/);
    assert.ok(shown.includes(buying.pricing.free_first), `${file} says what is free first`);
    for (const s of buying.first_steps) assert.ok(shown.includes(`${s.step}. Time: ${s.takes}.`), `${file} names the step "${s.step}" with its time`);
    assert.ok(shown.includes('hello@larkfield.example') && shown.includes('+44 113 496 0123'), `${file} gives the address and the number`);
    assert.ok(shown.includes(`Reply time: ${buying.contact.reply_time}.`), `${file} says how soon they reply`);
    // The same three answers are the page's FAQPage data, word for word.
    const faq = graphOf(page).find((n) => n['@type'] === 'FAQPage');
    const asked = Object.fromEntries(faq.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]));
    assert.match(asked['What does it cost?'], /^Pricing on request\. Our only income/);
    assert.match(asked['How do I start, and how long does each step take?'], /^1\. A free call about your building\. Time: twenty minutes\. 2\. /);
    assert.match(asked['How do I get in touch?'], /^Email: hello@larkfield\.example; phone: \+44 113 496 0123\. Reply time: within two working days\./);
  }
  // The home page's own questions are kept beside them.
  const home = graphOf(read(b, 'index.html')).find((n) => n['@type'] === 'FAQPage');
  assert.ok(home.mainEntity.some((q) => q.name === 'How long does an audit take?'), 'the home page\'s own questions stay in its FAQPage data');
  // llms.txt says the same, near its top, with the form's full address.
  const at = llms.indexOf('## Working with Larkfield Energy Audits');
  assert.ok(at > 0 && at < llms.indexOf('## Pages'), 'llms.txt has the section, before the list of pages');
  assert.match(llms, /- What does it cost\? Pricing on request\. Our only income is the fee/);
  assert.match(llms, /- How do I start, and how long does each step take\? 1\. A free call about your building\. Time: twenty minutes\. 2\. A day on site/);
  assert.match(llms, /- How do I get in touch\? Email: hello@larkfield\.example; phone: \+44 113 496 0123\. Reply time: within two working days\. Or use the contact form \(https:\/\/larkfield\.example\/contact\/\)\./);
});

test('buying: a brief that gives none of it says nothing made up, and the build names each gap', async () => {
  // The minimal fixture's brief has no buying facts, and its settings give an address and no number.
  const b = await built(minimal);
  const page = read(b, 'index.html');
  const shown = words(block(page));
  assert.match(shown, /What does it cost\? Pricing on request: this site publishes no prices\./);
  const label = briefOf(minimal).goals.primary_action.label;
  assert.match(shown, new RegExp(`How do I start, and how long does each step take\\? ${label} ?\\. How do I get in touch\\?`), 'the first action alone, with no time');
  assert.doesNotMatch(shown, /Time:|Reply time:/, 'no time is made up');
  assert.match(shown, /Email: books@tidewater\.example/);
  assert.doesNotMatch(shown, /Phone:/);
  const say = b.warnings.join('\n');
  assert.match(say, /the brief gives no pricing \(buying\.pricing\)/);
  assert.match(say, /the brief gives no first steps \(buying\.first_steps\)/);
  assert.match(read(b, 'llms.txt'), /- What does it cost\? Pricing on request: this site publishes no prices\./);
});

test('buying: with no address and no number anywhere, the site points to its contact form and says why', async () => {
  const dir = copyOf(sample, (edit) => {
    edit('site.json', (s) => { delete s.organization.email; delete s.organization.telephone; });
    // The sample's brief asks for its number on every page: without one, that rule goes too.
    edit('brief.json', (br) => { delete br.buying.contact; br.must_haves = br.must_haves.filter((m) => m.id !== 'm7'); });
  });
  const b = await build(dir);
  const shown = words(block(read(b, 'index.html')));
  assert.match(shown, /How do I get in touch\? Use the contact form ?\./);
  assert.doesNotMatch(read(b, 'index.html'), /mailto:/);
  assert.match(b.warnings.join('\n'), /neither the brief \(buying\.contact\) nor the settings .* give an email address or a telephone number, so the site points to its contact form alone/);
});

test('buying: the brief\'s address and number stand in where the settings give none, in the schema data too; a step without a time gets none and a warning', async () => {
  const dir = copyOf(sample, (edit) => {
    edit('site.json', (s) => { delete s.organization.email; delete s.organization.telephone; });
    edit('brief.json', (br) => { br.buying.contact = { email: 'desk@larkfield.example', phone: '+44 (0)113 496 0123' }; delete br.buying.first_steps[1].takes; });
  });
  const b = await build(dir);
  const home = read(b, 'index.html');
  const org = graphOf(home).find((n) => n['@type'] === 'Organization');
  assert.equal(org.email, 'desk@larkfield.example');
  assert.equal(org.telephone, '+44 (0)113 496 0123');
  assert.equal(org.contactPoint.email, 'desk@larkfield.example');
  assert.match(words(block(home)), /A day on site, and a year of your meter data\. The written report/);
  assert.match(b.warnings.join('\n'), /the brief's first steps give no time for step 2/);
});

test('buying: the format takes the new facts, and a published price needs its line', () => {
  const brief = briefOf(sample);
  assert.deepEqual(validate('brief.schema.json', brief, 'brief.json'), []);
  const noLine = structuredClone(brief);
  noLine.buying.pricing = { published: true };
  assert.match(validate('brief.schema.json', noLine, 'brief.json').join('\n'), /line/);
  const badMail = structuredClone(brief);
  badMail.buying.contact.email = 'not an address';
  assert.match(validate('brief.schema.json', badMail, 'brief.json').join('\n'), /email/);
  // A brief from before, with none of it, is still a brief.
  const before = structuredClone(brief);
  delete before.buying;
  assert.deepEqual(validate('brief.schema.json', before, 'brief.json'), []);
});

test('the contact address: Cloudflare\'s email obfuscation would hide an address the build did not wrap, and leaves every built page\'s readable', async () => {
  // What the rewrite does, as Cloudflare documents it: a bare address and a mail link go missing for a reader that runs no script.
  const bare = '<html><head><title>x</title></head><body><p>Write to a@b.example or <a href="mailto:c@d.example">c@d.example</a>.</p><script type="application/ld+json">{"email":"e@f.example"}</script></body></html>';
  assert.deepEqual(cloudflareHides(bare).map((h) => h.address), ['a@b.example', 'c@d.example', 'c@d.example']);
  const served = cloudflareRewrite(bare);
  assert.ok(!words(served).includes('a@b.example') && !words(served).includes('c@d.example'), 'a reader without script sees no address');
  assert.match(served, /\[email&#160;protected\]/);
  assert.match(served, /href="\/cdn-cgi\/l\/email-protection#/);
  assert.match(served, /"email":"e@f\.example"/, 'schema data in a script is left as it is');
  // Wrapped, the same page comes through the rewrite unchanged.
  const kept = keepAddressesReadable(bare);
  assert.deepEqual(cloudflareHides(kept), []);
  assert.equal(cloudflareRewrite(kept), kept);
  assert.equal(keepAddressesReadable(kept), kept, 'wrapping twice changes nothing');
  assert.equal(String(mailLink('g@h.example')), '<!--email_off--><a href="mailto:g@h.example">g@h.example</a><!--/email_off-->');

  // Every page of a build: nothing to hide, so what is served is what was built, and the address is in the words.
  for (const siteDir of [sample, minimal]) {
    const b = await built(siteDir);
    for (const p of b.manifest.pages) {
      const page = read(b, p.file);
      assert.deepEqual(cloudflareHides(page), [], `${p.file}: an address Cloudflare would hide`);
      assert.equal(cloudflareRewrite(page), page, `${p.file} is served as built`);
    }
    const home = read(b, 'index.html');
    assert.ok(words(cloudflareRewrite(home)).includes(b.site.email), 'the footer\'s address is readable as served');
  }
});

test('the contact address: one typed into a page\'s words is wrapped too, and the build stops on a page that would still hide one', async () => {
  const dir = copyOf(sample, (edit) => edit('content/pages/about.md', (t) => t.replace(/\n---\n/, '\n---\n\nWrite to the office at office@larkfield.example, or <a href="mailto:office@larkfield.example">by mail</a>.\n')));
  const b = await build(dir);
  const about = read(b, 'about/index.html');
  assert.ok(about.includes('<!--email_off-->office@larkfield.example<!--/email_off-->'), 'the typed address is wrapped');
  assert.deepEqual(cloudflareHides(about), []);
  assert.ok(words(cloudflareRewrite(about)).includes('office@larkfield.example'));

  // A core that leaves the pass out: the footer's address is still wrapped by its block, the typed one is not, and the build stops on it.
  const broken = generatorCopy((edit) => edit('core/build.js', (text) => text.replace('page.html = keepAddressesReadable(shell({', 'page.html = String(shell({')));
  const run = spawnSync(process.execPath, [path.join(broken, 'bin', 'build.js'), dir, '--out', tmp('hidden')], { encoding: 'utf8' });
  assert.notEqual(run.status, 0, 'the build stops');
  assert.match(run.stderr + run.stdout, /\/about\/: shows office@larkfield\.example where Cloudflare's email obfuscation would hide it from a reader that runs no script/);
});
