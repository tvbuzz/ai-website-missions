// Both host names reach the site's Worker, so that an old address on either
// one still gets its redirect. The fake plays Custom Domains and the rules of
// _redirects as Cloudflare's pages describe them. Every name is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setUp, siteCopy } from './helpers.js';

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
