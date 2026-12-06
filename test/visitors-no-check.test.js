// The check command holds every built site to a visitor's no (visitors-no.test.js has the
// rules, tried one by one). Here: it passes sites of each kind, and names each rule when the
// code that keeps it is broken, in a copy of the generator. Every name and address is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { browserTests, copyOf, generatorCopy, minimal, root, sample, tmp } from './helpers.js';

const browser = browserTests();
const check = (generator, site) => spawnSync(process.execPath, [path.join(generator, 'bin', 'check.js'), site, '--out', tmp('check-no')], { encoding: 'utf8', timeout: 240000 });
// One replacement in a file of the copied generator, which must be there exactly once.
const swap = (text, find, put) => { assert.equal(text.split(find).length, 2, `the line to break is there once: ${find}`); return text.replace(find, () => put); };
const breaking = (file, find, put) => generatorCopy((edit) => edit(file, (text) => swap(text, find, put)));
const settings = ({ cookie = true, unasked = false } = {}) => (edit) => edit('site.json', (site) => {
  if (cookie) site.forms.visitor_cookie = true;
  if (unasked) site.serves = { only_places_without_consent_rule: true };
});
// The sample has a consent panel, the small fixture has none.
const panel = () => copyOf(sample, settings());
const unasked = () => copyOf(sample, settings({ unasked: true }));
const unaskedNoPanel = () => copyOf(minimal, settings({ unasked: true }));

const row = (name) => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+\\| (pass|MISS)\\s+\\| ([^|]*)\\|`);
const ROWS = {
  afterNo: row('Campaign tags: after a no, what was kept is taken away and a form carries none'),
  signal: row('Campaign tags: for a browser that sends Global Privacy Control none is kept or sent, with scripts off too'),
  waits: row('Returning visitor: before a visitor accepts in the consent gate, a form sets no cookie, nobody is greeted, and the function is not asked about them'),
  greeted: row('Returning visitor: after a form was kept, the form greets this browser on its return, with "Not you?"'),
  cut: row('Returning visitor: after "Not you?" the next form from that tab carries none of the earlier visitor\'s campaign tags'),
  noCookie: row('Returning visitor: after a no (a decline in the consent gate, or Global Privacy Control) the cookie goes at the click, before any form, and a form sets none'),
};
const verdicts = (out) => Object.fromEntries(Object.entries(ROWS).map(([key, re]) => [key, re.exec(out)?.[1] || 'absent']));
const said = (out, key) => ROWS[key].exec(out)?.[2].trim() || '';

test('the check command exits 0 on a site with a consent panel, on one set as serving no place with a consent rule, and on one with no panel, each asking for the cookie, and holds each to a visitor\'s no', { skip: browser.skip }, () => {
  browser.need();
  const waiting = check(root, panel());
  assert.equal(waiting.status, 0, waiting.stdout.slice(-800) + waiting.stderr.slice(-600));
  assert.deepEqual(verdicts(waiting.stdout), { afterNo: 'pass', signal: 'pass', waits: 'pass', greeted: 'pass', cut: 'pass', noCookie: 'pass' });
  assert.equal(said(waiting.stdout, 'waits'), 'asked of the function over two visits and a form: POST; cookie not set; greeted on the return: no');
  assert.equal(said(waiting.stdout, 'cut'), 'the earlier visitor\'s form carried {"utm_source":"check","utm_campaign":"earlier"}; the next form from the tab {}');
  assert.equal(said(waiting.stdout, 'noCookie'), 'declined in the gate: cookie gone at the click, none after the next form, which carries no visitor number; with Global Privacy Control: cookie not set');

  // Such a site does not wait for a yes, so the row on waiting is not its matter.
  const open = check(root, unasked());
  assert.equal(open.status, 0, open.stdout.slice(-800) + open.stderr.slice(-600));
  assert.deepEqual(verdicts(open.stdout), { afterNo: 'pass', signal: 'pass', waits: 'absent', greeted: 'pass', cut: 'pass', noCookie: 'pass' });
  assert.equal(said(open.stdout, 'afterNo'), 'tags {}; kept before the no ["lead-campaign"], after it {}');

  // With no panel there is nobody to decline to: only the browser's signal is a no.
  const bare = check(root, unaskedNoPanel());
  assert.equal(bare.status, 0, bare.stdout.slice(-800) + bare.stderr.slice(-600));
  assert.deepEqual(verdicts(bare.stdout), { afterNo: 'absent', signal: 'pass', waits: 'absent', greeted: 'pass', cut: 'pass', noCookie: 'pass' });
  assert.equal(said(bare.stdout, 'noCookie'), 'no gate to decline in; with Global Privacy Control: cookie not set');
});

test('the check command names a site set as serving no place with a consent rule whose pages keep the tags of a visitor who declined', { skip: browser.skip }, () => {
  browser.need();
  // The small script still keeps nothing new after a no, and no longer takes away what it kept.
  const broken = breaking('core/foundation/forms/campaign.js', "      if (choice === 'no') { sessionStorage.removeItem('${KEY}'); return; }\n", "      if (choice === 'no') return;\n");
  const run = check(broken, unasked());
  assert.equal(verdicts(run.stdout).afterNo, 'MISS', run.stdout.slice(-900));
  assert.match(said(run.stdout, 'afterNo'), /kept before the no \["lead-campaign"\], after it \{"lead-campaign":/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});

test('the check command names pages that keep campaign tags in a browser that sends Global Privacy Control, and a function that reads them from an address all the same', { skip: browser.skip }, () => {
  browser.need();
  // The pages no longer ask for the browser's signal.
  const deaf = breaking('core/foundation/forms/choice.js', "  if (navigator.globalPrivacyControl === true) return 'no';\n", '');
  const pages = check(deaf, unaskedNoPanel());
  assert.equal(verdicts(pages.stdout).signal, 'MISS', pages.stdout.slice(-900));
  assert.match(said(pages.stdout, 'signal'), /kept in the browser \{"lead-campaign":/);
  assert.equal(pages.status, 1, pages.stdout.slice(-600) + pages.stderr.slice(-600));
  // The function no longer goes by the browser's header.
  const blind = breaking('core/foundation/forms/lead-handler.js', "  const saidNo = optedOut || told === 'no';\n", "  const saidNo = told === 'no';\n");
  const fn = check(blind, unaskedNoPanel());
  assert.equal(verdicts(fn.stdout).signal, 'MISS', fn.stdout.slice(-900));
  assert.match(said(fn.stdout, 'signal'), /kept in the browser \{\}; with scripts off: tags \{"utm_source":"check","utm_campaign":"plain"\}/);
  assert.equal(fn.status, 1, fn.stdout.slice(-600) + fn.stderr.slice(-600));
});

test('the check command names a function that sets the cookie before a visitor accepted, and one that leaves it with a visitor who declined', { skip: browser.skip }, () => {
  browser.need();
  // The function sets the cookie unless there is a no, whatever the form says of a yes.
  const eager = breaking('core/foundation/forms/lead-handler.js', "  const remember = cookies && !saidNo && (told === 'yes' || told === UNASKED);\n", '  const remember = cookies && !saidNo;\n');
  const early = check(eager, panel());
  assert.equal(verdicts(early.stdout).waits, 'MISS', early.stdout.slice(-900));
  assert.match(said(early.stdout, 'waits'), /cookie set; greeted on the return: no/);
  assert.equal(early.status, 1, early.stdout.slice(-600) + early.stderr.slice(-600));
  // The page no longer asks the function to forget the browser at the click on Decline. The
  // next form still takes the cookie away (the function's own part, tried in lead.test.js).
  const keeping = breaking('core/foundation/forms/returning.js', "    if (choice !== 'no' || !(turned || ((forgetting === null) && wasKnown()))) return;\n", '    return;\n');
  const late = check(keeping, panel());
  assert.deepEqual([verdicts(late.stdout).waits, verdicts(late.stdout).noCookie], ['pass', 'MISS'], late.stdout.slice(-900));
  assert.match(said(late.stdout, 'noCookie'), /declined in the gate: cookie still held at the click, none after the next form, which carries no visitor number/);
  assert.equal(late.status, 1, late.stdout.slice(-600) + late.stderr.slice(-600));
});

test('the check command names a "Not you?" that leaves the earlier visitor\'s campaign tags with the tab', { skip: browser.skip }, () => {
  browser.need();
  // Every script of the site cuts a tab by the one function in campaign.js (tabOf): here it cuts nothing.
  const broken = breaking('core/foundation/forms/campaign.js', '    try { sessionStorage.removeItem(K.tags); } catch {}\n    write(', '    return;\n    write(');
  const run = check(broken, unaskedNoPanel());
  assert.equal(verdicts(run.stdout).cut, 'MISS', run.stdout.slice(-900));
  assert.match(said(run.stdout, 'cut'), /the next form from the tab \{"utm_source":"check","utm_campaign":"earlier"\}/);
  assert.equal(run.status, 1, run.stdout.slice(-600) + run.stderr.slice(-600));
});
