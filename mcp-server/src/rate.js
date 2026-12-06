// Counts per caller over a minute, with a bounded memory of callers.
//
// A caller with no sign-in is known by its address only. An IPv6 address is
// counted by its first 64 bits, the part a single line or household is handed
// out: the rest a caller can pick at will, and every pick would otherwise be
// a caller of its own. Behind a proxy every caller has the proxy's address;
// the hosted form has to take the caller's own from the proxy (see the
// read-me, "For the hosted form").
import net from 'node:net';

export function callerOf(address) {
  let a = String(address || '');
  if (a.startsWith('::ffff:') && net.isIPv4(a.slice(7))) a = a.slice(7);
  if (!net.isIPv6(a)) return a || 'unknown';
  // Written out in full, then the first four groups.
  const [head, tail = ''] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// perMinute: how many a caller may have in one minute. most: how many callers
// are remembered; past that, the minute's newcomers share one count, so that
// many addresses cannot grow this memory either.
export function perMinute(limit, { most = 10000, now = () => Date.now() } = {}) {
  const seen = new Map();
  let started = now();
  const tick = () => { if (now() - started >= 60000) { seen.clear(); started = now(); } };
  return {
    // Counts one for the caller and says whether that is past the limit.
    over(caller) {
      tick();
      let key = caller;
      if (!seen.has(key) && seen.size >= most) key = '(more callers)';
      const n = (seen.get(key) || 0) + 1;
      seen.set(key, n);
      return n > limit;
    },
    // How long until the counts start again, in whole seconds.
    wait: () => Math.max(1, Math.ceil((60000 - (now() - started)) / 1000)),
  };
}
