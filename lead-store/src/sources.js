// What brought each lead, in words a client reads, and the leads of a time counted by it.
//
// A lead carries what its visitor's browser sent along with the form, where the site's rules
// let it keep any (lead-handler.js in the core says when): the five campaign tags of the link
// that brought the visitor, the page of this site they first landed on, and the site whose link
// they followed there (its host alone, never its address). With them it carries a word for
// whether any of that could be kept at all (source_basis):
//
//   recorded   the visitor said yes in the site's consent gate, or the site's settings say that
//              it serves only places with no consent rule and the visitor did not say no
//   withheld   the visitor said no, or their browser sends Global Privacy Control, or the site
//              waits for a yes and had none: nothing of the visit was kept, only the form
//   off        the site keeps nothing of a visit with its forms (a site with no consent gate)
//   (empty)    a lead kept before the store knew of this word
//
// The page the form was sent from and the offer asked for are part of the enquiry itself, and
// are kept with every lead whatever the word says.
//
// Pure functions, with no database: the store's own route, the go-live module's command and
// site control all read leads through SiteLeads (site-leads.js), which binds the site into its
// statement, and give their rows the form below.

export const BASES = ['recorded', 'withheld', 'off'];

// Known hosts, by the kind of place a visitor came from. A host matches a name when it is that
// name or ends in "." and that name. A site of none of these is "a link from another site".
const KINDS = [
  ['AI assistant', ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'gemini.google.com', 'claude.ai', 'copilot.microsoft.com', 'you.com']],
  ['Search', ['google.com', 'google.co.uk', 'google.de', 'google.fr', 'google.ca', 'google.com.au', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'ecosia.org', 'search.brave.com', 'yandex.com', 'baidu.com', 'startpage.com', 'qwant.com']],
  ['Social', ['linkedin.com', 'lnkd.in', 'facebook.com', 'fb.com', 'instagram.com', 't.co', 'x.com', 'twitter.com', 'youtube.com', 'reddit.com', 'threads.net', 'bsky.app', 'mastodon.social', 'pinterest.com', 'tiktok.com']],
  ['Email', ['mail.google.com', 'outlook.live.com', 'outlook.office.com', 'mail.yahoo.com']],
];
const under = (host, name) => host === name || host.endsWith(`.${name}`);
// "www." and "m." in front of a host say nothing of where a visitor came from.
const bare = (host) => String(host || '').toLowerCase().replace(/^(www|m|l|lm)\./, '');

export function kindOfHost(host) {
  const h = bare(host);
  if (!h) return null;
  for (const [kind, names] of KINDS) if (names.some((n) => under(h, n))) return kind;
  return 'Link from another site';
}

const WHY_NOT = {
  withheld: 'Not recorded: the visitor did not agree, or their browser asks sites not to',
  off: 'Not recorded: this site keeps no source with its forms',
  '': 'Not recorded: the enquiry came before sources were kept',
};

// The source of one lead: its channel (one line a client reads) and, where there is one, the
// campaign that named it. Only a lead whose word is "recorded" has a channel of its own;
// "direct" is said only of such a lead, since only there can nothing be told from nothing.
export function sourceOf(lead) {
  const basis = BASES.includes(lead.source_basis) ? lead.source_basis : '';
  const campaign = lead.campaign && typeof lead.campaign === 'object' ? lead.campaign : {};
  const tagged = campaign.utm_source || campaign.utm_medium || campaign.utm_campaign;
  const from = bare(lead.referrer);
  if (basis !== 'recorded') {
    // A lead from before the word existed may still carry tags: they are what it has.
    if (basis === '' && tagged) return { recorded: true, channel: `Campaign: ${[campaign.utm_source, campaign.utm_medium].filter(Boolean).join(' / ') || campaign.utm_campaign}`, campaign: campaign.utm_campaign || null };
    return { recorded: false, channel: WHY_NOT[basis], campaign: null };
  }
  if (tagged) return { recorded: true, channel: `Campaign: ${[campaign.utm_source, campaign.utm_medium].filter(Boolean).join(' / ') || campaign.utm_campaign}`, campaign: campaign.utm_campaign || null };
  if (from) return { recorded: true, channel: `${kindOfHost(from)}: ${from}`, campaign: null };
  return { recorded: true, channel: 'Direct: typed in, a bookmark, or a link that said nothing', campaign: null };
}

export const GROUPINGS = ['channel', 'campaign', 'landing', 'page', 'offer'];

// The key or keys one lead counts under, for a grouping. A lead that asked for two offers counts
// under each.
function keysOf(lead, by, source) {
  if (by === 'channel') return [source.channel];
  if (by === 'campaign') return [source.recorded ? (source.campaign ? `Campaign "${source.campaign}"` : 'No campaign named') : source.channel];
  if (by === 'landing') return [source.recorded ? (lead.landing || 'Landing page not known') : source.channel];
  if (by === 'page') return [lead.page || '/'];
  const offers = [...(lead.offers || [])];
  return offers.length ? offers : ['No offer: a plain enquiry'];
}

// The rows of one site's leads in a time, newest first, counted by a grouping. `cap`: the most
// rows the read was allowed; a read that found more says so (`more`), and counts only those.
// `latest`: how many of the newest leads each group lists. `contacts`: the rows hold the name
// and the address, and the listed leads show them; without it no row has them.
export function bySource(rows, { by = 'channel', cap, latest = 3, contacts = false } = {}) {
  if (!GROUPINGS.includes(by)) throw new Error(`Leads are counted by one of: ${GROUPINGS.join(', ')}`);
  const more = Number.isInteger(cap) && rows.length > cap;
  const leads = more ? rows.slice(0, cap) : rows;
  const groups = new Map();
  const notRecorded = { withheld: 0, off: 0, before: 0 };
  let recorded = 0;
  for (const lead of leads) {
    const source = sourceOf(lead);
    if (source.recorded) recorded += 1;
    else if (lead.source_basis === 'withheld') notRecorded.withheld += 1;
    else if (lead.source_basis === 'off') notRecorded.off += 1;
    else notRecorded.before += 1;
    for (const key of keysOf(lead, by, source)) {
      if (!groups.has(key)) groups.set(key, { [by === 'channel' ? 'source' : by]: key, leads: 0, latest: [] });
      const g = groups.get(key);
      g.leads += 1;
      if (g.latest.length < latest) {
        g.latest.push({
          id: lead.id,
          received_at: lead.received_at,
          ...(contacts ? { name: lead.name, email: lead.email } : {}),
          source: source.channel,
          ...(source.campaign ? { campaign: source.campaign } : {}),
          page: lead.page,
          ...(lead.landing ? { landing: lead.landing } : {}),
          offers: lead.offers || [],
        });
      }
    }
  }
  const list = [...groups.values()].sort((a, b) => b.leads - a.leads || String(Object.values(a)[0]).localeCompare(String(Object.values(b)[0])));
  return {
    by,
    leads: leads.length,
    more,
    recorded,
    not_recorded: { visitor_did_not_agree: notRecorded.withheld, site_keeps_no_source: notRecorded.off, before_sources_were_kept: notRecorded.before },
    groups: list.slice(0, 50),
    ...(list.length > 50 ? { groups_left_out: list.length - 50 } : {}),
  };
}

// The time and grouping of one count, from what a caller asked: `days` back from now (1 to
// 1,095, 30 unless said), or `from` and `to` as days (YYYY-MM-DD, UTC; `to` is the day after
// the last one counted, and today's tomorrow unless said). `by` one of GROUPINGS. `contacts`
// true (or "1", "true") for names and addresses. `latest` 0 to 10 leads listed in each group.
// Takes URLSearchParams or a plain object; answers { query } or { error } in words.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const dayStart = (text) => {
  const m = DAY.exec(String(text));
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000;
  return Number.isSafeInteger(t) && new Date(t * 1000).toISOString().slice(0, 10) === text ? t : null;
};
export function sourcesQuery(input, at) {
  const get = (k) => (typeof input?.get === 'function' ? input.get(k) : input?.[k]) ?? null;
  const by = get('by') === null ? 'channel' : String(get('by'));
  if (!GROUPINGS.includes(by)) return { error: `"by" is one of: ${GROUPINGS.join(', ')}.` };
  const raw = get('contacts');
  const contacts = raw === true || raw === '1' || raw === 'true';
  const latestRaw = get('latest');
  const latest = latestRaw === null ? 3 : Number(latestRaw);
  if (!Number.isInteger(latest) || latest < 0 || latest > 10) return { error: '"latest" is a whole number from 0 to 10.' };
  let from;
  let to;
  if (get('from') !== null || get('to') !== null) {
    if (get('days') !== null) return { error: 'Give "days", or "from" and "to", not both.' };
    from = get('from') === null ? null : dayStart(get('from'));
    to = get('to') === null ? dayStart(new Date((at + 86400) * 1000).toISOString().slice(0, 10)) : dayStart(get('to'));
    if (from === null || to === null) return { error: '"from" and "to" are days, written YYYY-MM-DD; "to" is the day after the last one counted.' };
    if (to <= from) return { error: '"to" comes after "from".' };
    if (to - from > 1096 * 86400) return { error: 'One count covers at most 1,096 days.' };
  } else {
    const days = get('days') === null ? 30 : Number(get('days'));
    if (!Number.isInteger(days) || days < 1 || days > 1095) return { error: '"days" is a whole number from 1 to 1,095.' };
    from = at - days * 86400;
    to = at + 1;
  }
  return { query: { from, to, by, contacts, latest } };
}
