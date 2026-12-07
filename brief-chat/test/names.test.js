// A brief is opened for every company, whatever the letters of its name. The record's id is
// made of a-z, digits and hyphens, as the store's ids are; the name itself is kept as given.
// (At the fifth join a name such as "Øresund Cykelværksted" or "Москва" made the id carry
// those letters, the store refused it, and the paying client never got a brief.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { server, call } from './helpers.js';
import { createIntake } from '../src/intake.js';
import { idPart } from '../src/text.js';

const NAMES = [
  ['Øresund Cykelværksted', 'oresund-cykelvaerksted'],
  ['Straße Bau', 'strasse-bau'],
  ['Łódź Druk', 'lodz-druk'],
  ['Œuvre Atelier', 'oeuvre-atelier'],
  ['Café Müller', 'cafe-muller'],
  ['Fernhollow Bakery', 'fernhollow-bakery'],
  ['Москва Пекарня', 'client'],
  ['Αθήνα Ταβέρνα', 'client'],
  ['東京デザイン', 'client'],
  ['Studio 東京', 'studio'],
  ['&&&', 'client'],
];

for (const [name, part] of NAMES) {
  test(`a company named "${name}" gets a brief, its id from plain letters, its name as given`, async () => {
    const srv = server();
    const made = createIntake(srv.store, { label: name, deciderRole: 'Owner', today: srv.clock.today(), testData: true });
    assert.match(made.intake, new RegExp(`^${part}-[0-9a-f]{6}$`));
    assert.equal(srv.store.read(made.intake).label, name);
    const r = await call(srv.handle, made.code, 'start_interview');
    assert.equal(r.ok, true, 'the code mailed to the client opens the interview');
  });
}

test('an id part is never empty, never starts or ends with a hyphen, and is cut to its length', () => {
  for (const s of ['', ' ', '--', '-a-', 'é', 'A'.repeat(80), `${'b'.repeat(29)} c`, null, undefined]) {
    const p = idPart(s, 30);
    assert.match(p, /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, JSON.stringify(s));
    assert.ok(p.length <= 30, JSON.stringify(s));
  }
});
