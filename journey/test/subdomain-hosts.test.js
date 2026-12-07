// A host that sits inside another client's domain, or above another client's host, or another
// client's own name written with a final dot, is held from this client, whoever confirmed it.
// Turned round from a separate review's probe of the own-hosts mend, which passed on that code
// (showing the gap). Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostsPlan, related, norm } from '../src/hosts.js';

const B = {
  site: 'client-b', origin: 'https://www.b-client-test.example/',
  hosts: { attached: ['www.b-client-test.example', 'b-client-test.example'] },
};
const confirmedBy = (host) => [{ host, answer: 'confirm', by: 's1', at: '2026-12-07T09:00:00Z', how: 'review round 1' }];

test('a host inside another live client\'s domain, confirmed by this client, is held, naming that client', () => {
  const A = {
    site: 'client-a', origin: 'https://www.a-client-test.example/',
    old_site: { read: true, hosts: ['blog.b-client-test.example', 'www.blog.b-client-test.example'], moved_hosts: [] },
    host_answers: confirmedBy('blog.b-client-test.example'),
  };
  const plan = hostsPlan(A, [A, B]);
  assert.ok(!plan.want.some((h) => h.includes('b-client-test')), JSON.stringify(plan));
  assert.deepEqual(plan.held.map((x) => [x.host, x.site]).sort(), [['blog.b-client-test.example', 'client-b'], ['www.blog.b-client-test.example', 'client-b']]);
  assert.deepEqual(plan.toProve, []);
  assert.deepEqual(plan.want.sort(), ['a-client-test.example', 'www.a-client-test.example']);
});

test('another client\'s bare domain, when that client lives on a subdomain of it, is held', () => {
  const C = { site: 'client-c', origin: 'https://shop.c-client-test.example/', hosts: { attached: ['shop.c-client-test.example', 'www.shop.c-client-test.example'] } };
  const A = {
    site: 'client-a', origin: 'https://www.a-client-test.example/',
    old_site: { read: true, hosts: ['c-client-test.example', 'www.c-client-test.example'], moved_hosts: [] },
    host_answers: confirmedBy('c-client-test.example'),
  };
  const plan = hostsPlan(A, [A, C]);
  assert.ok(!plan.want.includes('c-client-test.example') && !plan.want.includes('www.c-client-test.example'), JSON.stringify(plan));
  assert.deepEqual(plan.held.map((x) => x.site), ['client-c', 'client-c']);
});

test('another client\'s own domain written with a final dot, confirmed by this client, is held', () => {
  const A = {
    site: 'client-a', origin: 'https://www.a-client-test.example/',
    old_site: { read: true, hosts: ['b-client-test.example.', 'www.b-client-test.example.'], moved_hosts: [] },
    host_answers: confirmedBy('b-client-test.example.'),
  };
  const plan = hostsPlan(A, [A, B]);
  assert.ok(!plan.want.some((h) => h.includes('b-client-test')), JSON.stringify(plan));
  assert.deepEqual(plan.held.map((x) => [x.host, x.site]).sort(), [['b-client-test.example', 'client-b'], ['www.b-client-test.example', 'client-b']]);
});

test('names that only share a suffix, or a parent with a third party, are not related', () => {
  assert.equal(related('shop.a-test.example', 'shop.b-test.example'), false);
  assert.equal(related('xb-test.example', 'b-test.example'), false, 'a longer label is not inside');
  assert.equal(related('a.agency-test.example', 'b.agency-test.example'), false, 'two clients on two subdomains of one domain');
  assert.equal(related('www.b-test.example.', 'B-TEST.example'), true);
  assert.equal(related('deep.blog.b-test.example', 'www.b-test.example'), true);
  assert.equal(norm(' WWW.X-Test.Example.. '), 'www.x-test.example');
  // And the old site's own unrelated hosts still go through, to be proved.
  const A = {
    site: 'client-a', origin: 'https://www.a-client-test.example/',
    old_site: { read: true, hosts: ['a-old-test.example'], moved_hosts: [] },
    host_answers: confirmedBy('a-old-test.example'),
  };
  assert.deepEqual(hostsPlan(A, [A, B]).toProve, ['a-old-test.example']);
});
