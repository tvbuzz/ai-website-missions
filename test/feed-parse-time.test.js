// A separate look at 960d3e3. The feed reader looked for a tag's end from every "<" that starts no
// name, to the end of the text, and moved on by one character: a feed of "<" characters was read
// in time that grew with the square of its length. A 2 MB feed, under the fetch's limit, took
// about 29 seconds of one processor here. A Worker's timer run stops at its time limit, which a
// try/catch cannot catch: no failure is counted, the claim runs out after ten minutes and the
// same feed is read again, and that run's wake for the inbox never comes. A client sets the
// feed's address. A reader that reads each character once takes well under a second.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed } from '../inbox/src/feed-parse.js';
import { FEED_MAX_BYTES } from '../inbox/src/feed-fetch.js';

test('a feed of 2 MB is read in under 2 seconds, whatever it holds', () => {
  const pre = '<rss version="2.0"><channel><title>x</title>';
  const post = '></channel></rss>';
  const text = pre + '<'.repeat(FEED_MAX_BYTES - pre.length - post.length) + post;
  const t = performance.now();
  try { parseFeed(text); } catch { /* a refusal is fine: it only has to be quick */ }
  const ms = performance.now() - t;
  assert.ok(ms < 2000, `read in ${Math.round(ms)} ms`);
});
