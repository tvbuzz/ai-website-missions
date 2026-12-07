// Which addresses a feed may never be fetched from. Every address a feed's
// host leads to, on every hop, is judged here (feed-fetch.js), and so is a
// host written as a number in the address itself, in whatever form.
//
// A number is read the way the resolvers and the address parsers of the web
// read one, odd forms included: an IPv4 address of one to four parts, each
// decimal, octal (a leading 0) or hex (0x); an IPv6 address with "::", an
// IPv4 tail, brackets or a zone ("%eth0").
//
// The rule is a short list of what may be fetched, not a list of what may not:
//   IPv4: any address but those in BLOCKED_V4 below;
//   IPv6: global unicast (2000::/3) only, less the blocks in it that are no
//         one's public address; where an IPv6 address carries an IPv4 one
//         (6to4), that one is judged too. Everything outside 2000::/3 is
//         refused: loopback, unspecified, IPv4-mapped, -compatible and
//         -translated, NAT64, unique local, link-local, site-local, multicast.
// Anything that cannot be read as an address is refused.

// [first address as a number, prefix length, what it is]
const BLOCKED_V4 = [
  ['0.0.0.0', 8, 'this network'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'shared (carrier-grade NAT); a cloud\'s metadata service lives here too'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local; cloud metadata services'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'protocol assignments; a cloud\'s metadata service lives here too'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, '6to4 relay'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'benchmarking'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved and broadcast'],
  ['168.63.129.16', 32, 'a cloud\'s host service, at a public-looking address'],
].map(([a, bits, why]) => ({ base: v4Number(a), bits, why }));

function v4Number(dotted) {
  return dotted.split('.').reduce((n, p) => n * 256 + Number(p), 0);
}

// One part of an IPv4 address as the classic parsers read it.
function v4Part(p) {
  if (/^0[xX][0-9a-fA-F]*$/.test(p)) return p.length === 2 ? 0 : parseInt(p.slice(2), 16);
  if (/^0[0-7]+$/.test(p)) return parseInt(p, 8);
  if (/^(0|[1-9][0-9]*)$/.test(p)) return Number(p);
  return NaN;
}

// An IPv4 address in any form, as a number from 0 to 2^32-1, or null.
export function parseV4(text) {
  const s = String(text).replace(/\.$/, '');
  if (!s || s.length > 64) return null;
  const parts = s.split('.');
  if (parts.length > 4 || parts.some((p) => p === '')) return null;
  const nums = parts.map(v4Part);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const last = nums.pop();
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return null;
  return nums.reduce((acc, n, k) => acc + n * 256 ** (3 - k), 0) + last;
}

// An IPv6 address as eight 16-bit words, or null.
export function parseV6(text) {
  let s = String(text).trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  s = s.replace(/%.*$/, ''); // a zone names an interface, not an address
  if (!s.includes(':') || s.length > 64 || !/^[0-9a-fA-F:.]+$/.test(s)) return null;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const words = (part) => {
    if (part === '') return [];
    const out = [];
    const pieces = part.split(':');
    for (const [k, p] of pieces.entries()) {
      if (p.includes('.')) {
        if (k !== pieces.length - 1 || !/^\d{1,3}(\.\d{1,3}){3}$/.test(p)) return null;
        const n = p.split('.').map(Number);
        if (n.some((x) => x > 255)) return null;
        out.push(n[0] * 256 + n[1], n[2] * 256 + n[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(p)) return null;
        out.push(parseInt(p, 16));
      }
    }
    return out;
  };
  const head = words(halves[0]);
  const tail = halves.length === 2 ? words(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - tail.length;
  if (fill < 1) return null;
  return [...head, ...new Array(fill).fill(0), ...tail];
}

function v4Blocked(n) {
  return BLOCKED_V4.some(({ base, bits }) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
}

function v6Blocked(w) {
  // Global unicast only.
  if ((w[0] & 0xe000) !== 0x2000) return true;
  if (w[0] === 0x2001 && w[1] < 0x0200) return true;            // 2001::/23: Teredo, benchmarking, ORCHID and the like
  if (w[0] === 0x2001 && w[1] === 0x0db8) return true;          // documentation
  if (w[0] === 0x3fff && w[1] < 0x1000) return true;            // documentation (3fff::/20)
  if (w[0] === 0x2002) return v4Blocked(w[1] * 65536 + w[2]);   // 6to4: the IPv4 address it carries
  return false;
}

// Is this address one no feed may be fetched from? true for anything that
// is not an address, or not a public one.
export function blockedAddress(ip) {
  const s = String(ip ?? '').trim();
  if (!s) return true;
  const v6 = parseV6(s);
  if (v6) return v6Blocked(v6);
  const v4 = parseV4(s);
  if (v4 !== null) return v4Blocked(v4);
  return true;
}

// Is this host, as it stands in an address, written as a number in any form?
export function hostIsNumber(host) {
  const h = String(host ?? '').trim();
  return parseV6(h) !== null || parseV4(h) !== null;
}
