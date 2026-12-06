// The company's logo, in both ways of giving a brief: question 7 hears whether there is one, and
// the assistant then asks for the file; send_logo gives the person an upload page of their own,
// or takes an SVG's text; the file is checked, kept, chosen for the merged brief, and the site
// wears it in its header and its schema data. Without one, the site wears its own name with a
// mark drawn from it, never the test fixture's logo. Every company, person and logo here is
// invented, and every logo is drawn by the test itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runScript, tempDir, call, server, BASE } from './helpers.js';
import { writeSite } from './site.js';
import { exportBriefs, createIntake } from '../src/intake.js';
import { buildSite } from '../../core/build.js';
import { markPng } from '../../core/foundation/mark.js';
import * as kestrel from './scripts/kestrel.js';
import * as quillmere from './scripts/quillmere.js';
import * as larkspur from './pastes/larkspur.js';

// An invented logo: a wide PNG, drawn here, and an SVG with what drawing programs leave in.
const PNG = markPng('Kestrel Lane', { tile: '#2E6B4F', ink: '#FFFFFF' }, 160);
const SVG = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Created with an editor -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="240" height="60" viewBox="0 0 240 60" inkscape:version="1.3">
<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata>
<rect x="4" y="4" width="52" height="52" rx="12" fill="#2E6B4F"/><path d="M18 16v28M18 30l16-14M24 25l12 19" stroke="#fff" stroke-width="5" fill="none"/>
<text x="68" y="38" font-family="Georgia, serif" font-size="22" fill="#16181d">Kestrel Lane</text></svg>`;

const graph = (outDir, file) => [...fs.readFileSync(path.join(outDir, 'public', file), 'utf8').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => JSON.parse(m[1])['@graph']);
const orgOf = (outDir) => graph(outDir, 'index.html').find((n) => String(n['@id']).endsWith('/#org'));

async function buildFrom(out, SITE, opts) {
  const dir = writeSite(path.join(tempDir('brief-chat-logo-'), 'site'), out.merged, SITE, opts);
  const outDir = path.join(path.dirname(dir), 'dist');
  await buildSite({ siteDir: dir, outDir, direction: out.merged.directions[0].id, quiet: true });
  return { dir, outDir, home: fs.readFileSync(path.join(outDir, 'public', 'index.html'), 'utf8') };
}

// A file as a browser sends it from a form.
function multipart(name, type, bytes) {
  const b = '----logoform7';
  const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="logo"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
  return { body, type: `multipart/form-data; boundary=${b}` };
}

test('by chat: question 7 heard "we have a logo", so the file is asked for; the upload page takes it once, and the site wears it', async () => {
  const run = await runScript(kestrel);
  const q7 = run.transcript.find((t) => t.tool === 'answer' && t.args.question === 7 && !t.result.follow_up);
  assert.match(q7.result.logo_file.ask, /They have a logo: ask them for the file now\. Call send_logo/);
  const code = run.codes[kestrel.CONVERSATIONS[0].who];

  // The playback says the file has not come.
  const before = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  assert.equal(before.logo, null);

  // No file: a link of their own, to a page that takes one file.
  const link = await call(run.srv.handle, code, 'send_logo', {});
  assert.ok(link.ok, link.message);
  assert.match(link.data.upload_link, new RegExp(`^${BASE}/logo/lg_[A-Za-z0-9_-]{32}$`));
  const at = new URL(link.data.upload_link).pathname;
  const page = await run.srv.handle(new Request(`${BASE}${at}`));
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /<form method="post" enctype="multipart\/form-data"><input type="file" name="logo"/);
  assert.match(html, /Your logo for Kestrel Lane Physiotherapy/);

  // A file that is no picture is turned down on the page, and the link still works.
  const junk = multipart('logo.png', 'image/png', Buffer.from('not a picture at all'));
  const no = await run.srv.handle(new Request(`${BASE}${at}`, { method: 'POST', headers: { 'content-type': junk.type }, body: junk.body }));
  assert.match(await no.text(), /The file is not a PNG, JPEG, WebP or SVG picture/);

  const form = multipart('kestrel.png', 'image/png', PNG);
  const yes = await run.srv.handle(new Request(`${BASE}${at}`, { method: 'POST', headers: { 'content-type': form.type }, body: form.body }));
  assert.equal(yes.status, 200);
  assert.match(await yes.text(), /your logo is in/);
  // The link is spent.
  assert.equal((await run.srv.handle(new Request(`${BASE}${at}`))).status, 410);

  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  assert.equal(out.logo.ext, 'png');
  assert.deepEqual([out.logo.width, out.logo.height], [160, 160]);
  assert.ok(fs.readFileSync(out.logo.path).equals(PNG), 'the file kept is the file sent');

  const site = await buildFrom(out, kestrel.SITE, { logo: out.logo });
  assert.ok(fs.readFileSync(path.join(site.dir, 'assets/logo.png')).equals(PNG));
  assert.match(site.home, /<a class="brand" href="\/"[^>]*><img src="\/assets\/logo\.[0-9a-f]{8}\.png" width="160" height="160" alt="Kestrel Lane Physiotherapy"/);
  const org = orgOf(site.outDir);
  assert.match(org.logo.url, /\/assets\/logo\.[0-9a-f]{8}\.png$/);
  assert.equal(org.logo.width, 160);
});

test('an SVG pasted into the chat is read element by element: what an editor leaves is dropped, and one that runs or reaches out is turned down', async () => {
  const run = await runScript(kestrel);
  const code = run.codes[kestrel.CONVERSATIONS[0].who];
  for (const [bad, why] of [
    [SVG.replace('</svg>', '<script>alert(1)</script></svg>'), /holds a <script> element/],
    [SVG.replace('<rect ', '<rect onclick="steal()" '), /onclick handler/],
    [SVG.replace('<rect ', '<image href="https://tracker.example/p.png" width="1" height="1"/><rect '), /links to something outside itself/],
    [SVG.replace('<svg ', '<!DOCTYPE svg [<!ENTITY a "b">]><svg '), /document type or entities/],
    [`${SVG.slice(0, -6)}${' '.repeat(110 * 1024)}</svg>`, /at most 100 KB|must NOT have more than/],
  ]) {
    const r = await call(run.srv.handle, code, 'send_logo', { svg: bad });
    assert.equal(r.ok, false);
    assert.match(r.message, why);
  }
  assert.equal(exportBriefs(run.srv.store, run.intake, run.srv.clock.today()).logo, null, 'nothing was kept');

  const ok = await call(run.srv.handle, code, 'send_logo', { svg: SVG });
  assert.ok(ok.ok, ok.message);
  assert.deepEqual(ok.data.logo, { type: 'SVG', width: 240, height: 60, size: '1 KB' });
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  const kept = fs.readFileSync(out.logo.path, 'utf8');
  assert.doesNotMatch(kept, /metadata|inkscape|<!--|<\?xml/);
  assert.match(kept, /<text x="68" y="38" font-family="Georgia, serif" font-size="22" fill="#16181d">Kestrel Lane<\/text>/);

  // A PNG sent as base64 with the wrong type is turned down, and does not replace the SVG.
  const wrong = await call(run.srv.handle, code, 'send_logo', { data_base64: PNG.toString('base64'), media_type: 'image/jpeg' });
  assert.match(wrong.message, /sent as image\/jpeg, but it is a PNG/);
  assert.equal(exportBriefs(run.srv.store, run.intake, run.srv.clock.today()).logo.ext, 'svg');

  const site = await buildFrom(out, kestrel.SITE, { logo: out.logo });
  assert.match(site.home, /<a class="brand" href="\/"[^>]*><img src="\/assets\/logo\.[0-9a-f]{8}\.svg" width="240" height="60" alt="Kestrel Lane Physiotherapy"/);
  assert.match(orgOf(site.outDir).logo.url, /\/assets\/logo\.[0-9a-f]{8}\.svg$/);
});

test('with several people, the decision-maker\'s logo is the site\'s; a colleague\'s stands only where the decision-maker sent none', async () => {
  const run = await runScript(quillmere);
  // md decides; mk, the marketing manager, is a colleague (scripts/quillmere.js).
  const people = run.srv.store.read(run.intake).people;
  const decider = people.find((p) => p.is_decider);
  const other = people.find((p) => p.invited_as === 'Marketing manager');
  const codeOf = (p) => run.codes[p === decider ? 'md' : 'mk'];
  const colleague = await call(run.srv.handle, codeOf(other), 'send_logo', { svg: SVG });
  assert.ok(colleague.ok, colleague.message);
  let out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  assert.equal(out.logo.ext, 'svg');
  assert.equal(out.logo.from, other.role);
  const own = await call(run.srv.handle, codeOf(decider), 'send_logo', { data_base64: PNG.toString('base64'), media_type: 'image/png' });
  assert.ok(own.ok, own.message);
  out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  assert.equal(out.logo.ext, 'png');
  assert.equal(out.logo.from, decider.role);
});

test('a pasted brief can\'t carry a file: when it says there is a logo, the reply asks for it', async () => {
  const srv = server();
  const made = createIntake(srv.store, { label: larkspur.INTAKE.label, deciderRole: larkspur.INTAKE.decider, today: srv.clock.today(), testData: true });
  const r = await call(srv.handle, made.code, 'paste_my_brief', { text: larkspur.TEXT, ...larkspur.READING });
  assert.ok(r.ok, r.message);
  assert.match(r.data.logo_file.ask, /They have a logo: ask them for the file now/);
});

test('with no logo, the site wears its own name and a mark drawn from it: nothing of the test fixture\'s business', async () => {
  const run = await runScript(kestrel);
  const out = exportBriefs(run.srv.store, run.intake, run.srv.clock.today());
  const site = await buildFrom(out, kestrel.SITE);
  const assets = fs.readdirSync(path.join(site.dir, 'assets'), { recursive: true }).map(String).sort();
  assert.deepEqual(assets, ['icon.svg', 'icons', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-48.png', 'social', 'social/default.png']);
  const fixture = path.join(import.meta.dirname, '../../test/fixtures/minimal-site/assets');
  for (const f of ['icon.svg', 'icons/icon-192.png', 'icons/icon-48.png', 'icons/apple-touch-icon.png']) assert.ok(!fs.readFileSync(path.join(site.dir, 'assets', f)).equals(fs.readFileSync(path.join(fixture, f))), `${f} is drawn for this business`);
  const icon = fs.readFileSync(path.join(site.dir, 'assets/icon.svg'), 'utf8');
  assert.match(icon, /aria-label="Kestrel Lane Physiotherapy"/);
  assert.match(icon, /fill="#2E6B4F"/, 'in the brief\'s own green');
  const settings = JSON.parse(fs.readFileSync(path.join(site.dir, 'site.json'), 'utf8'));
  assert.equal(settings.organization.logo, undefined);
  assert.match(site.home, /<a class="brand brand--wordmark" href="\/"[^>]*><img class="brand__mark" src="\/assets\/icon\.[0-9a-f]{8}\.svg" width="64" height="64" alt="" decoding="async"><span class="brand__name">Kestrel Lane Physiotherapy<\/span><\/a>/);
  const org = orgOf(site.outDir);
  assert.match(org.logo.url, /\/assets\/icons\/icon-192\.[0-9a-f]{8}\.png$/);
  assert.deepEqual([org.logo.width, org.logo.height], [192, 192]);
  assert.match(site.home, /<meta property="og:image" content="[^"]+\/assets\/social\/default\.[0-9a-f]{8}\.png">/);
  for (const page of [site.home, icon]) assert.doesNotMatch(page, /Tidewater|Larkfield/);
});
