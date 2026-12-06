// The runner's own door, in the container: the front's wake comes here.
//
//   POST /_internal/inbox/run   with "authorization: Bearer <INTERNAL_SECRET>"
//
// It answers 202 at once and runs every job that is due, one run at a time:
// a wake that comes during a run is not lost, it makes one more run after it.
// A timer runs it too, every few minutes, for jobs that wait for a retry.
//
// Site control's server takes it in as one more route (its server.js); here it
// is a function of (request) -> Response, and needs no server of its own.
import { WAKE_PATH } from './worker.js';
import { same } from './sign.js';

export function createWakeHandler({ runner, secret, log = () => {} }) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('The runner needs the internal secret (32 characters or more)');
  let running = null;
  let again = false;
  const run = () => {
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do {
          again = false;
          try { await runner.runDue(); } catch (e) { log(`inbox: the run stopped: ${e?.message || e}`); }
        } while (again);
      } finally { running = null; }
    })();
    return running;
  };
  const handle = async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== WAKE_PATH) return null;
    if (request.method !== 'POST' || !same(request.headers.get('authorization') || '', `Bearer ${secret}`)) return new Response('Not found', { status: 404 });
    run();
    return new Response(null, { status: 202 });
  };
  return { handle, run, idle: () => running ?? Promise.resolve() };
}
