// The walls that keep the simulation honest. A person acts on their own hidden taste and on
// what the screen shows, never on what the generator did inside; the stand-in assistant reads
// the person's words, never the phrasebook they were written from. These tests read the
// modules' own imports, so a shortcut through a wall fails here by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const importsOf = (file) => [...fs.readFileSync(path.join(src, file), 'utf8').matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);

test('a person reads their taste, their words and the screen\'s own list of ways, nothing of a build or a brief', () => {
  assert.deepEqual(importsOf('person.js').sort(), ['../../review/src/vocab.js', './taste.js', './writer.js']);
  const text = fs.readFileSync(path.join(src, 'person.js'), 'utf8');
  for (const word of ['truth', 'manifest', 'buildSite', 'directions', 'brief.json']) assert.ok(!text.includes(word), `person.js does not mention ${word}`);
});

test('the eyes read the page in a browser, and nothing else', () => {
  assert.deepEqual(importsOf('eyes.js').sort(), ['node:fs', 'node:http', 'node:module', 'node:path']);
});

test('the stand-in assistant reads words with words of its own, not the phrasebook', () => {
  assert.deepEqual(importsOf('reader.js'), []);
});

test('the writer writes from the taste and the phrasebook, and reads no build', () => {
  assert.deepEqual(importsOf('writer.js').sort(), ['./taste.js', './words.js']);
  assert.deepEqual(importsOf('words.js'), ['node:crypto']);
});

test('the judge\'s reckoning reads no page, brief or build of its own', () => {
  assert.deepEqual(importsOf('taste.js'), []);
});

test('the run calls no model and asks no host: nothing here opens a connection outward', () => {
  for (const file of fs.readdirSync(src)) {
    const text = fs.readFileSync(path.join(src, file), 'utf8');
    // (The review store's own handler, store.fetch, runs here in this process.)
    assert.ok(!/(^|[^.\w])fetch\(/m.test(text), `${file} does not call fetch`);
    for (const word of ['https.request', 'http.request', 'anthropic', 'openai', 'node:net']) assert.ok(!text.toLowerCase().includes(word), `${file} does not use ${word}`);
  }
  // The browser asks no host but this machine.
  assert.match(fs.readFileSync(path.join(src, 'eyes.js'), 'utf8'), /route\(\/\^\(\?!http:\\\/\\\/127\\\.0\\\.0\\\.1/);
});
