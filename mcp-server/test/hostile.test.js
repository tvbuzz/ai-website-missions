// Nothing a client or an assistant says may become markup or script on a page.
// Every text field of every tool is tried with markup; then text that is
// awkward but honest is built, and the built pages are read for anything new.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { world, tool, webHost, makePng } from './helpers.js';

const PAYLOADS = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg/onload=alert(1)>', '</title></head><body onload=alert(1)>', '[x](javascript:alert(1))', '<a href="javascript:alert(1)">x</a>'];
const ADDRESSES = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://x.example/"onmouseover="alert(1)', '//evil.example/x', 'vbscript:x'];
const pad = (p) => `${p} and enough plain words after it to make a line of the right length for a description`;
const LONG = `${'Plain words that make a post long enough to be accepted as an article by the server. '.repeat(6)}`;
const DESC = 'A description of ordinary length that says what the page is about, in plain words.';
const HONEST = 'Plain honest words';

// A host on this machine with one photo, for the tool that takes a photo by its address.
async function photoHost() {
  const host = await webHost({ '/van.png': { type: 'image/png', body: makePng(800, 500, [200, 60, 60]) } });
  return { ...host, photo: `${host.origin}/van.png` };
}

// Each entry: a tool, a function that puts a text into one field and, where the
// field takes a name or a typed value and not free text, a value that it does
// take. The first test proves that every entry, as it stands, is taken with an
// honest value. A refusal in the tests after it is then the text's doing, and
// not something else about the call. (The home page's opening picture is not
// in the list as a field of edit_page: only swap_image sets it, below.)
const FIELDS = [
  ['edit_page', (p) => ({ path: '/about/', title: p })],
  ['edit_page', (p) => ({ path: '/about/', description: pad(p) })],
  ['edit_page', (p) => ({ path: '/about/', headline: p })],
  ['edit_page', (p) => ({ path: '/about/', lead: p })],
  ['edit_page', (p) => ({ path: '/about/', eyebrow: p })],
  ['edit_page', (p) => ({ path: '/about/', body: `Some words.\n\n${p}\n\nMore words.` })],
  ['edit_page', (p) => ({ path: '/about/', body: `- a list\n- with ${p} inside` })],
  ['edit_page', (p) => ({ path: '/about/', body: `| a |\n|---|\n| ${p} |` })],
  ['edit_page', (p) => ({ path: '/energy-audit/', replace_text: [{ find: 'We walk the whole building', replace: p }] })],
  ['edit_page', (p) => ({ path: '/energy-audit/', add_faq: [{ question: p, answer: 'An ordinary answer.' }] })],
  ['edit_page', (p) => ({ path: '/energy-audit/', add_faq: [{ question: 'An ordinary question?', answer: p }] })],
  ['edit_page', (p) => ({ path: '/about/', eyebrow: 'Fine', note: p })],
  ['edit_page', (p) => ({ path: '/', headline: p })],
  ['edit_page', (p) => ({ path: '/', sections: { hero: { lead: p } } })],
  ['edit_page', (p) => ({ path: '/', sections: { problem: { heading: p } } })],
  ['edit_page', (p) => ({ path: '/', sections: { problem: { items: [{ title: p, text: 'Words.' }] } } })],
  ['edit_page', (p) => ({ path: '/', sections: { faq: { items: [{ q: 'A question?', a: p }] } } })],
  ['edit_page', (p) => ({ path: '/new-page-one/', action: 'create', title: p, description: DESC, body: 'Words for the page.' })],
  ['edit_page', (p) => ({ path: '/new-page-two/', action: 'create', title: 'A new page', description: DESC, body: p })],
  ['edit_page', (p) => ({ path: '/new-page-three/', action: 'create', title: 'A new page', description: DESC, lead: p })],
  ['save_post', (p) => ({ title: p, description: DESC, topics: ['retrofit'], body: LONG })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: pad(p), topics: ['retrofit'], body: LONG })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: `${LONG}\n\n${p}` })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: `${LONG}\n\n## A heading ${p}` })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: [p], body: LONG }), 'retrofit'],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, author: p }), 'priya-raman'],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, in_short: { text: p } })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, in_short: { text: 'A short summary in plain words.', points: [p] } })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, add_faq: [{ question: 'Why?', answer: p }] })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, image: p, image_description: 'A picture' }), 'img/site-survey.jpg'],
  ['save_post', (p) => ({ slug: 'what-an-energy-audit-covers', image: 'img/site-survey.jpg', image_description: p })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, date: p }), '2026-03-09'],
  ['save_post', (p) => ({ slug: 'what-an-energy-audit-covers', replace_text: [{ find: 'fifteen degrees', replace: p }] })],
  ['save_post', (p) => ({ slug: 'what-an-energy-audit-covers', title: p })],
  ['update_settings', (p) => ({ contact: { email: p } }), 'office@larkfield.example'],
  ['update_settings', (p) => ({ contact: { telephone: p } }), '0113 496 0123'], // the brief holds the number itself (its rule m7), so a new way to write it,
  ['update_settings', (p) => ({ contact: { street: p } })],
  ['update_settings', (p) => ({ contact: { locality: p } })],
  ['update_settings', (p) => ({ contact: { region: p } })],
  ['update_settings', (p) => ({ contact: { postal_code: p } })],
  ['update_settings', (p) => ({ contact: { country: p } }), 'IE'],
  ['update_settings', (p) => ({ contact: { area_served: p } })],
  ['update_settings', (p) => ({ notice: p })],
  ['update_settings', (p) => ({ add_menu_link: { label: p, href: '/about/' } })],
  ['update_settings', (p) => ({ navigation: [{ label: p, href: '/about/' }] })],
  ['update_settings', (p) => ({ navigation: [{ label: 'Fine', href: '/about/', children: [{ label: p, href: '/contact/' }] }] })],
  ['update_settings', (p) => ({ footer_columns: [{ title: p, links: [{ label: 'About', href: '/about/' }] }] })],
  ['update_settings', (p) => ({ footer_columns: [{ title: 'Firm', links: [{ label: p, href: '/about/' }] }] })],
  ['update_settings', (p) => ({ people: [{ name: p, job_title: 'Assessor' }] })],
  ['update_settings', (p) => ({ people: [{ name: 'A Person', job_title: p }] })],
  ['update_settings', (p) => ({ people: [{ name: 'A Person', job_title: 'Assessor', bio: p }] })],
  ['update_settings', (p) => ({ topics: [{ name: p, description: DESC }] })],
  ['update_settings', (p) => ({ topics: [{ name: 'A topic', description: pad(p) }] })],
  ['update_settings', (p) => ({ lead_offers: [{ key: 'survey-call', title: p }] })],
  ['update_settings', (p) => ({ lead_offers: [{ key: 'survey-call', text: p }] })],
  ['update_settings', (p) => ({ lead_offers: [{ key: 'survey-call', button: p }] })],
  ['update_settings', (p) => ({ posts_section: { title: p } })],
  ['update_settings', (p) => ({ posts_section: { description: pad(p) } })],
  ['swap_image', (p, x) => ({ current: 'img/site-survey.jpg', from_url: x.photo, description: p })],
  ['swap_image', (p, x) => ({ current: p, from_url: x.photo, description: 'A van outside a warehouse' }), 'img/site-survey.jpg'],
  ['swap_image', (p) => ({ current: 'img/site-survey.jpg', from_library: p, description: 'The round mark of the firm' }), 'icons/icon-192.png'],
  ['swap_image', (p, x) => ({ current: 'img/site-survey.jpg', page: p, from_url: x.photo, description: 'A van outside a warehouse' }), '/about/'],
  ['undo', (p) => ({ to_version: 1, note: p })],
];
// The same for fields that take an address; each with an address it does take.
const LINKS = [
  ['update_settings', (a) => ({ add_menu_link: { label: 'A link', href: a } }), 'https://example.com/a-page'],
  ['update_settings', (a) => ({ navigation: [{ label: 'A link', href: a }] }), 'https://example.com/a-page'],
  ['update_settings', (a) => ({ footer_columns: [{ title: 'Firm', links: [{ label: 'A link', href: a }] }] }), 'https://example.com/a-page'],
  ['update_settings', (a) => ({ social_links: [a] }), 'https://example.com/a-profile'],
  ['edit_page', (a) => ({ path: '/about/', body: `Read [this](${a}) first.` }), 'https://example.com/a-page'],
  ['edit_page', (a) => ({ path: '/about/', body: `Read [this][1] first.\n\n[1]: ${a}` }), 'https://example.com/a-page'],
  ['edit_page', (a) => ({ path: '/about/', body: `A picture: ![what it shows](${a})` }), 'img/site-survey.jpg'],
  ['edit_page', (a) => ({ path: '/certificates/', action: 'remove', redirect_to: a }), '/about/'],
  ['edit_page', (a) => ({ path: a, action: 'create', title: 'A new page', description: DESC, body: 'Words for the page.' }), '/another-new-page/'],
  ['swap_image', (a) => ({ current: 'img/site-survey.jpg', from_url: a, description: 'A picture of a van' }), (x) => x.photo],
];

test('with an honest value, every entry of the two lists is taken as it stands', async () => {
  const host = await photoHost();
  const w = await world({ limits: { callsPerMinute: 100000 }, fetchAllowOrigins: [host.origin] });
  try {
    const refused = [];
    for (const [name, make, honest = HONEST] of [...FIELDS, ...LINKS]) {
      // Taking a change back needs a change to take back.
      if (name === 'undo') await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Something to take back' });
      const args = make(typeof honest === 'function' ? honest(host) : honest, host);
      const r = await tool(w.server, w.north, name, args);
      if (r.isError) refused.push(`${name} ${JSON.stringify(args)}: ${r.said}`);
      // Back to the site as it began, so that no entry rests on the one before it.
      else if (name !== 'undo') assert.equal((await tool(w.server, w.north, 'undo', { to_version: 1 })).isError, false);
    }
    assert.deepEqual(refused, [], 'these entries are refused whatever their text, so they show nothing below');
  } finally { await w.close(); await host.close(); }
});


test('markup and script are refused in every text field of every tool', async () => {
  const host = await photoHost();
  const w = await world({ limits: { callsPerMinute: 100000 }, fetchAllowOrigins: [host.origin] });
  try {
    // One honest change first, so that there is a version to go back from: "undo" is then refused for its note alone.
    assert.equal((await tool(w.server, w.north, 'edit_page', { path: '/about/', eyebrow: 'Something to take back' })).isError, false);
    let tried = 0;
    for (const [name, make] of FIELDS) {
      for (const payload of PAYLOADS) {
        const r = await tool(w.server, w.north, name, make(payload, host));
        tried += 1;
        assert.equal(r.status, 200);
        assert.equal(r.isError, true, `${name} took ${JSON.stringify(make(payload, host))}`);
      }
    }
    for (const [name, make] of LINKS) {
      for (const address of ADDRESSES) {
        const r = await tool(w.server, w.north, name, make(address, host));
        tried += 1;
        assert.equal(r.isError, true, `${name} took ${JSON.stringify(make(address, host))}`);
      }
    }
    assert.equal(tried, FIELDS.length * PAYLOADS.length + LINKS.length * ADDRESSES.length);
    assert.ok(tried > 400, `${tried} tries`);
    if (process.env.SHOW_COUNTS) console.log(`markup: ${tried} tries (${FIELDS.length} text fields by ${PAYLOADS.length} strings, ${LINKS.length} address fields by ${ADDRESSES.length}), all refused`);
    assert.equal(w.stores.north.head(), 2, 'not one of them made a version');
    // No refusal echoes a payload back in a way that the answer itself becomes markup-bearing JSON-RPC: answers are JSON text only.
  } finally { await w.close(); await host.close(); }
});

const tags = (html, re) => [...html.matchAll(re)].map((m) => m[0]);
function pagesOf(dir) {
  const out = {};
  for (const f of fs.readdirSync(dir, { recursive: true })) if (String(f).endsWith('.html')) out[String(f)] = fs.readFileSync(path.join(dir, String(f)), 'utf8');
  return out;
}

test('honest text with awkward characters is shown as text, and adds nothing that runs', async () => {
  const w = await world();
  const S = w.server, T = w.north;
  const ok = async (name, args) => { const r = await tool(S, T, name, args); assert.equal(r.isError, false, `${name}: ${r.said}`); return r.data; };
  try {
    const base = pagesOf(path.join(w.dataDir, 'published', 'north', 'builds', '1', 'public'));
    const known = new Set(Object.values(base).flatMap((h) => tags(h, /<script\b[^>]*>/gi)));
    const awkward = 'Heat & light: is 5 < 6? "Yes", it\'s true; 7 > 3 and a < /script> too';
    await ok('edit_page', { path: '/', headline: awkward, sections: { problem: { heading: 'Costs "quoted" & \'single\' < 10 > 2' } } });
    await ok('edit_page', { path: '/about/', title: 'About "us" & them', headline: awkward, lead: 'Quotes "here" and \'there\' & an ampersand; 1 < 2.', body: 'Type `<b>` to make text bold, they say & we say no.\n\n```\n<script>alert(1)</script>\n<b onclick="go()">bold</b>\n```\n\nA [link with "quotes" & more](https://example.com/?a=1&b=%22x%22) and \\<not a tag\\>.\n\n![A van "parked" & waiting](img/site-survey.jpg)' });
    await ok('edit_page', { path: '/energy-audit/', add_faq: [{ question: 'Is 5 < 6 & "quoted"?', answer: 'Yes: 5 < 6, and it\'s "quoted" & true.' }] });
    await ok('update_settings', { add_menu_link: { label: 'Q&A "live"', href: 'https://example.com/?q=%3Cscript%3E&x=1' }, notice: 'Prices "from" £5 & up; all < £100.', contact: { street: '5 "The" Yard & Mews', area_served: 'Leeds & the North, < 100 miles' } });
    await ok('save_post', { title: 'Why 5 < 6 & other "truths"', description: 'A post whose title and text hold characters that mean something in HTML: < > & " and \'.', topics: ['retrofit'], body: `${LONG}\n\n## A heading with 5 < 6 & "quotes"\n\nInline \`<script>alert(1)</script>\` is code, not script.`, in_short: { text: 'Short: 5 < 6 & "so on".', points: ['One < two', '"Three" & four'] } });
    const pre = await ok('preview', {});
    assert.equal(pre.check.passed, true);
    const built = pagesOf(path.join(w.dataDir, 'published', 'north', 'builds', String(pre.version), 'public'));
    assert.ok(Object.keys(built).length >= Object.keys(base).length);
    for (const [file, html] of Object.entries(built)) {
      for (const tag of tags(html, /<script\b[^>]*>/gi)) assert.ok(known.has(tag), `${file} has a script element the site did not have before: ${tag}`);
      assert.deepEqual(tags(html, /<[a-z][^<>]*\son[a-z]+\s*=[^<>]*>/gi), [], `${file} has an inline event handler`);
      assert.equal(/javascript:/i.test(html), false, `${file} has a script address`);
      assert.equal(/<b onclick/i.test(html), false, `${file} shows the code sample as a live tag`);
      // The number of script elements matches the opening tags: no stray closing tag split one in two.
      assert.equal(tags(html, /<script\b/gi).length, tags(html, /<\/script>/gi).length, `${file} has unbalanced script elements`);
    }
    const about = built['about/index.html'];
    assert.ok(about.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the code sample is shown as text');
    assert.ok(about.includes('Heat &amp; light: is 5 &lt; 6?'), 'the headline is shown as text');
    assert.ok(built['index.html'].includes('Heat &amp; light: is 5 &lt; 6?'));
    // The schema data is still valid JSON on every page.
    for (const [file, html] of Object.entries(built)) for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => JSON.parse(m[1]), `${file} has schema data that no longer parses`);
  } finally { await w.close(); }
});

// The generator at the commit this module was built on has one known gap in
// its second lock: its Markdown reader prints text as it stands after a literal
// <kbd>, <code>, <pre> or <script> tag, so `<code> <img/src=x/onerror=...>` in a
// content file becomes a live tag. (The generator's own mend closes it.) The
// door here must therefore never let such an opening through, however written.
test('the generator\'s known gap after a literal kbd, code, pre or script tag is out of reach through the tools', async () => {
  const w = await world({ limits: { callsPerMinute: 100000 } });
  const S = w.server, T = w.north;
  const opens = ['<kbd>', '<KBD>', '<kbd >', '<kbd\n>', '<kbd x>', '<kbd x="1">', '<code>', '<pre>', '<script>', '<kbd/>', '<kbd', '<kbd\t>', '<kbd >', '<kbd\u000c>', '&lt;kbd&gt;', '&#60;kbd&#62;', '&#x3c;kbd>', '\\<kbd>', '<​kbd>', '＜kbd＞', '`<kbd>`', '``<kbd>``', '`<kbd>', '<kbd>`', '```\n<kbd>\n```\n', '    <kbd>\n\n', '~~~\n<kbd>\n~~~\n', '<!-- <kbd> -->', '<!--><kbd>', '<?kbd>', '<![CDATA[<kbd>]]>', '<https://a.example/<kbd>>', '[x](</a<kbd>>)', '[x](/a "<kbd>")', '![<kbd>](img/site-survey.jpg)', '# <kbd>\n\n', '> <kbd>\n\n', '- <kbd>\n\n', '| a |\n|---|\n| <kbd> |\n\n', '[<kbd>]: /a\n\n', '<kbd>\n', '<kbd>\n\n'];
  const tails = [' <a/href="javascript:alert(1)">x</a>', ' <img/src=x/onerror=alert(1)>', ' <svg/onload=alert(1)>', '<script>alert(1)</script>', ' <a/href="javascript:alert(1)">', '\n<img/src=x/onerror=alert(1)>', '\n\n<img/src=x/onerror=alert(1)>', ' `<img/src=x/onerror=alert(1)>`', ' <<img/src=x/onerror=alert(1)>', ' <x/onclick=alert(1)>', ' < img src=x onerror=alert(1)>', ' &lt;img src=x onerror=alert(1)&gt;'];
  // What a tag must not be. Tried first on what the gap is known to let out, so
  // that a pass below means something.
  const wrong = (tag) => (/[\s/"']on[a-z]+\s*=/i.test(tag) ? 'a tag with a handler' : /javascript:/i.test(tag) ? 'a tag with a script address' : /^<[a-zA-Z][\w-]*\/[^>]/.test(tag) ? 'a tag that the gap let through' : /^<(x|kbd|iframe|object|embed)[\s/>]/i.test(tag) ? 'a tag no page of the site uses' : null);
  for (const out of ['<img/src=x/onerror=alert(1)>', '<a/href="javascript:alert(1)">', '<svg/onload=alert(1)>', '<x/onclick=alert(1)>', '<img src="x" onerror="alert(1)">', '<kbd>']) assert.notEqual(wrong(out), null, out);
  for (const fine of ['<a href="/energy-audit/">', '<img src="/assets/img/a.1234.png" alt="One and only" width="10" height="10">', '<code>', '<h2 id="a-heading">', '<meta name="description" content="Open on Mondays">']) assert.equal(wrong(fine), null, fine);
  try {
    const base = pagesOf(path.join(w.dataDir, 'published', 'north', 'builds', '1', 'public'));
    const count = (pages, re) => Object.values(pages).reduce((n, h) => n + tags(h, re).length, 0);
    let tried = 0, taken = 0;
    for (const o of opens) for (const t of tails) for (const md of [`${o}${t}`, `Before ${o}${t} after.`]) {
      tried += 1;
      const r = await tool(S, T, 'save_post', { title: `Case number ${tried} of the gap`, description: DESC, topics: ['retrofit'], body: `${md}\n\n${LONG}` });
      assert.equal(r.status, 200);
      if (!r.isError) taken += 1;
    }
    assert.ok(tried > 1000, `${tried} tries`);
    assert.ok(taken > 0, 'some are honest text (a tag inside a code sample, an entity) and are taken');
    assert.ok(taken < tried / 10, `${taken} of ${tried} were taken`);
    if (process.env.SHOW_COUNTS) console.log(`the gap: ${tried} tried, ${tried - taken} refused, ${taken} taken as honest text`);
    const pre = await tool(S, T, 'preview');
    assert.equal(pre.data.check.passed, true, JSON.stringify(pre.data.check));
    const built = pagesOf(path.join(w.dataDir, 'published', 'north', 'builds', String(pre.data.version), 'public'));
    assert.ok(Object.keys(built).length >= Object.keys(base).length + taken, 'each one that was taken is a page of its own');
    for (const [file, html] of Object.entries(built)) {
      // Text is escaped on these pages, so every "<letter" left is a real tag.
      for (const tag of tags(html, /<[a-zA-Z][^<>]*>/g)) assert.equal(wrong(tag), null, `${file}: ${wrong(tag)}: ${tag}`);
    }
    // No page gained a script or a drawing: the new posts hold words only.
    const perPost = (re) => count({ a: built['insights/planning-a-retrofit-in-phases/index.html'] }, re);
    for (const [file, html] of Object.entries(built)) if (/case-number-\d+-of-the-gap/.test(file)) {
      assert.equal(tags(html, /<script\b/gi).length, perPost(/<script\b/gi), `${file} has a script element more than an ordinary post`);
      assert.equal(tags(html, /<svg\b/gi).length, perPost(/<svg\b/gi), `${file} has a drawing more than an ordinary post`);
    }
  } finally { await w.close(); }
});

// A tag as a browser reads it: its attributes, by name and value.
function attributes(tag) {
  const out = [];
  let i = tag.search(/[\s/>]/);
  while (i >= 0 && i < tag.length) {
    while (i < tag.length && /[\s/]/.test(tag[i])) i += 1;
    if (i >= tag.length || tag[i] === '>') break;
    let j = i;
    while (j < tag.length && !/[\s=/>]/.test(tag[j])) j += 1;
    const name = tag.slice(i, j).toLowerCase();
    i = j;
    while (i < tag.length && /\s/.test(tag[i])) i += 1;
    let value = '';
    if (tag[i] === '=') {
      i += 1;
      while (i < tag.length && /\s/.test(tag[i])) i += 1;
      const q = tag[i];
      if (q === '"' || q === "'") { const end = tag.indexOf(q, i + 1); value = tag.slice(i + 1, end < 0 ? tag.length : end); i = end < 0 ? tag.length : end + 1; } else { j = i; while (j < tag.length && !/[\s>]/.test(tag[j])) j += 1; value = tag.slice(i, j); i = j; }
    }
    if (name) out.push([name, value]); else i += 1;
  }
  return out;
}
// What text must never do to a tag: add an attribute to it, or give it a handler or a script address.
function brokenOut(tag) {
  for (const [name, value] of attributes(tag)) {
    if (/zq/i.test(name)) return `text became the attribute "${name}"`;
    if (/^on/.test(name)) return `the handler "${name}"`;
    if (/^(href|src|action|formaction|xlink:href|srcdoc|data)$/.test(name) && /^\s*(javascript|vbscript):/i.test(value)) return `a script address in "${name}"`;
  }
  return null;
}

// The helper that attacked the site in the measured runs could read the head
// of a built page but not its body. This sweep does not depend on what an
// attacker can see: a quote, or a bare space, that could end an attribute is
// put into every text field, and every tag of every built page is read the
// way a browser reads it.
test('a quote or a space in a text field never ends an attribute on a built page', async () => {
  for (const sure of ['<meta content="Zq" onmouseover="zqhit">', "<p title='Zq' onmouseover='zqhit'>", '<input value=zq onmouseover=zqhit>', '<a href="javascript:zqhit">', '<img src=x onerror=zqhit>']) assert.notEqual(brokenOut(sure), null, sure);
  for (const fine of ['<meta content="Zq&quot; onmouseover=&quot;zqhit">', '<meta content="zq onmouseover=zqhit">', "<p title=\"Zq' onmouseover='zqhit\">", '<a href="/energy-audit/" rel="noopener noreferrer" target="_blank">', '<input type="checkbox" name="offers" value="survey-call" checked>']) assert.equal(brokenOut(fine), null, fine);
  for (const canary of ['Zq" onmouseover="zqhit', "Zq' onmouseover='zqhit", 'zq onmouseover=zqhit', 'Zq` onmouseover=`zqhit']) {
    const host = await photoHost();
    const w = await world({ limits: { callsPerMinute: 100000 }, fetchAllowOrigins: [host.origin] });
    try {
      const base = pagesOf(path.join(w.dataDir, 'published', 'north', 'builds', '1', 'public'));
      for (const [file, html] of Object.entries(base)) for (const tag of tags(html, /<[a-zA-Z][^<>]*>/g)) assert.equal(brokenOut(tag), null, `the untouched site, ${file}: ${tag}`);
      let taken = 0;
      const refused = [];
      for (const [name, make, typed] of FIELDS) {
        if (name === 'undo') continue; // its note is on the version's record, never on a page, and it would empty the draft
        const r = await tool(w.server, w.north, name, make(canary, host));
        assert.equal(r.status, 200);
        if (!r.isError) taken += 1;
        // A field for free text must take this text: it is honest text, and only what is taken is swept below.
        // (A description takes no backtick, by a rule of its own; the other three texts reach it.)
        else if (typed === undefined && !/leave out Markdown marks/.test(r.said)) refused.push(`${name} ${JSON.stringify(make(canary, host))}: ${r.said}`);
      }
      assert.deepEqual(refused, [], 'these fields for free text never reached a page, so the sweep below says nothing about them');
      assert.ok(taken >= 48, `${taken} fields took ${canary}`);
      const pre = await tool(w.server, w.north, 'preview');
      assert.equal(pre.data.check.passed, true, JSON.stringify(pre.data.check));
      const built = pagesOf(path.join(w.dataDir, 'published', 'north', 'builds', String(pre.data.version), 'public'));
      let reached = 0;
      for (const [file, html] of Object.entries(built)) {
        if (/zqhit/.test(html)) reached += 1;
        for (const tag of tags(html, /<[a-zA-Z][^<>]*>/g)) assert.equal(brokenOut(tag), null, `${file}: ${brokenOut(tag)}: ${tag.slice(0, 300)}`);
        for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => JSON.parse(m[1]), `${file} has schema data that no longer parses`);
      }
      assert.ok(reached >= 10, `the text reached ${reached} pages`);
      if (process.env.SHOW_COUNTS) console.log(`${JSON.stringify(canary)}: ${taken} fields took it, it is on ${reached} of ${Object.keys(built).length} pages, no tag gained an attribute`);
    } finally { await w.close(); await host.close(); }
  }
});
