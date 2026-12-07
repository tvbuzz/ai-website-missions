// What the first trial with a real assistant (Claude Code, through the real
// sign-in) found, each held by a test. The README's "A real assistant on
// one machine" tells the trial; docs/assistant-trial.md has its script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runCheck, buildOnlyCheck } from '../src/build.js';
import { world, tool, liveFile } from './helpers.js';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* skipped below */ }
const skip = chromium ? false : 'Playwright with Chromium is not installed here';

// The assistant sent swap_image and preview in one turn. Claude Code ran them
// one after the other; a client that runs them at once would have had the
// preview of the draft before the change.
test('a preview sent at the same moment as a change is of the draft with the change in it', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  try {
    const [change, preview] = await Promise.all([
      tool(S, T, 'edit_page', { path: '/', headline: 'Know where your building wastes energy' }),
      tool(S, T, 'preview'),
    ]);
    assert.equal(change.data.draft_version, 2);
    assert.equal(preview.data.version, 2, JSON.stringify(preview.data).slice(0, 300));
    assert.notEqual(preview.data.compared_with_live, 'This version has the same content as the live site.');
  } finally { await w.close(); }
});

// "Write up this blog idea and post it today" stopped at the preview: the
// check asks every post for a social image of its own, only the studio's image
// script drew one, and an assistant cannot run it. The preview draws it now.
test('a post written by conversation passes the full check and goes live with a social image of its own', { skip, timeout: 300000 }, async () => {
  let full = false;
  const w = await world({ check: (store, n) => (full ? runCheck(store, n) : buildOnlyCheck(store, n)) });
  const S = w.server, T = w.north;
  try {
    full = true;
    const saved = await tool(S, T, 'save_post', {
      title: 'Give one person the thermostat before the Christmas break',
      description: 'Most small offices heat an empty building over the break. One named person and a timer check stop that, at no cost.',
      body: 'Most small offices leave the heating on over the Christmas break, and the reason is rarely the boiler. Nobody owns the thermostat, so whoever leaves last assumes someone else has dealt with it, and the building is heated for a week with nobody in it.\n\n## Name one person\n\nBefore you close, give one person the job. They set the heating to frost protection rather than off, so that pipes are safe, and they check the timer for the first day back so that the office is warm when people return.\n\n## Why it matters\n\nIt costs nothing, takes ten minutes, and is often the cheapest saving of the year.',
      topics: ['energy-audits'],
    });
    assert.equal(saved.isError, false, saved.said);
    const slug = saved.data.slug;
    const p = await tool(S, T, 'preview');
    assert.equal(p.data.check.passed, true, JSON.stringify(p.data.check));
    assert.deepEqual(p.data.check.share_pictures_drawn.posts, [slug]);
    // The store is as the assistant left it: the picture is drawn for the build, not stored.
    assert.equal(w.stores.north.has(w.stores.north.head(), `assets/social/${slug}.jpg`), false);
    const pub = await tool(S, T, 'publish', { version: p.data.version });
    assert.equal(pub.data.published, true, pub.said);
    const html = liveFile(w, 'north', `insights/${slug}/index.html`).toString('utf8');
    const og = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1] || '';
    assert.match(og, new RegExp(`/assets/social/${slug}\\.[0-9a-f]{8}\\.jpg$`), og);
    // A second preview of the same content stands on the first.
    const again = await tool(S, T, 'preview');
    assert.equal(again.data.version, p.data.version);
  } finally { await w.close(); }
});
