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
// A name that can be routed: no port, no address by number, nothing local.
export const usable = (h) => typeof h === 'string' && Boolean(h) && !/^(localhost|127\.|\[)/.test(h) && !h.includes(':') && !/^\d+\.\d+\.\d+\.\d+$/.test(h);
const pair = (h) => [h, twin(h)];
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };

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
    const host = String(h).toLowerCase();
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
  for (const a of rec.host_answers || []) last.set(a.host, a);
  return [...last.values()].filter((a) => a.answer === 'confirm').flatMap((a) => pair(a.host));
}

// What our records give to each other sites: Map host -> [{ site, how }], how being "attached"
// (routed to that site), "own" (its origin's host or twin) or "confirmed" (a person said it is
// that client's).
export function hostsGiven(records, site) {
  const given = new Map();
  const give = (host, other, how) => {
    const h = String(host).toLowerCase();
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

// The hosts to route now: { want, held: [{ host, site }], waiting: [host] }. want is the site's
// own hosts and the old site's hosts a person confirmed, less any that our records give to
// another site; held are those, with the site they are given to; waiting are the old site's
// hosts nobody has answered yet.
export function hostsPlan(rec, records) {
  const given = hostsGiven(records, rec.site);
  const own = new Set(ownHosts(rec));
  const confirmed = new Set(confirmedHosts(rec));
  const want = [];
  const held = [];
  for (const host of [...new Set([...own, ...confirmed])]) {
    const mine = own.has(host) ? 'own' : 'confirmed';
    const against = (given.get(host) || []).find((g) => stands(g.how, mine));
    if (against) held.push({ host, site: against.site });
    else want.push(host);
  }
  const waiting = hostsToConfirm(rec).flatMap((q) => q.hosts).filter((h) => !confirmed.has(h) && !(rec.host_answers || []).some((a) => a.host === bare(h)));
  return { want, held, waiting };
}
