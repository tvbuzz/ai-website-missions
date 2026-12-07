// The addresses a feed's host leads to, asked of a DNS-over-HTTPS resolver
// with nothing but fetch, so that the check runs in a Worker as on this
// machine. A Worker has no resolver of its own to ask, and the pickup does not
// rest on the hosting keeping a fetch out of private networks: before each
// hop is fetched, its name is looked up here, and feed-fetch.js refuses it if
// any address it leads to is not a public one (feed-ip.js).
//
// It fails closed: a resolver that does not answer, answers something that
// cannot be read, or says the name has no address, is a refusal, never a pass.
//
// What it cannot close: the fetch that follows looks the name up again, on
// the platform's own resolver. A name whose owner answers a public address to
// this look and a private one a moment later (DNS rebinding) passes this check.
// There the hosting's own refusal of private networks is the second layer.

export const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const MOST_BYTES = 64 * 1024;
const LOOKUP_SECONDS = 10; // a lookup asked with no signal of the fetch's own stops after this
const A = 1;
const AAAA = 28;

export class LookupError extends Error {}

// The answer, read to MOST_BYTES and no further, and given up on at once when the signal
// says the fetch's time is over: a resolver that sends slowly keeps nothing running after.
async function boundedJson(response, signal) {
  const reader = response.body?.getReader();
  if (!reader) throw new LookupError('the resolver sent nothing');
  const stopped = new Promise((_, reject) => {
    if (!signal) return;
    const stop = () => { reader.cancel().catch(() => {}); reject(new LookupError('the lookup took too long')); };
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
  });
  stopped.catch(() => {});
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await Promise.race([reader.read(), stopped]);
    if (done) break;
    size += value.byteLength;
    if (size > MOST_BYTES) { try { await reader.cancel(); } catch { /* gone */ } throw new LookupError('the resolver\'s answer is too long'); }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new LookupError('the resolver\'s answer cannot be read'); }
}

// A resolver for feed-fetch.js: (host, { signal }) => Promise<string[]> of every A and
// AAAA address the name leads to. An empty list means no address.
export function dohResolver(fetch = globalThis.fetch, { url = DOH_URL } = {}) {
  return async (host, { signal = AbortSignal.timeout(LOOKUP_SECONDS * 1000) } = {}) => {
    const name = String(host).toLowerCase().replace(/^\[|\]$/g, '');
    const ask = async (type) => {
      let response;
      try {
        response = await fetch(`${url}?name=${encodeURIComponent(name)}&type=${type}`, { method: 'GET', headers: { accept: 'application/dns-json' }, redirect: 'manual', ...(signal ? { signal } : {}) });
      } catch (e) {
        throw new LookupError(`the resolver could not be reached (${String(e?.message || e).slice(0, 100)})`);
      }
      if (response.status !== 200) {
        try { await response.body?.cancel(); } catch { /* nothing to cancel */ }
        throw new LookupError(`the resolver answered ${response.status}`);
      }
      const answer = await boundedJson(response, signal);
      // 0: the name is there; 3: no such name. Any other is a failure to look.
      if (answer?.Status === 3) return [];
      if (answer?.Status !== 0) throw new LookupError(`the resolver could not look the name up (status ${String(answer?.Status).slice(0, 10)})`);
      const records = Array.isArray(answer.Answer) ? answer.Answer : [];
      return records.filter((r) => r && (r.type === A || r.type === AAAA)).map((r) => String(r.data ?? ''));
    };
    const [v4, v6] = await Promise.all([ask('A'), ask('AAAA')]);
    return [...v4, ...v6];
  };
}
