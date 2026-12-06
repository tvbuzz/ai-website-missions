// A photo from the client's own device: the link request_upload makes, the
// page at it, what it takes and refuses, and swap_image with from_upload.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { world, tool, makePng, sha256 } from './helpers.js';
import { LIMITS, formFile } from '../src/uploads.js';

// The client's browser sending the page's form, as a browser does.
async function sendForm(address, bytes, { name = 'photo.png', type = 'image/png', field = 'photo' } = {}) {
  const form = new FormData();
  form.append(field, new Blob([bytes], { type }), name);
  const res = await fetch(address, { method: 'POST', body: form });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

const link = async (w, token = w.north, what) => (await tool(w.server, token, 'request_upload', what ? { what } : {})).data;

test('a photo sent through the link reaches the library and the page, and the link and the upload are done with', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  try {
    const u = await link(w, T, 'The new photo for the About page');
    assert.match(u.upload_id, /^up-[0-9a-f]{10}$/);
    assert.ok(u.upload_address.startsWith(`${S.url}/upload/`), u.upload_address);
    assert.match(u.next, /from_upload/);

    // The page: a form, no script, and the words the assistant gave.
    const page = await fetch(u.upload_address);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<input type="file" name="photo"/);
    assert.match(html, /The new photo for the About page/);
    assert.doesNotMatch(html, /<script/i);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);

    // Before anything is sent, swap_image says what to do.
    let r = await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_upload: u.upload_id, description: 'Our survey team on a site visit' });
    assert.equal(r.isError, true);
    assert.match(r.said, /Nothing has been sent through the link/);

    const photo = makePng(900, 600, [30, 90, 160]);
    const sent = await sendForm(u.upload_address, photo);
    assert.equal(sent.status, 200, sent.text);
    assert.match(sent.text, /Photo received/);
    assert.match(sent.text, /900 by 600 pixels, \d+ KB/);
    // It is kept in the site's own file storage, and nowhere is it a version yet.
    const kept = await S.bucket.list({ prefix: 'sites/north/uploads/' });
    assert.equal(kept.objects.length, 1);
    assert.equal(w.stores.north.head(), 1);
    // The link takes one photo.
    const again = await sendForm(u.upload_address, makePng(900, 600, [1, 2, 3]));
    assert.equal(again.status, 409);
    assert.match(again.text, /had its photo/);

    r = await tool(S, T, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_upload: u.upload_id, description: 'Our survey team on a site visit' });
    assert.equal(r.isError, false, r.said);
    assert.equal(r.data.saved, true);
    assert.deepEqual(r.data.swapped_on, ['/about/']);
    assert.match(r.data.photo_sent, /^The one photo the client sent: 900 by 600 pixels, \d+ KB, received at 20\d\d-/);
    assert.doesNotMatch(r.data.photo_sent, /refused/);
    const name = r.data.image;
    const store = w.stores.north;
    assert.equal(sha256(store.read(store.head(), `assets/${name}`)), sha256(photo), 'the library holds the bytes the client sent');
    const library = JSON.parse(store.readText(store.head(), 'library.json'));
    assert.match(library[name].from, new RegExp(`sent by the client through upload ${u.upload_id}`));
    const about = store.readText(store.head(), 'content/pages/about.md');
    assert.ok(about.includes(`![Our survey team on a site visit](${name})`), about);
    const history = (await tool(S, T, 'get_history')).data;
    assert.match(history.versions[0].what, /^Swapped the picture site-survey\.jpg for .* on \/about\//);
    assert.equal(history.versions[0].tool, 'swap_image');

    // Done with: the row, the bytes, and the id.
    assert.equal((await S.bucket.list({ prefix: 'sites/north/uploads/' })).objects.length, 0);
    r = await tool(S, T, 'swap_image', { current: name, from_upload: u.upload_id, description: 'Our survey team on a site visit' });
    assert.match(r.said, /no upload/);
    assert.equal((await fetch(u.upload_address)).status, 404);

    // The build takes it: the preview builds, and the page shows the new picture.
    const p = await tool(S, T, 'preview');
    assert.equal(p.data.check.passed, true, JSON.stringify(p.data.check));
  } finally { await w.close(); }
});

test('a file that is too big or is not a photo is refused on the page in plain words, and the link stays for another try', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  try {
    const u = await link(w);
    const big = await sendForm(u.upload_address, Buffer.concat([makePng(900, 600), Buffer.alloc(LIMITS.bytes + 200 * 1024)]));
    assert.equal(big.status, 413);
    assert.match(big.text, /larger than 8 MB/);
    assert.match(big.text, /<input type="file"/, 'the page offers the form again');
    // Just over the limit inside a form that is within what the request may carry: the same words.
    const justOver = await sendForm(u.upload_address, Buffer.concat([makePng(900, 600), Buffer.alloc(LIMITS.bytes - 900)]));
    assert.equal(justOver.status, 413, justOver.text.slice(0, 300));

    for (const [bytes, type, name, words] of [
      [Buffer.from('%PDF-1.4 a letter, not a photo'), 'application/pdf', 'letter.pdf', /not a photo this site can use/],
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml', 'drawing.svg', /not a photo this site can use/],
      [Buffer.from('<!doctype html><title>x</title>'), 'image/jpeg', 'lies.jpg', /not a photo this site can use/],
      [makePng(120, 80), 'image/png', 'tiny.png', /only 120 pixels wide/],
    ]) {
      const r = await sendForm(u.upload_address, bytes, { type, name });
      assert.equal(r.status, 400, name);
      assert.match(r.text, words, name);
    }
    // Nothing was kept, nothing changed, and the link still takes a photo.
    assert.equal((await S.bucket.list({ prefix: 'sites/north/uploads/' })).objects.length, 0);
    assert.equal(w.stores.north.head(), 1);
    const ok = await sendForm(u.upload_address, makePng(700, 500));
    assert.equal(ok.status, 200);
    // The assistant is told that the files refused before were not kept.
    const swapped = await tool(S, T, 'swap_image', { from_upload: u.upload_id, description: 'The boiler room after the retrofit' });
    assert.match(swapped.data.photo_sent, /700 by 500 pixels.*The page refused 4 files that were not a usable photo before it; none of those was kept/);

    // A fifth wrong try ends the link.
    const v = await link(w);
    for (let i = 1; i <= LIMITS.tries; i++) {
      const r = await sendForm(v.upload_address, Buffer.from('not a photo'), { type: 'text/plain', name: 'note.txt' });
      assert.match(r.text, i < LIMITS.tries ? /not a photo/ : /That was the last try/);
    }
    assert.equal((await fetch(v.upload_address)).status, 404);
    // A send to a link that is gone is let go and answered with the page that says so.
    const late = await sendForm(v.upload_address, makePng(700, 500));
    assert.equal(late.status, 404);
    assert.match(late.text, /run out/);
  } finally { await w.close(); }
});

test('a program may send the bytes straight to the link; a body that is no photo and no form is refused', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  try {
    const u = await link(w);
    const plain = await fetch(u.upload_address, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' });
    assert.equal(plain.status, 415);
    const photo = makePng(640, 480, [200, 120, 40]);
    const put = await fetch(u.upload_address, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: photo });
    assert.equal(put.status, 200);
    const r = await tool(S, T, 'swap_image', { from_upload: u.upload_id, description: 'The boiler room after the retrofit' });
    assert.equal(r.isError, false, r.said);
    assert.equal(r.data.added_to_library, true);
  } finally { await w.close(); }
});

test('an upload belongs to the site whose sign-in asked for it', async () => {
  const w = await world();
  const S = w.server;
  try {
    const u = await link(w, w.north);
    assert.equal((await sendForm(u.upload_address, makePng(800, 600))).status, 200);
    const r = await tool(S, w.south, 'swap_image', { current: 'img/site-survey.jpg', from_upload: u.upload_id, description: 'A photo of another firm' });
    assert.equal(r.isError, true);
    assert.match(r.said, /no upload/);
    assert.equal(w.stores.south.head(), 1);
    // North still has it.
    assert.equal((await tool(S, w.north, 'swap_image', { from_upload: u.upload_id, description: 'Our survey team on a site visit' })).isError, false);
  } finally { await w.close(); }
});

test('a site has a bounded number of links open; one that runs out is removed with what was sent', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  try {
    const made = [];
    for (let i = 0; i < LIMITS.open; i++) made.push(await link(w));
    const one = await tool(S, T, 'request_upload');
    assert.equal(one.isError, true);
    assert.match(one.said, /upload links open already/);
    // Another site is not held by this one's count.
    assert.equal((await tool(S, w.south, 'request_upload')).isError, false);
    // A sent photo whose time is up goes, bytes and all.
    assert.equal((await sendForm(made[0].upload_address, makePng(800, 600))).status, 200);
    await S.db.prepare('UPDATE uploads SET until = ? WHERE id = ?').bind(Math.floor(Date.now() / 1000) - 1, made[0].upload_id).run();
    await S.db.prepare('UPDATE uploads SET until = ? WHERE id = ?').bind(Math.floor(Date.now() / 1000) - 1, made[1].upload_id).run();
    assert.equal((await fetch(made[1].upload_address)).status, 404);
    const again = await tool(S, T, 'request_upload');
    assert.equal(again.isError, false, again.said);
    assert.equal((await S.bucket.list({ prefix: 'sites/north/uploads/' })).objects.length, 0);
    const r = await tool(S, T, 'swap_image', { from_upload: made[0].upload_id, description: 'Our survey team on a site visit' });
    assert.match(r.said, /no upload/);
  } finally { await w.close(); }
});

test('a link is not a key to anything else, and is not written to the log', async () => {
  const w = await world();
  const S = w.server;
  try {
    const u = await link(w);
    assert.equal((await fetch(`${S.url}/upload/${'A'.repeat(22)}`)).status, 404);
    assert.equal((await fetch(`${S.url}/upload/short`)).status, 404);
    // The link is no sign-in for the tools.
    const token = u.upload_address.split('/').pop();
    const r = await fetch(S.mcpUrl, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 401);
    await sendForm(u.upload_address, makePng(800, 600));
    const fs = await import('node:fs');
    const log = fs.readFileSync(`${w.dataDir}/server.log`, 'utf8');
    assert.ok(!log.includes(token), 'the link is in the log');
    assert.match(log, /"path":"\/upload\/…"/);
  } finally { await w.close(); }
});

// The page's form is read in place, without a copy of the photo: the field
// asked for, after any other; none; or a form that did not arrive whole.
test('the form is read for its photo field, and a broken form is told apart from an empty one', async () => {
  const photo = makePng(300, 200);
  const form = new FormData();
  form.append('note', 'before the photo');
  form.append('photo', new Blob([photo], { type: 'image/png' }), 'p.png');
  const req = new Request('http://x/', { method: 'POST', body: form });
  const type = req.headers.get('content-type');
  const body = Buffer.from(await req.arrayBuffer());
  const got = formFile(body, type, 'photo');
  assert.equal(sha256(got), sha256(photo));
  assert.equal(got.buffer, body.buffer, 'the photo is a view of the body, not a copy');
  assert.equal(formFile(body, type, 'other'), null);
  assert.equal(formFile(body.subarray(0, body.length - 30), type, 'photo'), undefined);
  assert.equal(formFile(body, 'multipart/form-data', 'photo'), undefined);
  assert.equal(formFile(Buffer.from('no form at all'), type, 'photo'), undefined);
});

// ---- what a check of the trial found (each failed before its mend) ------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ago = (w, id) => w.server.db.prepare('UPDATE uploads SET until = ? WHERE id = ?').bind(Math.floor(Date.now() / 1000) - 1, id).run();
const kept = async (w, site) => (await w.server.bucket.list({ prefix: `sites/${site}/uploads/` })).objects.length;
const rows = async (w, site) => (await w.server.db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE site = ?').bind(site).first('n'));

test('a sent photo nobody took is removed when its time is up, whichever site uses uploads next', async () => {
  const w = await world();
  try {
    const u = await link(w, w.north);
    assert.equal((await sendForm(u.upload_address, makePng(800, 600))).status, 200);
    assert.equal(await kept(w, 'north'), 1);
    await ago(w, u.upload_id);
    // Another site asks for a link: north's photo, past its time, goes with it.
    assert.equal((await tool(w.server, w.south, 'request_upload')).isError, false);
    assert.equal(await rows(w, 'north'), 0);
    assert.equal(await kept(w, 'north'), 0);
  } finally { await w.close(); }
});

test('a sent photo nobody took is removed when its time is up, though no site uses uploads again', async () => {
  const w = await world({ uploadSweepMs: 40 });
  try {
    const u = await link(w, w.north);
    assert.equal((await sendForm(u.upload_address, makePng(800, 600))).status, 200);
    await ago(w, u.upload_id);
    for (let i = 0; i < 50 && await kept(w, 'north'); i++) await sleep(20);
    assert.equal(await rows(w, 'north'), 0);
    assert.equal(await kept(w, 'north'), 0);
  } finally { await w.close(); }
});

test('two sends at once on one link (a double tap): one is kept whole, and swap_image takes that one', async () => {
  const w = await world();
  const S = w.server;
  try {
    const u = await link(w);
    // The storage takes its time over the first photo it is given, as a
    // store far away may: the second send overtakes the first.
    const real = S.env.uploads.bucket;
    let first = true;
    S.env.uploads.bucket = {
      get: (k) => real.get(k), delete: (k) => real.delete(k), list: (o) => real.list(o),
      put: async (k, d) => { if (first) { first = false; await sleep(300); } return real.put(k, d); },
    };
    const a = makePng(900, 600, [200, 30, 30]), b = makePng(900, 600, [30, 30, 200]);
    const [ra, rb] = await Promise.all([sendForm(u.upload_address, a), sendForm(u.upload_address, b)]);
    S.env.uploads.bucket = real;
    assert.deepEqual([ra.status, rb.status].sort(), [200, 409], `${ra.status} ${rb.status}`);
    const sent = ra.status === 200 ? a : b;
    const r = await tool(S, w.north, 'swap_image', { current: 'img/site-survey.jpg', page: '/about/', from_upload: u.upload_id, description: 'Our survey team on a site visit' });
    assert.equal(r.isError, false, r.said || JSON.stringify(r.error));
    const store = w.stores.north;
    assert.equal(sha256(store.read(store.head(), `assets/${r.data.image}`)), sha256(sent), 'the library holds the photo whose page said "received"');
    assert.equal(await kept(w, 'north'), 0);
  } finally { await w.close(); }
});

// A body that arrives slowly and is held while it does: `size` declared, `send` written.
function trickle(server, path, size, send, headers = {}) {
  const url = new URL(server.url);
  const req = http.request({ host: '127.0.0.1', port: url.port, path, method: 'POST', headers: { 'content-type': 'image/png', 'content-length': String(size), ...headers } });
  req.on('error', () => {});
  req.answer = new Promise((resolve) => req.on('response', (res) => { let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, text })); res.on('error', () => resolve({ status: res.statusCode, text })); }));
  return new Promise((resolve) => req.write(Buffer.alloc(send, 1), () => resolve(req)));
}

test('one client with many links open cannot fill the server\'s intake: other clients\' requests still go in', async () => {
  const w = await world();
  const S = w.server;
  const open = [];
  try {
    const links = [];
    for (let i = 0; i < 8; i++) links.push(await link(w, w.north));
    for (const u of links) open.push(await trickle(S, new URL(u.upload_address).pathname, LIMITS.bytes, LIMITS.bytes - 100 * 1024));
    await sleep(500);
    // A signed-in call of 900 KB from another client, and from the same one.
    const big = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_history', arguments: {}, pad: 'x'.repeat(900 * 1024) } };
    for (const token of [w.south, w.north]) {
      const r = await fetch(S.mcpUrl, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'get_history' }, body: JSON.stringify(big) });
      await r.text();
      assert.notEqual(r.status, 503, 'the server said it holds as many requests as it can');
    }
    // The site's photos are held one photo's worth at a time: the first link's
    // body is held, the others are told on their page to send again shortly.
    const told = await Promise.all(open.slice(1).map((req) => Promise.race([req.answer, sleep(2000).then(() => null)])));
    for (const t of told) {
      assert.equal(t?.status, 503, JSON.stringify(t)?.slice(0, 200));
      assert.match(t.text, /Several photos are arriving for this website just now/);
    }
  } finally { for (const req of open) req.destroy(); await w.close(); }
});
