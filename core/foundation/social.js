// The company's pages on social networks, linked from the footer of every page.
//
// The schema data already names the company's own pages elsewhere (the organisation's sameAs:
// the settings' organization.same_as, then the brief's company.profiles). Each of those that is a
// page on a social network is also a link in the footer, so a visitor finds it and the two never
// differ: the footer's links are read from the same list, never typed apart. A page elsewhere that
// is not on a social network, such as an entry in a register, stays in the schema data alone.
//
// A client who asked for something no site here can have, a live feed from a social network, may
// choose a link to their page on that network in its place (the review's "What we can't build").
// The brief keeps that choice (approval.cannot_build). The link is then made from the address of
// that page among the same list; where the list has none, the build says so by name, as a link
// with no address would lead nowhere, and the approval promised one.

// Each network, by the hosts its pages live on, and by the words a client uses for it.
export const NETWORKS = [
  { id: 'instagram', label: 'Instagram', hosts: ['instagram.com'], words: /\b(?:instagram|insta)\b/i },
  { id: 'facebook', label: 'Facebook', hosts: ['facebook.com', 'fb.com'], words: /\bfacebook\b/i },
  { id: 'linkedin', label: 'LinkedIn', hosts: ['linkedin.com'], words: /\blinked\s?in\b/i },
  { id: 'x', label: 'X', hosts: ['x.com', 'twitter.com'], words: /\btwitter\b|\bx\s*\(twitter\)/i },
  { id: 'tiktok', label: 'TikTok', hosts: ['tiktok.com'], words: /\btik\s?tok\b/i },
  { id: 'youtube', label: 'YouTube', hosts: ['youtube.com'], words: /\byoutube\b/i },
  { id: 'pinterest', label: 'Pinterest', hosts: ['pinterest.com', 'pinterest.co.uk'], words: /\bpinterest\b/i },
  { id: 'threads', label: 'Threads', hosts: ['threads.net', 'threads.com'], words: /\bthreads\b/i },
  { id: 'bluesky', label: 'Bluesky', hosts: ['bsky.app'], words: /\bbluesky\b/i },
  { id: 'mastodon', label: 'Mastodon', hosts: ['mastodon.social'], words: /\bmastodon\b/i },
];

// The network a page's address is on, or null. Only a page of one account counts: the network's
// own home page ("https://www.instagram.com/") names nobody, and is no link to the company.
export function networkOf(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, '');
  const n = NETWORKS.find((x) => x.hosts.includes(host));
  if (!n) return null;
  if (u.pathname.replace(/\/+$/, '') === '') return null;
  return n;
}

// The footer's links, in the order of the list they come from, one a network: the first page
// on a network is the company's page there.
export function socialLinks(sameAs) {
  const out = [];
  for (const url of sameAs || []) {
    const n = networkOf(url);
    if (n && !out.some((x) => x.id === n.id)) out.push({ id: n.id, label: n.label, url });
  }
  return out;
}

// The networks the decision-maker chose a link to, in place of a feed we can't build.
export function chosenNetworks(brief) {
  const out = [];
  for (const c of brief?.approval?.cannot_build || []) {
    if (c.kind !== 'social_feed' || c.choice !== 'link') continue;
    const n = NETWORKS.find((x) => x.words.test(String(c.text)));
    out.push({ network: n ?? null, text: c.text, by: c.by, round: c.round });
  }
  return out;
}

// What the build says where a chosen link has no address to lead to.
export function chosenWithoutAddress(brief, links) {
  return chosenNetworks(brief).filter((c) => !c.network || !links.some((l) => l.id === c.network.id)).map((c) => (c.network
    ? `the decision-maker (${c.by}) chose, at review round ${c.round}, a link to the company's ${c.network.label} page in place of "${c.text}", and no ${c.network.label} address is among the company's pages elsewhere, so the footer has no such link. Add the address the company gave to the brief (company.profiles) or to site.json (organization.same_as): the footer links to it, and the schema data names it`
    : `the decision-maker (${c.by}) chose, at review round ${c.round}, a link to the company's page in place of "${c.text}", and its words name no network this build knows, so the footer has no such link. Add the link by hand, and the address to site.json (organization.same_as)`));
}
