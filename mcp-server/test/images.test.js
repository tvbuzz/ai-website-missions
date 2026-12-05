// Fetching a picture from an address a stranger chose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, sniffImage, inspectImage, fetchImage, guardedFetch, LIMITS } from '../src/images.js';
import { InputError } from '../src/text.js';
import { makePng, webHost, drippingHost } from './helpers.js';

const refused = (promise, pattern) => assert.rejects(promise, (e) => e instanceof InputError && (!pattern || pattern.test(e.message)));

test('only public addresses count as public', () => {
  for (const no of ['127.0.0.1', '127.9.9.9', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1',
    '::1', '::', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1', '2001:db8::1', 'localhost', 'not-an-address', '']) {
    assert.equal(isPublicAddress(no), false, no);
  }
  for (const yes of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::6810:84e5', '::ffff:8.8.8.8']) assert.equal(isPublicAddress(yes), true, yes);
});

test('the ranges set aside for something else are not public, however the address is written', () => {
  const no = {
    'the old relay into IPv6 tunnels': ['192.88.99.1', '192.88.99.254', '::ffff:192.88.99.1'],
    'site-local, the older private range': ['fec0::1', 'feff:ffff::1'],
    '6to4, with a public or an inward IPv4 address inside': ['2002::1', '2002:5db8:d822::1', '2002:7f00:1::1', '2002:a00:1::1', '2002:c0a8:101::1'],
    'Teredo, in each spelling': ['2001::1', '2001:0::1', '2001:0000::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
    'the other protocol assignments in 2001::/23': ['2001:2::1', '2001:10::1', '2001:1f:ffff::1', '2001:20::1', '2001:2f::1', '2001:1ff::1'],
    'documentation': ['2001:db8::1', '2001:0db8::1', '2001:DB8::1', '3fff::1', '3fff:fff:ffff::1'],
    'discard only': ['100::1', '0100::1', '100:0:0:0:ffff::1'],
    'segment identifiers': ['5f00::1', '5f00:ffff::1'],
    'outside the block handed out to the world': ['::7f00:1', '::127.0.0.1', '::8.8.8.8', '64:ff9b:1::1', '400::1', '1fff::1', '4000::1', 'a000::1', 'e000::1', 'fe00::1'],
    'an inward IPv4 address written as IPv6': ['::ffff:a00:1', '::ffff:0a00:0001', '0:0:0:0:0:ffff:127.0.0.1', '64:ff9b::a00:1', '64:ff9b::c0a8:101', '64:ff9b::192.168.1.1'],
  };
  for (const [why, list] of Object.entries(no)) for (const a of list) assert.equal(isPublicAddress(a), false, `${a} (${why})`);
  // The neighbours of each range still are, so that the list refuses no more than it says.
  for (const yes of ['192.88.98.1', '192.88.100.1', '2001:200::1', '2001:4860:4860::8888', '2003::1', '2a00:1450:4001::1', '3ffe::1', '3fff:1000::1', '::ffff:808:808', '64:ff9b::808:808', '64:ff9b::8.8.8.8']) assert.equal(isPublicAddress(yes), true, yes);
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

test('the time limit is on the whole fetch: a host that drips is cut off like one that is silent', async () => {
  const host = await drippingHost();
  const allow = { allowOrigins: [host.origin], ms: 400 };
  // What a fetch came to within five seconds: its refusal, or that it is still being held.
  const outcome = (route) => Promise.race([guardedFetch(`${host.origin}${route}`, allow).then(() => 'answered', (e) => e), new Promise((r) => setTimeout(() => r('still held after 5 seconds'), 5000))]);
  const settled = async () => { const started = Date.now(); while (host.open() && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 20)); return host.open(); };
  try {
    for (const route of ['/slow', '/hop']) {
      const started = Date.now();
      const e = await outcome(route);
      assert.ok(e instanceof InputError && /took too long/.test(e.message), `${route} against a limit of 400 ms: ${e.message || e}`);
      assert.ok(Date.now() - started >= 300, `${route} was given up early`);
      assert.equal(await settled(), 0, `${route}: the connection was left open`);
    }
    // An answer that is no use is not waited for either: the connection is dropped with the refusal.
    const gone = await outcome('/gone');
    assert.ok(gone instanceof InputError && /status 404/.test(gone.message), String(gone.message || gone));
    assert.equal(await settled(), 0, 'the connection of a refused answer was left open');
  } finally { await host.close(); }
});
