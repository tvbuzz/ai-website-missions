// The inbox's part of a Worker: the door (receive.js) on its routes, and a
// timer that wakes the runner in case a wake was lost.
//
// Site control's front Worker (front/front.js on its branch) takes it in as
// one more route, before it passes a request on to its container:
//
//   if (isInboxPath(url.pathname)) return inboxFetch(request, env, ctx, { toRunner });
//
// and its scheduled() calls inboxScheduled. toRunner is how the front reaches
// the container: the same as its toServer. The runner's own door in the
// container (server.js) takes a wake only with env.INTERNAL_SECRET, which only
// the front has.
//
// The bindings it needs: env.DB (D1), env.FILES (R2), env.INBOX_MASTER_SECRET,
// env.INTERNAL_SECRET. This file imports nothing of Cloudflare's, so the tests
// run it with stand-ins for each.
import { handleInbox, isInboxPath } from './receive.js';
import { nextDue } from './queue.js';
import { pickUpFeeds } from './feed-pickup.js';

export { isInboxPath };
export const WAKE_PATH = '/_internal/inbox/run';

export function wakeRequest(env, base = 'https://container.internal') {
  return new Request(new URL(WAKE_PATH, base), { method: 'POST', headers: { authorization: `Bearer ${env.INTERNAL_SECRET}` } });
}

export function inboxFetch(request, env, ctx, { toRunner, now } = {}) {
  const wake = () => {
    // The answer to Yomli does not wait for the runner; a wake that fails is
    // caught by the timer.
    const sent = Promise.resolve().then(() => toRunner(wakeRequest(env))).then((r) => r.body?.cancel?.(), () => {});
    ctx.waitUntil(sent);
  };
  return handleInbox(request, env, { wake, ...(now ? { now } : {}) });
}

// The timer wakes the container only when a job is due: a container that is
// woken is billed while it is awake, so a timer that woke it every few
// minutes would keep it awake all month.
//
// Before that, the feeds that are due are read (feed-pickup.js): an article a
// feed brings becomes a job like a hand-over, due at once, so the same run
// wakes the runner for it. A pickup that fails leaves the inbox's own work as
// it was. fetch is the Worker's own; the tests pass a stand-in. Each feed's
// name, and each redirect's, is looked up over https through that same fetch
// before it is fetched, and refused if it leads to a private address
// (feed-fetch.js, feed-dns.js): the hosting's own block is not relied on.
export function inboxScheduled(event, env, ctx, { toRunner, now = () => Date.now(), fetch = globalThis.fetch, log = () => {} }) {
  ctx.waitUntil((async () => {
    try { await pickUpFeeds(env, { now, fetch, log }); } catch (e) { log(`feeds: the pickup stopped: ${String(e?.message || e).slice(0, 300)}`); }
    const due = await nextDue(env.DB);
    if (due === null || due > Math.floor(now() / 1000)) return;
    const r = await toRunner(wakeRequest(env));
    await r?.body?.cancel?.();
  })().catch(() => {}));
}
