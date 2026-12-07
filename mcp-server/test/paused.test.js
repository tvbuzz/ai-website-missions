// A pause on a site's changes (src/holds.js), as the journey's conductor sets it when sign-up
// says a client whose payments finally failed may no longer edit: every tool that would change
// the site, build it or put it live refuses with the reason, in plain words, and changes
// nothing; the reading tools answer as before; the live site stays as it is; and the other
// tenant is not touched. Once the pause is lifted, the same change goes through.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { world, tool, localGet } from './helpers.js';
import { SCHEMA } from '../src/db.js';

const REASON = 'Changes to this site are paused: its payments stopped on 1 March 2027. The site stays up as it is until 31 March 2027. Once the payment is settled, changes work again.';

// Every tool that is not a read, with arguments it would take.
const CHANGES = [
  ['edit_page', { path: '/', headline: 'A new headline' }],
  ['save_post', { title: 'A post written while paused', description: 'A post that a paused site does not take, whatever it says in its fifty letters.', body: 'Words.', topics: ['energy'] }],
  ['swap_image', { from_library: 'img/site-survey.jpg', description: 'A survey of a site.' }],
  ['update_settings', { contact: { telephone: '01632 960 000' } }],
  ['preview', {}],
  ['publish', { version: 1 }],
  ['release_articles', { ids: ['9001'] }],
  ['set_article_feed', { feed_url: 'https://experts.example/p/priya-raman/articles.xml' }],
  ['undo', { to_version: 1, make_live: true }],
];
const READS = [['get_site', {}], ['get_page', { path: '/' }], ['list_images', {}], ['find_text', { text: 'energy' }], ['get_history', {}]];

test('while a site\'s changes are paused, every tool that would change it refuses with the reason, the reads answer, and the live site and the other tenant are untouched', { timeout: 10 * 60 * 1000 }, async (t) => {
  const w = await world();
  t.after(() => w.close());
  const north = w.stores.north;
  const liveBefore = north.live().version;
  const liveAddress = await w.server.publisher.liveUrl('north');
  const livePage = async () => (await localGet(liveAddress)).text;
  const pageBefore = await livePage();

  assert.equal(await w.server.holds.set('north', REASON), true, 'a new pause');
  assert.equal(await w.server.holds.set('north', REASON), false, 'set again, it is the same pause');
  const since = (await w.server.holds.of('north')).since;

  for (const [name, args] of CHANGES) {
    const r = await tool(w.server, w.north, name, args);
    assert.equal(r.isError, true, `${name} refuses: ${r.said}`);
    assert.ok(r.said.startsWith('Nothing was changed: Changes to this site are paused'), `${name} says why: ${r.said}`);
    assert.match(r.said, /Reading the site .* still works, and the live site stays as it is\./);
  }
  assert.equal(north.head(), 1, 'no version was made');
  assert.equal(north.live().version, liveBefore, 'nothing went live');
  assert.equal(await livePage(), pageBefore, 'the live site is what it was');

  for (const [name, args] of READS) {
    const r = await tool(w.server, w.north, name, args);
    assert.equal(r.isError, false, `${name} still answers: ${r.said.slice(0, 300)}`);
  }
  const site = await tool(w.server, w.north, 'get_site');
  assert.deepEqual(site.data.changes_paused, { since, why: REASON, still_works: 'Reading the site; the live site stays as it is.' }, 'get_site says so first thing, for the assistant to tell the client');

  // The other tenant changes as before.
  const south = await tool(w.server, w.south, 'edit_page', { path: '/', headline: 'South changes as before' });
  assert.equal(south.isError, false, south.said);
  assert.equal((await tool(w.server, w.south, 'get_site')).data.changes_paused, undefined);

  // The pause lifted: the same change goes through.
  assert.equal(await w.server.holds.clear('north'), true);
  assert.equal(await w.server.holds.clear('north'), false, 'nothing left to lift');
  const after = await tool(w.server, w.north, 'edit_page', { path: '/', headline: 'A new headline' });
  assert.equal(after.isError, false, after.said);
  assert.equal(north.head(), 2);
  assert.equal((await tool(w.server, w.north, 'get_site')).data.changes_paused, undefined);
});

test('a pause needs its reason, names a site as site control does, and keeps its first moment when its reason is said anew', async (t) => {
  const w = await world({ live: false });
  t.after(() => w.close());
  await assert.rejects(w.server.holds.set('north', '   '), /needs its reason/);
  await assert.rejects(w.server.holds.set('North Site', REASON), /lower-case/);
  assert.equal(await w.server.holds.of('North Site'), null);
  await w.server.holds.set('north', 'First words.');
  const first = await w.server.holds.of('north');
  await new Promise((r) => setTimeout(r, 5));
  await w.server.holds.set('north', 'Second words.\u0007');
  const second = await w.server.holds.of('north');
  assert.equal(second.reason, 'Second words.');
  assert.equal(second.since, first.since);
});

test('the pause\'s table in the numbered migration file is the statement db.js makes it with', () => {
  const file = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'migrations', '0003_edit_holds.sql'), 'utf8');
  const statement = (text) => /CREATE TABLE IF NOT EXISTS edit_holds \([^;]*\);/.exec(text.replace(/\s+/g, ' '))?.[0];
  assert.ok(statement(file));
  assert.equal(statement(file), statement(SCHEMA));
});
