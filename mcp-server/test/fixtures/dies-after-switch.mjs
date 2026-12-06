// A server's publishing, cut at one point: it asks the stand-in of
// Cloudflare to make a version live, and the moment the answer is in, before
// anything else runs, the process is killed (SIGKILL: nothing of its own runs
// after it). Run by golive.test.js.
//
//   node dies-after-switch.mjs <data folder> <its own copy folder> <site> <version>
// with FAKE_API (the stand-in's address), FAKE_ACCOUNT, FAKE_SUBDOMAIN,
// CLOUDFLARE_API_TOKEN (made up) and SERVER_NAME (the server it plays) in the
// environment.
import { localSites } from '../../src/store.js';
import { GoLivePublisher } from '../../src/golive.js';

const [dataDir, ownDir, site, version] = process.argv.slice(2);
const { db, bucket, sites } = await localSites(dataDir);
const fetchThenDie = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`refused: ${url.hostname}`);
  const answer = await fetch(input, init);
  if ((init?.method || 'GET') === 'POST' && /\/deployments$/.test(url.pathname) && answer.ok) {
    await answer.arrayBuffer();
    process.kill(process.pid, 'SIGKILL');
    await new Promise(() => {});
  }
  return answer;
};
const publisher = new GoLivePublisher({
  sites, db, bucket, dataDir: ownDir, accountId: process.env.FAKE_ACCOUNT, subdomain: process.env.FAKE_SUBDOMAIN,
  apiBase: process.env.FAKE_API, env: { CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN }, fetch: fetchThenDie, sleep: async () => {}, name: process.env.SERVER_NAME,
});
await publisher.makeLive(site, Number(version));
console.log('not killed');
