// The Worker: sign-up and payment. Never deployed.
import { handle, tick } from './app.js';

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      // Never a stack trace or a customer's detail to a browser.
      console.log(JSON.stringify({ signup: { crashed: error?.name || 'error', message: String(error?.message || '').slice(0, 200) } }));
      return new Response('Something went wrong on our side. Nothing was charged by this page.', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
  },
  // Awaited, so the runtime keeps the Worker alive until the round is done.
  async scheduled(controller, env) {
    await tick(env);
  },
};
