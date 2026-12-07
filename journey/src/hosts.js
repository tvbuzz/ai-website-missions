// Which host names a client's live site may be routed on, and which it may not.
//
// A site answers on its own host (the host of its origin, which the studio's words name) and
// that host's twin, with or without "www.". Those are routed at go-live with nobody asked.
//
// An old site's hosts are another matter. They come from the client's brief (the address they
// typed as their current site) and from wherever that address redirected (another domain, which
// may be anybody's). Routing a host to a site takes it: the host then shows that site, and its
// real owner's site can no longer have it. So an old site's host is routed only after a person
// has said it is the client's own: the decision-maker, on the review screen (a fact to confirm
// or drop), or the team, in the go-live record (confirmHosts on the conductor).
//
// And whatever anyone confirmed, a host that our own records give to another site is never
// routed to this one: a host routed to another client's site, another client's own host (their
// origin and its twin), or, against a confirmation here, one a person confirmed for another
// client. Such a host is held, with the other site named, for a person to settle.

export const HOST_FACT_PREFIX = 'old-site-host-';

export const twin = (h) => (h.startsWith('www.') ? h.slice(4) : `www.${h}`);
export const bare = (h) => (h.startsWith('www.') ? h.slice(4) : h);
// A host name as it is compared: lower-case, with no final dot (a URL keeps one: "x.example." is
// the same name as "x.example").
export const norm = (h) => String(h ?? '').trim().toLowerCase().replace(/\.+$/, '');
// Whether two names are one domain, or one sits inside the other (blog.x.example in x.example),
// twins taken as one: a name inside another client's domain is in their zone, and a domain above
// another client's host holds that host's zone, so neither is routed to anyone else.
export function related(a, b) {
  const x = bare(norm(a));
  const y = bare(norm(b));
  return Boolean(x && y) && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`));
}
// A name that can be routed: no port, no address by number, nothing local.
export const usable = (h) => typeof h === 'string' && Boolean(h) && !/^(localhost|127\.|\[)/.test(h) && !h.includes(':') && !/^\d+\.\d+\.\d+\.\d+$/.test(h);
const pair = (h) => [h, twin(h)];
const hostOf = (u) => { try { return norm(new URL(u).hostname); } catch { return null; } };

// The site's own hosts: its origin's host and that host's twin.
export function ownHosts(rec) {
  const h = rec.origin ? hostOf(rec.origin) : null;
  return usable(h) ? pair(h) : [];
}

// The old site's hosts that wait for a person, one question for each name and its twin: the
// hosts of the address the client gave, and those its home page redirected to, less the site's
// own. Answers [{ id, host, hosts }], id being the fact's id on the review screen.
export function hostsToConfirm(rec, oldSite = rec.old_site) {
  if (!oldSite?.read) return [];
  const own = new Set(ownHosts(rec));
  const names = new Map();
  for (const h of [...(oldSite.hosts || []), ...(oldSite.moved_hosts || [])]) {
    const host = norm(h);
    if (!usable(host) || own.has(host)) continue;
    const b = bare(host);
    if (!names.has(b)) names.set(b, pair(b));
  }
  return [...names].map(([host, hosts]) => ({ id: factId(host), host, hosts }));
}

// A fact's id from its host alone, so that the same host is the same question in every round.
// Lower-case letters, digits and hyphens, as site.json's ids are; cut, with a short digest of
// the whole name, where the name is long.
export function factId(host) {
  const slug = host.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  let h = 0;
  for (const c of host) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  return `${HOST_FACT_PREFIX}${slug.slice(0, 40)}-${h.toString(36)}`;
}

// The entry in site.json's list of what is unconfirmed that asks the decision-maker. Its words
// are the question as the review screen shows it: a sentence no page says, so that it marks no
// page of a draft, and, dropped, holds back no build.
export function hostFact({ id, host }, source) {
  return {
    id,
    words: [`${host} and www.${host} are our own web address, and may lead to the new site`],
    ...(source ? { source } : {}),
    note: 'Asked of the decision-maker before the old site\'s address is routed to the new site. Confirmed, the site answers on both names at go-live; dropped, neither is routed. The journey takes this entry out once it is answered.',
  };
}

// The hosts a person said are this client's own: from the review's answers and the team's.
// The newest answer for a host wins.
export function confirmedHosts(rec) {
  const last = new Map();
  for (const a of rec.host_answers || []) last.set(norm(a.host), { ...a, host: norm(a.host) });
  return [...last.values()].filter((a) => a.answer === 'confirm').flatMap((a) => pair(a.host));
}

// What our records give to each other sites: Map host -> [{ site, how }], how being "attached"
// (routed to that site), "own" (its origin's host or twin) or "confirmed" (a person said it is
// that client's).
export function hostsGiven(records, site) {
  const given = new Map();
  const give = (host, other, how) => {
    const h = norm(host);
    if (!given.has(h)) given.set(h, []);
    if (!given.get(h).some((g) => g.site === other && g.how === how)) given.get(h).push({ site: other, how });
  };
  for (const r of records) {
    if (!r || r.site === site) continue;
    for (const h of r.hosts?.attached || []) give(h, r.site, 'attached');
    for (const h of ownHosts(r)) give(h, r.site, 'own');
    for (const h of confirmedHosts(r)) give(h, r.site, 'confirmed');
  }
  return given;
}

// Whether another site's claim on a host stands against this site's: a host routed to another
// site is that site's; another client's own host is theirs, against anyone; a host a person
// confirmed for another client stands against a confirmation here, not against a host that is
// this site's own. Two equal claims hold the host back from both, for a person to settle.
const RANK = { attached: 3, own: 2, confirmed: 1 };
const stands = (theirs, mine) => RANK[theirs] >= RANK[mine];

// The hosts to route now: { want, held: [{ host, site }], waiting: [host], toProve: [host] }.
// want is the site's own hosts and the old site's hosts a person confirmed, less any that our
// records give to another site, or that sit inside or above a host they give to another site
// (related, after lower-casing and dropping a final dot); held are those, with the site they are given to; waiting are the
// old site's hosts nobody has answered yet; toProve are the confirmed hosts of want (bare, one for
// a host and its twin), which the conductor routes only once their proof record is found.
export function hostsPlan(rec, records) {
  const given = hostsGiven(records, rec.site);
  const own = new Set(ownHosts(rec));
  const confirmed = new Set(confirmedHosts(rec));
  const want = [];
  const held = [];
  for (const host of [...new Set([...own, ...confirmed])]) {
    const mine = own.has(host) ? 'own' : 'confirmed';
    // Another site's claim on this very name, or on a name inside or above it.
    const against = [...given].filter(([g]) => related(host, g)).flatMap(([, list]) => list).find((g) => stands(g.how, mine));
    if (against) held.push({ host, site: against.site });
    else want.push(host);
  }
  const waiting = hostsToConfirm(rec).flatMap((q) => q.hosts).filter((h) => !confirmed.has(h) && !(rec.host_answers || []).some((a) => norm(a.host) === bare(h)));
  // The hosts of want that are not the site's own: each is routed only once its proof record is
  // found (checkProof below), one record for a host and its twin.
  const toProve = [...new Set(want.filter((h) => !own.has(h)).map(bare))];
  return { want, held, waiting, toProve };
}

// ---- Proof that an old site's address is the client's own -----------------------------------
//
// A person's word that an address is the client's is a claim. A domain can sit on our Cloudflare
// account with no record of ours naming it (a zone added before its client signed up, say), and
// then nothing above stands against one client confirming it as theirs. So an address beyond the
// site's own is routed only once the client has proved they control it: they add a TXT record at
// their domain's DNS, under a name we give, holding a value that is this site's alone, and the
// conductor finds it there before it asks site control to route the address. Whoever can add a
// record at a domain's DNS controls that domain; nobody else can. The record for a host covers the
// host and its twin with or without "www.".
//
// The value is a random token kept on the client's record (host_proof_token), made once. It is no
// secret: it is seen by anyone who looks at the client's DNS. What it proves is that whoever wrote
// it there could write at that domain, and that it was written for this site, as no other site's
// token is the same.

export const PROOF_LABEL = '_site-proof';
export const PROOF_PREFIX = 'site-proof=';
export const TOKEN = /^[a-f0-9]{32}$/;

// The record the client adds for a host: { type, name, value }. name is the whole name; at most
// DNS providers the client types only the label, the part before their domain.
export function proofRecord(host, token) {
  if (!TOKEN.test(token || '')) throw new Error('A proof record needs the site\'s token: 32 hex digits');
  const b = bare(norm(host));
  return { type: 'TXT', name: `${PROOF_LABEL}.${b}`, label: PROOF_LABEL, value: `${PROOF_PREFIX}${token}` };
}

// What the client is asked, in plain words: one step, said once, with what to add and where.
export function proofAsk(hosts, token) {
  const names = [...new Set(hosts.map((h) => bare(norm(h))))];
  const one = names.length === 1;
  const lines = [
    `So that ${names.join(' and ')} can lead to your new site, we first check that ${one ? 'it is' : 'they are'} yours. That way nobody can take a web address that isn't theirs.`,
    `One step: ask whoever looks after your domain (often the company you bought it from, or your IT person) to add ${one ? 'this record' : 'these records'} to its DNS settings:`,
    ...names.map((h) => {
      const r = proofRecord(h, token);
      return [`  For ${h}:`, `    Type: TXT`, `    Name: ${r.label}   (if they ask for the whole name: ${r.name})`, `    Value: ${r.value}`].join('\n');
    }),
    `That is all. We look for it ourselves, and once we find it, ${names.map((h) => `${h} and www.${h}`).join(', and ')} lead to your new site. The record can stay in place. If we already look after your domain's settings for you, tell us, and we will add it with you.`,
  ];
  return lines.join('\n\n');
}

// Whether the proof record for a host is there: { proven, problem }. resolveTxt is node's
// dns.promises.resolveTxt in shape: a name in, a list of records out, each a list of strings
// that join into its value. A name with no such record is "not there yet", no problem; a lookup
// that fails otherwise (no answer in time, a server that failed) is a problem, and the host waits
// for the next look. Only an exact value counts: the prefix, then this site's token.
export async function checkProof(host, token, resolveTxt, { timeoutMs = 5000 } = {}) {
  const { name, value } = proofRecord(host, token);
  let timer;
  try {
    const found = await Promise.race([
      Promise.resolve().then(() => resolveTxt(name)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('no answer in time'), { code: 'ETIMEOUT' })), timeoutMs); timer.unref?.(); }),
    ]);
    const values = (Array.isArray(found) ? found : []).map((r) => (Array.isArray(r) ? r.join('') : String(r)).trim());
    return { proven: values.includes(value) };
  } catch (error) {
    if (['ENOTFOUND', 'ENODATA', 'NXDOMAIN'].includes(error?.code)) return { proven: false };
    return { proven: false, problem: `the record at ${name} could not be looked up: ${String(error?.code || error?.message || error).slice(0, 200)}` };
  } finally { clearTimeout(timer); }
}
