// Both host names reach the site's Worker, so that an old address on either
// one still gets its redirect. The fake plays Custom Domains and the rules of
// _redirects as Cloudflare's pages describe them. Every name is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setUp, siteCopy } from './helpers.js';
import { openRecord } from '../src/record.js';

const OLD_RULES = '/services/roof-survey.html /about/ 301\n/news/* /blog/:splat 301\n';

async function liveWithRules(t) {
  const set = await setUp(t);
  const dir = await siteCopy(set.work, 'with-rules', { _redirects: OLD_RULES });
  await set.publisher.publish(dir, { message: 'With the old addresses' });
  return set;
}

test('the bare host and the www host both reach the live site, and an old address on either is sent on with a 301', async (t) => {
  const { publisher, fake, settings } = await liveWithRules(t);
  await assert.rejects(publisher.attachHosts(['www.marlwick-test.example']), /Nothing of site "sample-site" is live yet/);
  await publisher.makeLive(1);
  const out = await publisher.attachHosts(['www.marlwick-test.example', 'Marlwick-Test.example']);
  assert.deepEqual(out.hosts, ['www.marlwick-test.example', 'marlwick-test.example']);
  assert.deepEqual(fake.hostsOf(settings.workerName).sort(), ['marlwick-test.example', 'www.marlwick-test.example']);
  for (const host of ['www.marlwick-test.example', 'marlwick-test.example']) {
    const moved = await fake.siteFetch(`https://${host}/services/roof-survey.html`, { redirect: 'manual' });
    assert.equal(moved.status, 301, `${host}: the old page answers 301`);
    assert.equal(moved.headers.get('location'), '/about/');
    assert.equal((await fake.siteFetch(`https://${host}/services/roof-survey.html`)).status, 200, `${host}: and the page it leads to is there`);
    const splat = await fake.siteFetch(`https://${host}/news/first-post/`, { redirect: 'manual' });
    assert.equal(splat.headers.get('location'), '/blog/first-post/');
    assert.equal((await fake.siteFetch(`https://${host}/`)).status, 200);
  }
  // Asked again, nothing changes and nothing is refused.
  assert.deepEqual((await publisher.attachHosts(['marlwick-test.example'])).hosts, ['marlwick-test.example']);
});

test('a host that another Worker holds, a zone not on the account and a name that is no host are refused, and nothing is attached', async (t) => {
  const { publisher, fake, settings } = await liveWithRules(t);
  await publisher.makeLive(1);
  fake.addWorker('someone-else');
  fake.attachDomain('shop.marlwick-test.example', 'someone-else');
  await assert.rejects(publisher.attachHosts(['www.marlwick-test.example', 'shop.marlwick-test.example']), /"shop\.marlwick-test\.example" is attached to the Worker "someone-else"\. Nothing was attached/);
  assert.deepEqual(fake.hostsOf(settings.workerName), []);
  await assert.rejects(publisher.attachHosts(['https://www.marlwick-test.example/']), /is not a host name/);
  await assert.rejects(publisher.attachHosts(['site-sample-site.fake-team.workers.dev']), /address of Cloudflare's own/);
  fake.refuseZone('elsewhere-test.example');
  await assert.rejects(publisher.attachHosts(['elsewhere-test.example']), /attach a host name[\s\S]*not on this account/);
});

test('with a canonical host, the other host sends every address on to the same path there, by a redirect rule in its zone, and the old path then reaches its new page', async (t) => {
  const { publisher, fake, settings, stateDir } = await liveWithRules(t);
  await publisher.makeLive(1);
  // A rule a person wrote beforehand, on another host of the zone: it stays, after ours.
  const theirs = { ref: 'shop_hours', description: 'Shop page moved', expression: 'http.host eq "shop.marlwick-test.example"', action: 'redirect', action_parameters: { from_value: { target_url: { value: 'https://marlwick-test.example/shop/' }, status_code: 302 } }, enabled: true };
  fake.addRedirectRule('marlwick-test.example', theirs);
  await assert.rejects(publisher.attachHosts(['www.marlwick-test.example', 'marlwick-test.example'], { canonical: 'other-test.example' }), /canonical host "other-test\.example" is not among/);
  const out = await publisher.attachHosts(['www.marlwick-test.example', 'marlwick-test.example'], { canonical: 'Marlwick-Test.example' });
  assert.equal(out.canonical, 'marlwick-test.example');
  assert.deepEqual(out.redirects, [{ from: 'www.marlwick-test.example', to: 'marlwick-test.example' }]);
  assert.deepEqual(fake.hostsOf(settings.workerName).sort(), ['marlwick-test.example', 'www.marlwick-test.example']);

  const rules = fake.redirectRulesOf('marlwick-test.example');
  assert.deepEqual(rules.map((r) => r.ref), ['site_host_redirect_www_marlwick_test_example', 'shop_hours']);
  assert.equal(rules[1].action_parameters.from_value.target_url.value, 'https://marlwick-test.example/shop/', 'the rule that was there is sent back as it was');

  // The www host answers 301 to the same path on the bare host, query kept, before the Worker.
  const hop = await fake.siteFetch('https://www.marlwick-test.example/services/roof-survey.html?from=card', { redirect: 'manual' });
  assert.equal(hop.status, 301);
  assert.equal(hop.headers.get('location'), 'https://marlwick-test.example/services/roof-survey.html?from=card');
  // The bare host then sends the old path on, by the site's own _redirects.
  const moved = await fake.siteFetch('https://marlwick-test.example/services/roof-survey.html', { redirect: 'manual' });
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.get('location'), '/about/');
  // Followed through, an old www address ends on its new page.
  const end = await fake.siteFetch('https://www.marlwick-test.example/services/roof-survey.html');
  assert.equal(end.status, 200);
  assert.equal((await fake.siteFetch('https://www.marlwick-test.example/news/first-post/')).status, 200);

  const data = await openRecord({ stateDir, site: settings.site }).read();
  assert.equal(data.canonicalHost, 'marlwick-test.example');
  assert.deepEqual(data.hostRedirects, [{ from: 'www.marlwick-test.example', to: 'marlwick-test.example' }]);

  // Asked again, the zone's rules are already right: they are not written again.
  const puts = () => fake.calls.filter((c) => c.method === 'PUT' && /rulesets/.test(c.path)).length;
  const before = puts();
  assert.equal(before, 1, 'the rules were written once');
  await publisher.attachHosts(['www.marlwick-test.example', 'marlwick-test.example'], { canonical: 'marlwick-test.example' });
  assert.equal(puts(), before);
  assert.equal(fake.redirectRulesOf('marlwick-test.example').length, 2);
});

test('the old site\'s hosts in another zone are sent on to the canonical host too; a rule of someone else on the same host, or a zone not on the account, stops it with nothing attached', async (t) => {
  const { publisher, fake, settings } = await liveWithRules(t);
  await publisher.makeLive(1);
  const out = await publisher.attachHosts(['marlwick-test.example', 'www.marlwick-test.example', 'oldmarlwick-test.example', 'www.oldmarlwick-test.example'], { canonical: 'marlwick-test.example' });
  assert.deepEqual(out.redirects.map((r) => r.from).sort(), ['oldmarlwick-test.example', 'www.marlwick-test.example', 'www.oldmarlwick-test.example']);
  assert.deepEqual(fake.redirectRulesOf('oldmarlwick-test.example').map((r) => r.expression).sort(), ['http.host eq "oldmarlwick-test.example"', 'http.host eq "www.oldmarlwick-test.example"']);
  const end = await fake.siteFetch('https://www.oldmarlwick-test.example/news/first-post/', { redirect: 'manual' });
  assert.equal(end.headers.get('location'), 'https://marlwick-test.example/news/first-post/');

  // Someone else's rule already answers on a host: a person decides, and nothing changes.
  fake.addRedirectRule('brookfen-test.example', { description: 'Old campaign', expression: 'http.host eq "www.brookfen-test.example"', action: 'redirect', action_parameters: { from_value: { target_url: { value: 'https://elsewhere-test.example/' }, status_code: 302 } } });
  const held = fake.hostsOf(settings.workerName).length;
  await assert.rejects(publisher.attachHosts(['brookfen-test.example', 'www.brookfen-test.example'], { canonical: 'brookfen-test.example' }), /already has a redirect rule that name www\.brookfen-test\.example \(Old campaign\)\. No rule was changed/);
  assert.equal(fake.redirectRulesOf('brookfen-test.example').length, 1);

  // A host to send on whose zone is not on the account: refused before anything is attached.
  fake.refuseZone('gone-test.example');
  await assert.rejects(publisher.attachHosts(['marlwick-test.example', 'gone-test.example'], { canonical: 'marlwick-test.example' }), /No zone of this Cloudflare account holds "gone-test\.example"[\s\S]*Nothing was attached/);
  assert.ok(!fake.hostsOf(settings.workerName).includes('gone-test.example'));
  assert.ok(fake.hostsOf(settings.workerName).length >= held);
});
