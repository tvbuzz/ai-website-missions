// The must-have: a sign-in is held to its own site. One site's token can
// neither read nor change another's, whatever the request says.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Auth } from '../src/auth.js';
import { toolList } from '../src/tools.js';
import { world, mcp, tool, localGet, sha256, MODERN, META } from './helpers.js';

const MARKER = 'Southfield keeps its boiler keys under the blue heron';
const who = { account: 'acct-south', assistant: { name: 'studio setup' } };

// Site "south" gets a sentence nobody else has: once in its unpublished draft,
// once on its live site's About page.
async function withMarker(options) {
  const w = await world(options);
  const south = w.stores.south;
  const about = south.readText(1, 'content/pages/about.md');
  await south.commit({ base: 1, changes: [{ path: 'content/pages/about.md', data: about.replace('Larkfield began in 2012', `${MARKER}. Larkfield began in 2012`) }], by: who, tool: 'edit_page', summary: `Changed the page /about/: ${MARKER}` });
  const state = () => ({ head: south.head(), tree: south.version(south.head()).tree_hash, live: JSON.stringify(south.liveLog()), events: south.events().length, previews: fs.readdirSync(path.join(south.dir, 'previews')).sort().join(','), built: sha256(fs.readFileSync(path.join(w.dataDir, 'published', 'south', 'live', 'public', 'about', 'index.html'))), published: fs.readFileSync(path.join(w.dataDir, 'published', 'south', 'state.json'), 'utf8') });
  return { w, south, state };
}

test('a token reads its own site and nothing of the other', async () => {
  const { w, state } = await withMarker({ limits: { callsPerMinute: 100000 } });
  const S = w.server, N = w.north;
  try {
    const before = state();
    const answers = [];
    const ask = async (name, args) => { const r = await tool(S, N, name, args); answers.push(r.raw); return r; };
    const site = await ask('get_site', {});
    assert.equal(site.data.name, 'Larkfield Energy Audits');
    assert.equal(site.data.draft_version, 1, 'this is north: south is at version 2');
    for (const p of ['/', ...site.data.pages.map((x) => x.path)]) await ask('get_page', { path: p });
    for (const p of site.data.posts.list) await ask('get_post', { slug: p.slug });
    await ask('list_images', {});
    await ask('get_history', { limit: 50 });
    // A search echoes the words searched for, so its answers are read by their findings.
    for (const text of [MARKER, 'blue heron', 'boiler keys', 'Southfield']) {
      const found = await tool(S, N, 'find_text', { text });
      assert.equal(found.data.places, 0, text);
      assert.deepEqual(found.data.found_in, []);
    }
    // The same search with south's own token does find it, so the test can tell the difference.
    assert.equal((await tool(S, w.south, 'find_text', { text: MARKER })).data.places, 1);
    for (const raw of answers) assert.equal(raw.includes('blue heron'), false);
    assert.deepEqual(state(), before);
  } finally { await w.close(); }
});

test('nothing in a request can point a token at another site', async () => {
  const { w, state } = await withMarker({ limits: { callsPerMinute: 100000 } });
  const S = w.server, N = w.north;
  try {
    const before = state();
    const seen = [];
    const note = (r) => { seen.push(r.raw ?? r.text ?? ''); return r; };
    // Arguments that name it.
    for (const args of [{ site: 'south' }, { site_id: 'south' }, { account: 'acct-south' }, { tenant: 'south' }]) assert.equal(note(await tool(S, N, 'get_site', args)).isError, true);
    for (const p of ['/../south/about/', '../../sites/south/content/pages/about.md', '/about/../../south/', 'south:/about/', '//south/about/', '/about/?site=south', '/%2e%2e/south/', 'content/pages/about.md', '/about/\u0000south']) {
      const r = note(await tool(S, N, 'get_page', { path: p }));
      assert.equal(r.isError, true, p);
      const e = note(await tool(S, N, 'edit_page', { path: p, eyebrow: 'Changed by the neighbour' }));
      assert.equal(e.isError, true, p);
    }
    for (const slug of ['../../south/content/articles/what-an-energy-audit-covers', 'south/what-an-energy-audit-covers', '..']) assert.equal(note(await tool(S, N, 'get_post', { slug })).isError, true, slug);
    for (const image of ['../../south/assets/img/site-survey.jpg', '/data/sites/south/assets/logo.svg', '../south/library.json']) assert.equal(note(await tool(S, N, 'swap_image', { current: image, from_library: 'img/heat-loss.svg', description: 'A drawing of heat loss' })).isError, true, image);
    // Headers, the address, and fields beside the arguments.
    const variants = [
      { headers: { 'x-site': 'south', 'x-site-id': 'south', 'mcp-site': 'south', 'x-account': 'acct-south', 'x-forwarded-host': 'live-south.localhost', 'mcp-session-id': 'south' } },
      { meta: { site: 'south', 'io.modelcontextprotocol/site': 'south', account: 'acct-south' } },
    ];
    for (const v of variants) {
      const r = note(await mcp(S, N, 'tools/call', { name: 'get_site', arguments: {} }, v));
      assert.equal(r.json.result.structuredContent.draft_version, 1);
    }
    const inBody = await fetch(`${S.mcpUrl}?site=south&account=acct-south`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${N}`, 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/call', 'mcp-name': 'get_page' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', site: 'south', params: { name: 'get_page', site: 'south', arguments: { path: '/about/' }, _meta: { [META.version]: MODERN, [META.capabilities]: {} } } }) });
    const body = await inBody.text();
    seen.push(body);
    assert.equal(JSON.parse(body).result.structuredContent.path, '/about/');
    // North's own changes land in north.
    const edit = await tool(S, N, 'edit_page', { path: '/about/', eyebrow: 'North only' });
    assert.equal(edit.data.draft_version, 2);
    const pre = await tool(S, N, 'preview');
    await tool(S, N, 'publish', { version: pre.data.version });
    await tool(S, N, 'undo', { to_version: 1, make_live: true });
    assert.equal(w.stores.north.head(), 3);
    for (const raw of seen) assert.equal(raw.includes('blue heron'), false);
    assert.deepEqual(state(), before, 'south: no new version, no preview, no publish, the same live build');
  } finally { await w.close(); }
});

test('no tool has a field that could carry a site, and none is described as taking one', () => {
  for (const t of toolList()) {
    const props = Object.keys(t.inputSchema.properties);
    for (const p of props) assert.doesNotMatch(p, /site|tenant|account|store|domain/i, `${t.name}.${p}`);
  }
});

test('a preview address cannot be guessed, and one site\'s preview does not open another\'s', async () => {
  const { w } = await withMarker();
  try {
    const mine = (await tool(w.server, w.north, 'preview')).data.preview_address;
    const theirs = (await tool(w.server, w.south, 'preview')).data.preview_address;
    assert.notEqual(mine, theirs);
    assert.equal((await localGet(`${mine}about/`)).text.includes('blue heron'), false);
    assert.equal((await localGet(`${theirs}about/`)).text.includes('blue heron'), true);
    const port = new URL(mine).port;
    for (const guess of ['p-00000000000000000000000000000000', 'p-south', 'p-2', `p-${'f'.repeat(32)}`, 'p-south-2', 'preview-south']) assert.equal((await localGet(`http://${guess}.localhost:${port}/about/`)).status, 404, guess);
    // A built site is served as files, and only its own.
    for (const p of ['/../../../sites/south/site.json', '/..%2f..%2f..%2fauth/auth.json', '/%2e%2e/%2e%2e/build.json', '/_headers', '/_redirects', '/assets/../../build.json']) {
      const r = await localGet(`${mine}${p.slice(1)}`);
      assert.ok(r.status === 404 || r.status === 400, `${p}: ${r.status}`);
      assert.equal(r.text.includes('acct-'), false);
    }
    assert.equal((await localGet(mine, { method: 'POST' })).status, 405);
  } finally { await w.close(); }
});

test('the rights of a token: read, write and publish are three separate things', async () => {
  const w = await world();
  const S = w.server;
  try {
    const reader = await w.token('north', ['site:read'], 'Reader');
    const writer = await w.token('north', ['site:read', 'site:write'], 'Writer');
    const publisher = await w.token('north', ['site:read', 'site:publish'], 'Publisher');
    // Read only.
    assert.equal((await tool(S, reader, 'get_site')).status, 200);
    for (const [name, args] of [['edit_page', { path: '/about/', eyebrow: 'X' }], ['save_post', { slug: 'what-an-energy-audit-covers', title: 'New' }], ['update_settings', { notice: 'Hello there' }], ['swap_image', { description: 'A picture', from_library: 'img/heat-loss.svg' }], ['preview', {}], ['publish', { version: 1 }], ['undo', { to_version: 1 }]]) {
      const r = await tool(S, reader, name, args);
      assert.equal(r.status, 403, name);
      assert.match(r.headers.get('www-authenticate'), /error="insufficient_scope"/);
      assert.match(r.headers.get('www-authenticate'), new RegExp(`scope="[^"]*${name === 'publish' ? 'site:publish' : 'site:write'}`));
      assert.match(r.headers.get('www-authenticate'), /resource_metadata="/);
    }
    assert.equal(w.stores.north.head(), 1);
    // Write, but not publish.
    assert.equal((await tool(S, writer, 'edit_page', { path: '/about/', eyebrow: 'By the writer' })).data.draft_version, 2);
    const pre = await tool(S, writer, 'preview');
    assert.equal(pre.data.check.passed, true);
    assert.equal((await tool(S, writer, 'publish', { version: 2 })).status, 403);
    assert.equal((await tool(S, writer, 'undo', { to_version: 1, make_live: true })).status, 403, 'putting the live site back is a publish too');
    assert.equal(w.stores.north.live().version, 1);
    assert.equal((await tool(S, writer, 'undo', { to_version: 1 })).status, 200);
    // Publish, but not write: it can make a previewed version live, and nothing else.
    assert.equal((await tool(S, publisher, 'edit_page', { path: '/about/', eyebrow: 'X' })).status, 403);
    assert.equal((await tool(S, publisher, 'publish', { version: 2 })).data.live_version, 2);
    // The list itself is open to any sign-in; what a call may do is decided at the call.
    assert.equal((await mcp(S, reader, 'tools/list')).json.result.tools.length, 15);
    // A link for a photo is a change of the draft's: a reader may not ask for one.
    assert.equal((await tool(S, reader, 'request_upload')).status, 403);
  } finally { await w.close(); }
});

test('a sign-in that was cut off, ran out, or lost its site stops at once', async () => {
  const w = await world();
  const S = w.server;
  try {
    // Cut off by the studio.
    const { access_token: token, grant } = await S.auth.issueDirect({ account: 'acct-north', site: 'north', clientName: 'To be cut off' });
    assert.equal((await tool(S, token, 'get_site')).status, 200);
    assert.equal((await S.auth.listGrants('acct-north')).some((g) => g.id === grant.id && g.assistant === 'To be cut off'), true);
    assert.equal(await S.auth.revokeGrant(grant.id), true);
    assert.equal((await tool(S, token, 'get_site')).status, 401);
    // Run out.
    const old = (await S.auth.issueDirect({ account: 'acct-north', site: 'north', seconds: -5 })).access_token;
    assert.equal((await tool(S, old, 'get_site')).status, 401);
    // The account must own the site when the token is made...
    await assert.rejects(() => S.auth.issueDirect({ account: 'acct-north', site: 'south' }), /no such site/);
    await assert.rejects(() => S.auth.issueDirect({ account: 'acct-nobody', site: 'north' }), /no such site/);
    // ...and still own it at every call: here the site passes to another account.
    await S.db.prepare('UPDATE sites SET account = ? WHERE id = ?').bind('acct-south', 'north').run();
    const r = await tool(S, w.north, 'get_site');
    assert.equal(r.status, 403);
    assert.equal(r.raw.includes('Larkfield'), false);
    assert.equal((await tool(S, w.north, 'edit_page', { path: '/about/', eyebrow: 'X' })).status, 403);
    assert.equal(w.stores.north.head(), 1);
  } finally { await w.close(); }
});

test('a token made for another server is not accepted here', async () => {
  const w = await world();
  try {
    // The same accounts and sites, but a sign-in service that issues for a different address.
    const other = new Auth({ db: w.server.db, issuer: 'https://other.example', resource: 'https://other.example/mcp', sites: w.server.sites });
    const { access_token: foreign } = await other.issueDirect({ account: 'acct-north', site: 'north' });
    const r = await tool(w.server, foreign, 'get_site');
    assert.equal(r.status, 401);
    // And a token of a second installation is simply unknown to the first.
    const second = await world();
    try { assert.equal((await tool(w.server, second.north, 'get_site')).status, 401); } finally { await second.close(); }
  } finally { await w.close(); }
});
