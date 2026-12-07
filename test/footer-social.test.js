// The company's pages on social networks are links in the footer of every page, in every design
// direction, read from the same list as the schema data's sameAs, so the two never differ. And a
// link a decision-maker chose in place of a feed we can't build is one of them, or the build says
// by name that it has no address to lead to. Every address here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSite, extractJsonLd } from '../core/index.js';
import { networkOf, socialLinks, chosenNetworks } from '../core/foundation/social.js';
import { sample, tmp, copyOf, read } from './helpers.js';

const INSTAGRAM = 'https://www.instagram.com/an-invented-studio';
const LINKEDIN = 'https://www.linkedin.com/company/an-invented-studio';
const REGISTER = 'https://register.example/companies/00000000';
const FEED = 'Our Instagram feed on the home page';

const footerOf = (html) => /<footer[^]*<\/footer>/.exec(html)[0];
const socialOf = (html) => [...(/<ul class="site-footer__social"[^>]*>([^]*?)<\/ul>/.exec(footerOf(html))?.[1] ?? '').matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1]]);
const sameAsOf = (html) => extractJsonLd(html).map((t) => JSON.parse(t)).flatMap((d) => d['@graph'] || [d]).find((n) => [].concat(n['@type']).some((t) => /Organization|Business/.test(t)) && n.sameAs)?.sameAs ?? [];

// The sample, with an Instagram feed asked for and chosen as a link at review round 1.
const chosen = (brief) => {
  brief.must_haves.push({ id: 'm8', text: FEED, by: ['s3'], kind: 'integration', scope: 'home_page', check: { type: 'human_review' } });
  brief.approval.cannot_build = [{ rule: 'm8', text: FEED, kind: 'social_feed', choice: 'link', instead: 'A link to your Instagram page in the footer of every page, which search engines also read as yours', by: 's1', at: '2026-03-02', round: 1 }];
  return brief;
};

test('a page on a social network is told by its address; a network\'s own home page, or a page of another site, is not one', () => {
  assert.equal(networkOf(INSTAGRAM)?.id, 'instagram');
  assert.equal(networkOf('https://instagram.com/an-invented-studio/')?.id, 'instagram');
  assert.equal(networkOf('https://twitter.com/an_invented_studio')?.id, 'x');
  assert.equal(networkOf(LINKEDIN)?.label, 'LinkedIn');
  assert.equal(networkOf('https://www.instagram.com/'), null, 'the network\'s home page names nobody');
  assert.equal(networkOf('http://www.instagram.com/an-invented-studio'), null, 'only an https address is linked');
  assert.equal(networkOf('https://notinstagram.com/an-invented-studio'), null);
  assert.equal(networkOf(REGISTER), null);
  // A country's subdomain is the network's; a host that only ends in its name, or names it before an @, is not.
  assert.equal(networkOf('https://uk.linkedin.com/company/an-invented-studio')?.id, 'linkedin');
  assert.equal(networkOf('https://evilinstagram.com/an-invented-studio'), null);
  assert.equal(networkOf('https://instagram.com@evil.example/an-invented-studio'), null);
  assert.equal(networkOf('https://evil.example@instagram.com/an-invented-studio'), null);
  // An address a browser would write otherwise is not linked, so the page check never meets it.
  for (const odd of ['https:instagram.com/x', 'https://instagram.com\\x', ' https://instagram.com/x', 'https://Instagram.com/x', 'https://instagram.com:444/x']) assert.equal(networkOf(odd), null, odd);
  // One link a network, the first given.
  assert.deepEqual(socialLinks([REGISTER, INSTAGRAM, 'https://instagram.com/another-page', LINKEDIN]).map((l) => [l.id, l.url]), [['instagram', INSTAGRAM], ['linkedin', LINKEDIN]]);
  // Only a link chosen in place of a social feed is a footer link; a left-out feed, or a link to a shop, is not.
  const brief = chosen(JSON.parse(JSON.stringify({ must_haves: [], approval: {} })));
  brief.approval.cannot_build.push({ rule: 'm9', text: 'Our TikTok videos', kind: 'social_feed', choice: 'leave_out', by: 's1', at: '2026-03-02', round: 1 });
  brief.approval.cannot_build.push({ rule: 'm10', text: 'An online shop', kind: 'shop', choice: 'link', by: 's1', at: '2026-03-02', round: 1 });
  assert.deepEqual(chosenNetworks(brief).map((c) => c.network.id), ['instagram']);
  // Words that name two networks: the one the decision-maker was shown, in the words of the way they chose.
  const two = { approval: { cannot_build: [{ rule: 'm8', text: 'Our TikTok and LinkedIn posts on the home page', kind: 'social_feed', choice: 'link', instead: 'A link to your TikTok page in the footer of every page, which search engines also read as yours', by: 's1', at: '2026-03-02', round: 1 }] } };
  assert.deepEqual(chosenNetworks(two).map((c) => c.network.id), ['tiktok']);
});

test('the brief\'s social pages are links in the footer of every page, in every direction, and the schema data names the same', async () => {
  const site = copyOf(sample, (edit) => edit('brief.json', (b) => { b.company.profiles.push(INSTAGRAM, LINKEDIN); }));
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await buildSite({ siteDir: site, outDir: tmp('social'), direction, quiet: true });
    for (const p of b.manifest.pages) {
      const html = read(b, p.file);
      assert.deepEqual(socialOf(html), [['Instagram', INSTAGRAM], ['LinkedIn', LINKEDIN]], `${direction} ${p.file}`);
      assert.doesNotMatch(html, /data-network/, 'the footer adds no mark that marks.json does not list');
    }
    const home = read(b, 'index.html');
    // In step: each footer link is in the schema data, and the page elsewhere that is no social page stays there alone.
    const sameAs = sameAsOf(home);
    for (const [, url] of socialOf(home)) assert.ok(sameAs.includes(url), url);
    assert.ok(sameAs.includes('https://profiles.example/larkfield-energy-audits'));
    assert.doesNotMatch(footerOf(home), /profiles\.example/);
  }
});

test('the sample, which gives no social page, has no social links in its footer', async () => {
  const b = await buildSite({ siteDir: sample, outDir: tmp('plain'), quiet: true });
  assert.doesNotMatch(read(b, 'index.html'), /<ul class="site-footer__social"/);
});

test('a link chosen in place of an Instagram feed is in the footer once the address is given, and named as missing until then', async () => {
  const without = copyOf(sample, (edit) => edit('brief.json', chosen));
  const a = await buildSite({ siteDir: without, outDir: tmp('chosen-none'), quiet: true });
  assert.doesNotMatch(read(a, 'index.html'), /<ul class="site-footer__social"/);
  const said = a.warnings.filter((w) => /chose, at review round 1, a link to the company's Instagram page/.test(w));
  assert.equal(said.length, 1, a.warnings.join('\n'));
  assert.match(said[0], /in place of "Our Instagram feed on the home page", and no Instagram address is among the company's pages elsewhere/);

  // The address given in the settings: the footer links to it, in every direction, and the schema data names it.
  const withAddress = copyOf(sample, (edit) => {
    edit('brief.json', chosen);
    edit('site.json', (s) => { s.organization.same_as = [...(s.organization.same_as || []), INSTAGRAM]; });
  });
  for (const direction of ['d1', 'd2', 'd3']) {
    const b = await buildSite({ siteDir: withAddress, outDir: tmp('chosen'), direction, quiet: true });
    assert.deepEqual(socialOf(read(b, 'index.html')), [['Instagram', INSTAGRAM]], direction);
    assert.ok(sameAsOf(read(b, 'index.html')).includes(INSTAGRAM));
    assert.ok(!b.warnings.some((w) => /a link to the company's Instagram page/.test(w)), direction);
  }
});
