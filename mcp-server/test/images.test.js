// Fetching a picture from an address a stranger chose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, sniffImage, inspectImage, fetchImage, guardedFetch, LIMITS } from '../src/images.js';
import { InputError } from '../src/text.js';
import { makePng, webHost } from './helpers.js';

const refused = (promise, pattern) => assert.rejects(promise, (e) => e instanceof InputError && (!pattern || pattern.test(e.message)));

test('only public addresses count as public', () => {
  for (const no of ['127.0.0.1', '127.9.9.9', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1',
    '::1', '::', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1', '2001:db8::1', 'localhost', 'not-an-address', '']) {
    assert.equal(isPublicAddress(no), false, no);
  }
  for (const yes of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::6810:84e5', '::ffff:8.8.8.8']) assert.equal(isPublicAddress(yes), true, yes);
});

test('a picture is known by its first bytes, not by its name or stated type', () => {
  const png = makePng(640, 400);
  assert.deepEqual(sniffImage(png), { ext: '.png', type: 'image/png' });
  assert.deepEqual(inspectImage(png), { ext: '.png', type: 'image/png', width: 640, height: 400 });
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniffImage(Buffer.from('<!doctype html><html></html>')), null);
  assert.throws(() => inspectImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), InputError);
  assert.throws(() => inspectImage(makePng(120, 80)), /only 120 pixels wide/);
  assert.throws(() => inspectImage(Buffer.concat([png.subarray(0, 8), Buffer.from('garbage that is not a png at all')])), InputError);
});

test('addresses that are not plain public https are refused before any connection', async () => {
  await refused(fetchImage('http://example.com/a.png'), /https/);
  await refused(fetchImage('https://example.com:8443/a.png'), /port/);
  await refused(fetchImage('https://user:pw@example.com/a.png'), /user name/);
  await refused(fetchImage('https://127.0.0.1/a.png'), /not on the public web/);
  await refused(fetchImage('https://10.1.2.3/a.png'), /not on the public web/);
  await refused(fetchImage('https://169.254.169.254/latest/meta-data/'), /not on the public web/);
  await refused(fetchImage('https://[::1]/a.png'), /not on the public web/);
  await refused(fetchImage('https://[::ffff:127.0.0.1]/a.png'), /not on the public web/);
  await refused(fetchImage('https://localhost/a.png'), /not a public web address/);
  await refused(fetchImage('https://intranet/a.png'), /not a public web address/);
  await refused(fetchImage('file:///etc/passwd'), /https/);
  await refused(fetchImage('not an address'), /not a web address/);
  await refused(fetchImage('ftp://example.com/a.png'), /https/);
});

test('from a host the operator allowed: a photo comes in, anything else does not', async () => {
  const png = makePng(800, 500, [200, 60, 60]);
  const host = await webHost({
    '/van.png': { type: 'image/png', body: png },
    '/lies.jpg': { type: 'image/jpeg', body: Buffer.from('<html><body>a page about a photo</body></html>') },
    '/drawing.svg': { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
    '/tiny.png': { type: 'image/png', body: makePng(100, 100) },
    '/gone.png': { status: 404, body: 'no' },
    '/hop': { redirect: '/van.png' },
    '/to-private': { redirect: 'https://169.254.169.254/latest/meta-data/' },
    '/to-other-local': { redirect: 'http://127.0.0.1:9/secret' },
    '/loop': { redirect: '/loop' },
    '/big.png': { type: 'image/png', body: Buffer.concat([png, Buffer.alloc(LIMITS.bytes + 10)]) },
  });
  const allow = { allowOrigins: [host.origin] };
  try {
    const got = await fetchImage(`${host.origin}/van.png`, allow);
    assert.equal(got.type, 'image/png');
    assert.equal(got.width, 800);
    assert.ok(got.bytes.equals(png));
    assert.equal((await fetchImage(`${host.origin}/hop`, allow)).width, 800, 'a redirect within the allowed host is followed');
    await refused(fetchImage(`${host.origin}/lies.jpg`, allow), /did not return a photo/);
    await refused(fetchImage(`${host.origin}/drawing.svg`, allow), /did not return a photo/);
    await refused(fetchImage(`${host.origin}/tiny.png`, allow), /pixels wide/);
    await refused(fetchImage(`${host.origin}/gone.png`, allow), /status 404/);
    await refused(fetchImage(`${host.origin}/big.png`, allow), /over the limit/);
    await refused(fetchImage(`${host.origin}/loop`, allow), /too many times/);
    // A redirect leaves the allowed host, so the usual rules apply to where it leads.
    await refused(fetchImage(`${host.origin}/to-private`, allow), /not on the public web/);
    await refused(fetchImage(`${host.origin}/to-other-local`, allow), /https/);
    // Without the operator's word, the same host is refused outright, and never contacted.
    const before = host.hits.length;
    await refused(fetchImage(`${host.origin}/van.png`), /https/);
    assert.equal(host.hits.length, before);
  } finally { await host.close(); }
});

test('the size limit holds even when the host does not state a length', async () => {
  const host = await webHost({ '/doc.json': { type: 'application/json', body: Buffer.from(JSON.stringify({ pad: 'x'.repeat(5000) })) } });
  try {
    await refused(guardedFetch(`${host.origin}/doc.json`, { allowOrigins: [host.origin], maxBytes: 1024 }), /over the limit/);
    assert.ok((await guardedFetch(`${host.origin}/doc.json`, { allowOrigins: [host.origin], maxBytes: 64 * 1024 })).body.length > 5000);
  } finally { await host.close(); }
});
