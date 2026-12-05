// Nothing a client or an assistant says may become markup or script on a page.
// Every text field of every tool is tried with markup; then text that is
// awkward but honest is built, and the built pages are read for anything new.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { world, tool } from './helpers.js';

const PAYLOADS = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg/onload=alert(1)>', '</title></head><body onload=alert(1)>', '[x](javascript:alert(1))', '<a href="javascript:alert(1)">x</a>'];
const ADDRESSES = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://x.example/"onmouseover="alert(1)', '//evil.example/x', 'vbscript:x'];
const pad = (p) => `${p} and enough plain words after it to make a line of the right length for a description`;
const LONG = `${'Plain words that make a post long enough to be accepted as an article by the server. '.repeat(6)}`;
const DESC = 'A description of ordinary length that says what the page is about, in plain words.';

// Each entry: a tool, and a function that puts the payload into one field.
const FIELDS = [
  ['edit_page', (p) => ({ path: '/about/', title: p })],
  ['edit_page', (p) => ({ path: '/about/', description: pad(p) })],
  ['edit_page', (p) => ({ path: '/about/', headline: p })],
  ['edit_page', (p) => ({ path: '/about/', lead: p })],
  ['edit_page', (p) => ({ path: '/about/', eyebrow: p })],
  ['edit_page', (p) => ({ path: '/about/', body: `Some words.\n\n${p}\n\nMore words.` })],
  ['edit_page', (p) => ({ path: '/about/', body: `- a list\n- with ${p} inside` })],
  ['edit_page', (p) => ({ path: '/about/', body: `| a |\n|---|\n| ${p} |` })],
  ['edit_page', (p) => ({ path: '/about/', replace_text: [{ find: 'Larkfield began in 2012', replace: p }] })],
  ['edit_page', (p) => ({ path: '/energy-audit/', add_faq: [{ question: p, answer: 'An ordinary answer.' }] })],
  ['edit_page', (p) => ({ path: '/energy-audit/', add_faq: [{ question: 'An ordinary question?', answer: p }] })],
  ['edit_page', (p) => ({ path: '/about/', eyebrow: 'Fine', note: p })],
  ['edit_page', (p) => ({ path: '/', headline: p })],
  ['edit_page', (p) => ({ path: '/', sections: { hero: { lead: p } } })],
  ['edit_page', (p) => ({ path: '/', sections: { problem: { heading: p } } })],
  ['edit_page', (p) => ({ path: '/', sections: { problem: { items: [{ title: p, text: 'Words.' }] } } })],
  ['edit_page', (p) => ({ path: '/', sections: { faq: { items: [{ q: 'A question?', a: p }] } } })],
  ['edit_page', (p) => ({ path: '/', sections: { hero: { image: { src: 'img/site-survey.jpg', alt: p } } } })],
  ['edit_page', (p) => ({ path: '/new-page/', action: 'create', title: p, description: DESC, body: 'Words for the page.' })],
  ['edit_page', (p) => ({ path: '/new-page/', action: 'create', title: 'A new page', description: DESC, body: p })],
  ['edit_page', (p) => ({ path: '/new-page/', action: 'create', title: 'A new page', description: DESC, lead: p })],
  ['save_post', (p) => ({ title: p, description: DESC, topics: ['retrofit'], body: LONG })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: pad(p), topics: ['retrofit'], body: LONG })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: `${LONG}\n\n${p}` })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: `${LONG}\n\n## A heading ${p}` })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: [p], body: LONG })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, author: p })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, in_short: { text: p } })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, in_short: { text: 'Fine.', points: [p] } })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, add_faq: [{ question: 'Why?', answer: p }] })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, image: p, image_description: 'A picture' })],
  ['save_post', (p) => ({ slug: 'what-an-energy-audit-covers', image: 'img/site-survey.jpg', image_description: p })],
  ['save_post', (p) => ({ title: 'An ordinary title', description: DESC, topics: ['retrofit'], body: LONG, date: p })],
  ['save_post', (p) => ({ slug: 'what-an-energy-audit-covers', replace_text: [{ find: 'fifteen degrees', replace: p }] })],
  ['save_post', (p) => ({ slug: 'what-an-energy-audit-covers', title: p })],
  ['update_settings', (p) => ({ contact: { email: p } })],
  ['update_settings', (p) => ({ contact: { telephone: p } })],
  ['update_settings', (p) => ({ contact: { street: p } })],
  ['update_settings', (p) => ({ contact: { locality: p } })],
  ['update_settings', (p) => ({ contact: { region: p } })],
  ['update_settings', (p) => ({ contact: { postal_code: p } })],
  ['update_settings', (p) => ({ contact: { country: p } })],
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
  ['swap_image', (p) => ({ current: 'img/site-survey.jpg', from_library: 'img/heat-loss.svg', description: p })],
  ['swap_image', (p) => ({ current: p, from_library: 'img/heat-loss.svg', description: 'A drawing of heat loss' })],
  ['swap_image', (p) => ({ current: 'img/site-survey.jpg', from_library: p, description: 'A drawing of heat loss' })],
  ['swap_image', (p) => ({ current: 'img/site-survey.jpg', page: p, from_library: 'img/heat-loss.svg', description: 'A drawing of heat loss' })],
  ['undo', (p) => ({ to_version: 1, note: p })],
];
const LINKS = [
  ['update_settings', (a) => ({ add_menu_link: { label: 'A link', href: a } })],
  ['update_settings', (a) => ({ navigation: [{ label: 'A link', href: a }] })],
  ['update_settings', (a) => ({ footer_columns: [{ title: 'Firm', links: [{ label: 'A link', href: a }] }] })],
  ['update_settings', (a) => ({ social_links: [a] })],
  ['edit_page', (a) => ({ path: '/about/', body: `Read [this](${a}) first.` })],
  ['edit_page', (a) => ({ path: '/about/', body: `Read [this][1] first.\n\n[1]: ${a}` })],
  ['edit_page', (a) => ({ path: '/about/', body: `A picture: ![what it shows](${a})` })],
  ['edit_page', (a) => ({ path: '/certificates/', action: 'remove', redirect_to: a })],
  ['edit_page', (a) => ({ path: a, action: 'create', title: 'A new page', description: DESC, body: 'Words for the page.' })],
  ['edit_page', (a) => ({ path: '/', sections: { hero: { image: { src: a, alt: 'A picture' } } } })],
  ['swap_image', (a) => ({ current: 'img/site-survey.jpg', from_url: a, description: 'A picture of a van' })],
];

test('markup and script are refused in every text field of every tool', async () => {
  const w = await world({ limits: { callsPerMinute: 100000 } });
  try {
    let tried = 0;
    for (const [name, make] of FIELDS) {
      for (const payload of PAYLOADS) {
        const r = await tool(w.server, w.north, name, make(payload));
        tried += 1;
        assert.equal(r.status, 200);
        assert.equal(r.isError, true, `${name} took ${JSON.stringify(make(payload))}`);
      }
    }
    for (const [name, make] of LINKS) {
      for (const address of ADDRESSES) {
        const r = await tool(w.server, w.north, name, make(address));
        tried += 1;
        assert.equal(r.isError, true, `${name} took ${JSON.stringify(make(address))}`);
      }
    }
    assert.ok(tried > 400, `${tried} tries`);
    assert.equal(w.stores.north.head(), 1, 'not one of them made a version');
    // No refusal echoes a payload back in a way that the answer itself becomes markup-bearing JSON-RPC: answers are JSON text only.
  } finally { await w.close(); }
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
