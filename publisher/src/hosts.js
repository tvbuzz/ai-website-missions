// The host names a live site answers on, and which one is its own.
//
// A site carried from an old one is reached at both its bare name and its "www" name, and
// often at the old site's names too. Every one of them reaches the site's Worker (a Custom
// Domain each), so that an old address on any of them still gets its redirect. One of them is
// canonical: the one the site's pages name as their own address. Every other one answers each
// request with a permanent redirect to the same path on the canonical host, which then sends
// an old path on to its new page by the site's own _redirects. So search engines see one site,
// at one host, and no old link breaks.
//
// The redirect from host to host is a zone's redirect rule ("Single Redirects"), not a line of
// _redirects: that file matches paths only, and Cloudflare's pages say a redirect rule runs
// before the request reaches the Worker. Written from Cloudflare's pages on redirect rules
// ("Redirect a subdomain to the apex domain": an expression on the host, a target of
// concat("https://", <host>, http.request.uri.path), status 301) and on the Rulesets API.
//
// A rule this module writes is known by its ref, which names the host it sends on. Rules of the
// zone that are not this module's are sent back as they were read, in their order, after ours.

export const RULE_REF_PREFIX = 'site_host_redirect_';

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// A rule's ref is letters, digits and underscores here, whatever the host.
export const refFor = (host) => `${RULE_REF_PREFIX}${host.replace(/[^a-z0-9]/g, '_')}`;

export function checkHost(host) {
  if (!HOST.test(host)) throw new Error(`"${host}" is not a host name: write it as www.example.com, with no scheme and no path`);
  if (host.endsWith('.workers.dev')) throw new Error(`"${host}" is an address of Cloudflare's own, and is not attached`);
  return host;
}

// hosts: every host name the site should answer on. canonical: the one that is its own (one of
// them), or none, for a site whose hosts all serve it as they are. Answers the plan:
// { hosts, canonical, redirects: [{ from, to }] }, each name in small letters, each once.
export function planHosts(hosts, { canonical = null } = {}) {
  const wanted = [...new Set((hosts ?? []).map((h) => String(h).trim().toLowerCase()))];
  if (!wanted.length) throw new Error('attachHosts needs at least one host name');
  for (const host of wanted) checkHost(host);
  if (canonical == null) return { hosts: wanted, canonical: null, redirects: [] };
  const own = String(canonical).trim().toLowerCase();
  if (!wanted.includes(own)) throw new Error(`The canonical host "${own}" is not among the host names to attach (${wanted.join(', ')})`);
  return { hosts: wanted, canonical: own, redirects: wanted.filter((h) => h !== own).map((from) => ({ from, to: own })) };
}

// The redirect rule that sends every request on one host to the same path on another, with its
// query, permanently.
export function redirectRule({ from, to }, site) {
  return {
    ref: refFor(from),
    description: `Site "${site}": every address on ${from} is permanently at ${to}`,
    expression: `http.host eq "${from}"`,
    action: 'redirect',
    action_parameters: {
      from_value: {
        target_url: { expression: `concat("https://${to}", http.request.uri.path)` },
        status_code: 301,
        preserve_query_string: true,
      },
    },
    enabled: true,
  };
}

// A rule as read, cut to what a PUT takes back: the fields a person or a tool sets, and its id
// so that Cloudflare keeps it as the same rule.
const FIELDS = ['id', 'ref', 'description', 'expression', 'action', 'action_parameters', 'enabled', 'logging'];
const asSent = (rule) => Object.fromEntries(FIELDS.filter((k) => rule?.[k] !== undefined).map((k) => [k, rule[k]]));

// The zone's rules once ours are in: ours for these hosts first, then every rule that was there,
// bar an earlier rule of ours for the same host. Another rule that already answers on one of
// these hosts (not ours, and naming it) is refused: a person decides between the two.
export function withOurRules(existing, ours) {
  const refs = new Set(ours.map((r) => r.ref));
  const hosts = ours.map((r) => /"([^"]+)"/.exec(r.expression)[1]);
  const theirs = (existing ?? []).filter((r) => !refs.has(r?.ref));
  const clash = theirs.filter((r) => !String(r?.ref ?? '').startsWith(RULE_REF_PREFIX) && hosts.some((h) => String(r?.expression ?? '').includes(`"${h}"`)));
  if (clash.length) {
    throw new Error(`The zone already has ${clash.length === 1 ? 'a redirect rule' : `${clash.length} redirect rules`} that name ${hosts.filter((h) => clash.some((r) => String(r.expression).includes(`"${h}"`))).join(', ')} (${clash.map((r) => r.description || r.ref || r.id).join('; ')}). No rule was changed: a person decides which one stays`);
  }
  return [...ours, ...theirs.map(asSent)];
}

// Whether the zone's rules already hold ours, word for word.
export function holdsOurRules(existing, ours) {
  return ours.every((rule) => (existing ?? []).some((r) => r?.ref === rule.ref && r.expression === rule.expression && JSON.stringify(r.action_parameters) === JSON.stringify(rule.action_parameters) && r.enabled !== false));
}
