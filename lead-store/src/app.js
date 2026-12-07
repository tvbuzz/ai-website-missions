// The lead store: one small service for all sites.
//
// Who may do what is decided by the token alone, never by anything in the request's body
// or address:
//
//   a site's WRITE token    add a lead to that site. Nothing else, and it reads nothing.
//                           This is the token a site's form function holds.
//   a site's MANAGE token   list, export and delete that one site's leads. For the client,
//                           or for our own tooling on the client's behalf.
//   the ADMIN token         add and change sites, make and withdraw their tokens.
//                           Only where ADMIN_TOKEN_SHA256 is set: a store run on
//                           one's own machine. On Cloudflare there is none, and the
//                           go-live step writes the database instead (direct.js).
//
// A site's token carries no site id that a caller could change: the store looks the token's
// hash up and reads the site from its own table. There is no route by which a site's token
// names another site. No token is kept, only its SHA-256; the admin token's hash comes from
// the Worker's secret store (ADMIN_TOKEN_SHA256). Without it there is no admin at all.
//
// The store is called by servers only. It answers no browser: there are no cross-origin
// headers, and every route wants a token.
import { json, refuse, ownHeaders, now, sha256hex, sameText, randomToken, readJson, isEmail, tidyEmail, safeReason, iso } from './util.js';
import { checkLead, checkSite, SITE_ID, LEAD_ID, DEFAULT_LIMITS } from './validate.js';
import { SiteLeads } from './site-leads.js';
import { deliver, maintain, retryFailed, mailNotReady, siteFromRow, unannouncedBySite, healthReading } from './deliveries.js';
import { crmRegistry } from './crm.js';
import { cleanLabel } from './direct.js';
import { sourceOf, sourcesQuery } from './sources.js';

const MAX_BODY = 32 * 1024;
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

async function whoIs(request, env) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(request.headers.get('authorization') || '');
  if (!m) return null;
  const hash = await sha256hex(m[1]);
  const adminHash = String(env.ADMIN_TOKEN_SHA256 || '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(adminHash) && sameText(hash, adminHash)) return { admin: true };
  const row = await env.DB.prepare('SELECT site_id, scope FROM tokens WHERE hash = ?1 AND revoked_at IS NULL').bind(hash).first();
  return row ? { site: row.site_id, scope: row.scope } : null;
}

// A spreadsheet runs a cell that starts with = + - or @ as a formula. A visitor could type
// one as their name. Such a cell gets a leading apostrophe, which a spreadsheet shows as text.
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
// announced_at is empty for a lead that nobody has been told of yet. offers_unlisted holds
// offer keys that came with the form and are no offer of the site.
// landing, referrer and source_basis: what brought the lead (sources.js), at the end so that
// a sheet that reads the columns before them by place reads them as before; source is our
// words for them.
const CSV_HEAD = ['id', 'received_at', 'expires_at', 'name', 'email', 'message', 'offers', 'page', ...CAMPAIGN, 'host', 'returning_visitor', 'announced_at', 'offers_unlisted', 'landing', 'referrer', 'source_basis', 'source'];
const csvRow = (l) => [l.id, l.received_at, l.expires_at, l.name, l.email, l.message, l.offers.join(' '), l.page, ...CAMPAIGN.map((k) => l.campaign[k] || ''), l.host, l.returning_visitor ? 'yes' : 'no', l.announced_at || '', l.offers_unlisted.join(' '), l.landing, l.referrer, l.source_basis, sourceOf(l).channel].map(csvCell).join(',');

// An export is written page by page as it is read, so a site with many leads does not have
// to fit in memory at once.
function exportResponse(leads, siteId, format, at) {
  const encoder = new TextEncoder();
  const rows = leads.all();
  let first = true;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode(format === 'csv' ? `${CSV_HEAD.join(',')}\r\n` : '[')); },
    async pull(controller) {
      try {
        const { done, value } = await rows.next();
        if (done) { if (format !== 'csv') controller.enqueue(encoder.encode(']\n')); controller.close(); return; }
        controller.enqueue(encoder.encode(format === 'csv' ? `${csvRow(value)}\r\n` : `${first ? '' : ','}\n${JSON.stringify(value)}`));
        first = false;
      } catch (e) { controller.error(e); }
    },
  });
  const name = `leads-${siteId}-${iso(at).slice(0, 10)}.${format === 'csv' ? 'csv' : 'json'}`;
  return new Response(stream, { status: 200, headers: ownHeaders({ 'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` }) });
}

export function createLeadStore({ mailer = null, crm = [], clock = Date.now, log = (line) => console.error(line) } = {}) {
  const registry = Array.isArray(crm) ? crmRegistry(crm) : crm;
  const deps = (env) => ({ mailer: typeof mailer === 'function' ? mailer(env) : mailer, crm: registry, clock, log });

  async function loadSite(env, id) {
    const row = await env.DB.prepare('SELECT * FROM sites WHERE id = ?1').bind(id).first();
    return row ? siteFromRow(row) : null;
  }

  // --- a site's form function hands in a lead ---------------------------------------------
  async function takeLead(request, env, ctx, siteId) {
    const body = await readJson(request, MAX_BODY);
    if (body.tooLarge) return refuse(413, 'too_large', 'A lead is at most 32 KB.');
    if (body.broken) return refuse(400, 'bad_request', 'The body is not JSON.');
    const checked = checkLead(body.value);
    if (!checked.ok) return json(422, { ok: false, error: 'invalid', message: Object.values(checked.errors).join(' '), fields: checked.errors });
    const lead = checked.lead;
    const site = await loadSite(env, siteId);
    if (!site) return refuse(403, 'no_site', 'This token belongs to no site.');

    const leads = new SiteLeads(env.DB, siteId);
    const at = now(clock);
    // The same lead arriving twice (the site's function tried again): kept once, told once.
    if (await leads.has(lead.id)) return json(200, { ok: true, id: lead.id, duplicate: true });
    // The same words from the same address twice in two minutes: a double press or a reload.
    const fingerprint = await SiteLeads.fingerprint(siteId, lead);
    const twin = await leads.twin(fingerprint, at);
    if (twin) return json(200, { ok: true, id: twin, duplicate: true });

    const admitted = await leads.admit(lead.sender, at, site.limits);
    if (!admitted.ok) {
      const scope = admitted.which === 'site' ? 'site' : 'sender';
      return json(429, { ok: false, error: 'rate_limited', scope, message: scope === 'site' ? 'This site has taken as many forms as it may in an hour.' : 'This sender has sent as many forms as one sender may.' }, { 'retry-after': String(admitted.retryAfter) });
    }

    // An offer's key comes from the visitor's browser, so it is held against the site's own
    // offers. One the site does not have is no reason to turn the enquiry away: it is kept
    // beside the lead, apart, as the sender's word, and brings no download.
    const named = lead.offers;
    lead.offers = named.filter((key) => Object.hasOwn(site.offers, key));
    lead.offers_unlisted = named.filter((key) => !Object.hasOwn(site.offers, key));

    const limits = { ...DEFAULT_LIMITS, ...site.limits };
    // What has to go out besides the notices. The notices themselves are put in line by the
    // statement that writes the lead, from the addresses the site has at that moment.
    const out = [];
    const downloads = lead.offers.filter((key) => site.offers[key]?.download_url);
    if (downloads.length) {
      // One address gets only so many download mails a day, whoever typed it in.
      const already = await leads.downloadsTo(lead.email, at);
      downloads.forEach((key, i) => out.push(already + i < limits.downloads_per_address_day
        ? { kind: 'download', target: key, status: 'waiting' }
        : { kind: 'download', target: key, status: 'skipped', reason: 'this address already got as many downloads as one address may in a day' }));
    }
    if (site.crm) {
      out.push(registry.get(site.crm.adapter)
        ? { kind: 'crm', target: site.crm.adapter, status: 'waiting' }
        : { kind: 'crm', target: site.crm.adapter, status: 'skipped', reason: 'this store has no CRM adapter of that name' });
    }

    const kept = await leads.add(lead, { at, fingerprint, deliveries: out });
    if (!kept) {
      // Nothing was written: the same lead got here first, or the site was deleted meanwhile.
      if (await leads.has(lead.id)) return json(200, { ok: true, id: lead.id, duplicate: true });
      return refuse(403, 'no_site', 'This token belongs to no site.');
    }

    // A site with no address for notices: the lead is kept and no mail will say so. It is on
    // the list of leads nobody was told of from this moment, and the log says it once. What
    // counts is what was written with the lead, not the site as it was read a moment before.
    if (!kept.notices) log(`lead kept, and nobody is told: site ${siteId} has no address for notices (lead ${lead.id})`);

    // The answer does not wait for the mail where the runtime can finish it afterwards.
    const work = deliver(env, { ...deps(env), only: { site: siteId, lead: lead.id } }).catch((e) => log(`delivery pass failed (site ${siteId}, lead ${lead.id}): ${safeReason(e)}`));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work); else await work;
    return json(201, { ok: true, id: lead.id });
  }

  // --- the client's side: one site's leads -------------------------------------------------
  async function siteLeads(request, env, siteId, rest, url) {
    const leads = new SiteLeads(env.DB, siteId);
    const { method } = request;
    if (rest === '' && method === 'GET') {
      const page = await leads.list({ limit: Number(url.searchParams.get('limit')) || 50, before: url.searchParams.get('before') || '' });
      return json(200, { ok: true, ...page });
    }
    if (rest === '/export' && method === 'GET') {
      const format = url.searchParams.get('format') || 'csv';
      if (format !== 'csv' && format !== 'json') return refuse(400, 'bad_format', 'An export is csv or json.');
      return exportResponse(leads, siteId, format, now(clock));
    }
    // What brought the leads of a time, counted: GET /v1/leads/sources?days=30&by=channel, or
    // from=YYYY-MM-DD&to=YYYY-MM-DD (to: the day after the last). No name or address unless
    // contacts=1.
    if (rest === '/sources' && method === 'GET') {
      const q = sourcesQuery(url.searchParams, now(clock));
      if (q.error) return refuse(400, 'bad_query', q.error);
      return json(200, { ok: true, ...(await leads.sources(q.query)) });
    }
    // The leads nobody has been told of: no notice went out for them, and nobody marked them as seen.
    if (rest === '/unannounced' && method === 'GET') {
      return json(200, { ok: true, ...(await leads.unannounced({ at: now(clock), limit: Number(url.searchParams.get('limit')) || 50 })) });
    }
    // Whoever read them says so, lead by lead, and they leave that list.
    if (rest === '/seen' && method === 'POST') {
      const body = await readJson(request, MAX_BODY);
      const ids = Array.isArray(body.value?.ids) ? body.value.ids.map((id) => String(id).toLowerCase()) : null;
      if (!ids || !ids.length || ids.length > 500 || ids.some((id) => !LEAD_ID.test(id))) return refuse(422, 'invalid', 'Name the leads that were read: { "ids": ["..."] }, at most 500.');
      const { marked, withdrawn } = await leads.markSeen(ids, now(clock));
      // "notices_withdrawn": the mails that still waited for these leads and will not go now.
      // One that was being sent in this very moment is not counted: it may still go.
      return json(200, { ok: true, marked, notices_withdrawn: withdrawn });
    }
    if (rest === '/erase' && method === 'POST') {
      const body = await readJson(request, MAX_BODY);
      const email = tidyEmail(body.value?.email);
      if (!isEmail(email)) return refuse(422, 'invalid', 'Name the address whose leads are to be deleted: { "email": "..." }.');
      return json(200, { ok: true, deleted: await leads.erase(email) });
    }
    const one = /^\/([0-9a-f-]{36})$/.exec(rest);
    if (one && LEAD_ID.test(one[1])) {
      if (method === 'GET') {
        const lead = await leads.get(one[1]);
        return lead ? json(200, { ok: true, lead }) : refuse(404, 'not_found', 'This site has no such lead.');
      }
      if (method === 'DELETE') {
        return (await leads.remove(one[1])) ? json(200, { ok: true, deleted: 1 }) : refuse(404, 'not_found', 'This site has no such lead.');
      }
    }
    return null;
  }

  // --- our own backend: sites and their tokens ---------------------------------------------
  async function admin(request, env, path, url) {
    const db = env.DB;
    const { method } = request;
    const at = now(clock);
    if (path === '/health' && method === 'GET') {
      // The statements are the store's own, shared with the overview that runs them through
      // Cloudflare's interface (direct.js). The line is kept for each site as two, the
      // ordinary rows and the long notices (deliveries.js): the head of each is one look
      // into the index, two for each site, where a question over all rows would read every
      // waiting row.
      const read = healthReading(db);
      const counts = await read.deliveries.all();
      const oldest = await read.oldest.first('t');
      return json(200, {
        ok: true,
        sites: await read.sites.first('n'),
        leads: await read.leads.first('n'),
        deliveries: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
        // Leads nobody has been told of, over all sites. Which sites: GET /v1/admin/unannounced.
        unannounced: (await unannouncedBySite(env, { clock })).total,
        oldest_waiting_seconds: oldest === null ? null : Math.max(0, at - oldest),
        mailer: Boolean(deps(env).mailer),
        mail_from: Boolean(mailNotReady(env, true).from),
        mail_ready: !mailNotReady(env, deps(env).mailer).why,
        crm_adapters: registry.names(),
      });
    }
    if (path === '/unannounced' && method === 'GET') return json(200, { ok: true, ...(await unannouncedBySite(env, { clock })) });
    if (path === '/maintain' && method === 'POST') return json(200, { ok: true, ...(await maintain(env, deps(env))) });
    // What was given up after the last try goes back in line, for all sites or for ?site=<id>.
    if (path === '/retry-failed' && method === 'POST') {
      const only = url.searchParams.get('site');
      if (only !== null && !SITE_ID.test(only)) return refuse(400, 'bad_site', 'site is a site id.');
      return json(200, { ok: true, requeued: await retryFailed(env, { clock, site: only }) });
    }
    if (path === '/sites' && method === 'GET') {
      const rows = await db.prepare('SELECT id, name, origin, created_at FROM sites ORDER BY id LIMIT 1000').all();
      return json(200, { ok: true, sites: rows.results.map((r) => ({ id: r.id, name: r.name, origin: r.origin, created_at: iso(r.created_at) })) });
    }

    const m = /^\/sites\/([^/]+)(\/.*)?$/.exec(path);
    if (!m || !SITE_ID.test(m[1])) return null;
    const [, siteId, rest = ''] = m;
    const before = await loadSite(env, siteId);

    if (rest === '') {
      if (method === 'GET') return before ? json(200, { ok: true, site: before }) : refuse(404, 'not_found', 'No such site.');
      if (method === 'PUT') {
        const body = await readJson(request, MAX_BODY);
        if (body.tooLarge) return refuse(413, 'too_large', 'Settings are at most 32 KB.');
        if (body.broken) return refuse(400, 'bad_request', 'The body is not JSON.');
        const checked = checkSite(body.value, before);
        if (!checked.ok) return json(422, { ok: false, error: 'invalid', message: Object.values(checked.errors).join(' '), fields: checked.errors });
        const s = checked.site;
        const save = db.prepare(`INSERT INTO sites (id, name, origin, notify_to, offers, crm, retention_days, limits, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
          ON CONFLICT (id) DO UPDATE SET name = ?2, origin = ?3, notify_to = ?4, offers = ?5, crm = ?6, retention_days = ?7, limits = ?8, updated_at = ?9`)
          .bind(siteId, s.name, s.origin, JSON.stringify(s.notify_to), JSON.stringify(s.offers), s.crm ? JSON.stringify(s.crm) : null, s.retention_days, JSON.stringify(s.limits), at);
        // A new keeping time and the new dates of the leads already kept go in one step: either
        // both are written or neither, so a promise of a shorter time is never half kept.
        const changed = before && before.retention_days !== s.retention_days;
        // New addresses for notices, and the notices that still wait, likewise: a notice
        // that has not gone out yet goes to the addresses of now, never to one that was replaced.
        const moved = before && (before.notify_to.some((a) => !s.notify_to.includes(a)) || s.notify_to.some((a) => !before.notify_to.includes(a)));
        const leads = new SiteLeads(db, siteId);
        await db.batch([save, ...(changed ? [leads.retentionChange(s.retention_days)] : []), ...(moved ? leads.noticesFollow(s.notify_to, at) : [])]);
        return json(before ? 200 : 201, { ok: true, site: { id: siteId, ...s } });
      }
      if (method === 'DELETE') {
        // The site leaves us: its leads, its tokens and its settings go in one step.
        if (!before) return refuse(404, 'not_found', 'No such site.');
        if (url.searchParams.get('confirm') !== siteId) return refuse(400, 'confirm', 'Deleting a site deletes every lead it has. Say ?confirm=<the site id> to go on.');
        return json(200, { ok: true, deleted: await new SiteLeads(db, siteId).removeEverything() });
      }
      return null;
    }
    if (!before) return refuse(404, 'not_found', 'No such site.');

    if (rest === '/tokens') {
      if (method === 'GET') {
        const rows = await db.prepare('SELECT hash, scope, label, created_at, revoked_at FROM tokens WHERE site_id = ?1 ORDER BY created_at').bind(siteId).all();
        return json(200, { ok: true, tokens: rows.results.map((r) => ({ id: r.hash.slice(0, 12), scope: r.scope, label: r.label, created_at: iso(r.created_at), revoked_at: r.revoked_at ? iso(r.revoked_at) : null })) });
      }
      if (method === 'POST') {
        const body = await readJson(request, MAX_BODY);
        const scope = body.value?.scope;
        if (scope !== 'write' && scope !== 'manage') return refuse(422, 'invalid', 'A token is for "write" (a site\'s form function) or "manage" (the client\'s export and delete).');
        const token = randomToken(scope);
        const hash = await sha256hex(token);
        await db.prepare('INSERT INTO tokens (hash, site_id, scope, label, created_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(hash, siteId, scope, cleanLabel(body.value?.label), at).run();
        // Shown this once. The store keeps the hash and can never show the token again.
        return json(201, { ok: true, token, id: hash.slice(0, 12), scope });
      }
      return null;
    }
    const tokenId = /^\/tokens\/([0-9a-f]{12})$/.exec(rest);
    if (tokenId && method === 'DELETE') {
      const gone = await db.prepare('UPDATE tokens SET revoked_at = ?3 WHERE site_id = ?1 AND substr(hash, 1, 12) = ?2 AND revoked_at IS NULL').bind(siteId, tokenId[1], at).run();
      return gone.meta.changes ? json(200, { ok: true, revoked: gone.meta.changes }) : refuse(404, 'not_found', 'This site has no such token in use.');
    }
    if (rest === '/leads' || rest.startsWith('/leads/')) return siteLeads(request, env, siteId, rest.slice('/leads'.length), url);
    return null;
  }

  async function route(request, env, ctx) {
    if (!env?.DB) return refuse(503, 'not_configured', 'The store has no database.');
    const url = new URL(request.url);
    // Trailing slashes are cut by hand: a pattern for it would take time by the square of the
    // address's length, and this runs before any token is looked at.
    let end = url.pathname.length;
    while (end > 1 && url.pathname[end - 1] === '/') end -= 1;
    const path = url.pathname.slice(0, end);
    if (!path.startsWith('/v1/')) return refuse(404, 'not_found', 'No such address.');
    const who = await whoIs(request, env);
    if (!who) return refuse(401, 'unauthorized', 'A valid token is needed.', { 'www-authenticate': 'Bearer' });
    const forbidden = () => refuse(403, 'forbidden', 'This token may not do that.');

    let answer = null;
    if (path.startsWith('/v1/admin/')) {
      if (!who.admin) return forbidden();
      answer = await admin(request, env, path.slice('/v1/admin'.length), url);
    } else if (who.admin) {
      // The admin token names its site in the address (/v1/admin/sites/<id>/leads). It has no site of its own.
      return forbidden();
    } else if (path === '/v1/leads' && request.method === 'POST') {
      if (who.scope !== 'write') return forbidden();
      answer = await takeLead(request, env, ctx, who.site);
    } else if (path === '/v1/site' && request.method === 'GET') {
      if (who.scope !== 'manage') return forbidden();
      const site = await loadSite(env, who.site);
      if (!site) return forbidden();
      const leads = new SiteLeads(env.DB, who.site);
      answer = json(200, { ok: true, site: { ...site, leads: await leads.count(), unannounced: await leads.countUnannounced(now(clock)) } });
    } else if (path === '/v1/leads' || path.startsWith('/v1/leads/')) {
      if (who.scope !== 'manage') return forbidden();
      answer = await siteLeads(request, env, who.site, path.slice('/v1/leads'.length), url);
    }
    return answer || refuse(404, 'not_found', 'No such address, or not with this method.');
  }

  return {
    async fetch(request, env, ctx) {
      try {
        return await route(request, env, ctx);
      } catch (e) {
        // The reason is cut and cleaned first: a database's message can quote the values it was given.
        log(`lead store failed: ${safeReason(e)}`);
        return refuse(500, 'failed', 'The store could not do that just now.');
      }
    },
    // The timer: sends what did not go through, and deletes what is old.
    // The runtime waits for what this returns, for up to fifteen minutes, so the work is
    // awaited here and not handed to waitUntil, which gets far less time.
    async scheduled(_event, env) {
      if (!env?.DB) { log('maintenance not run: the store has no database'); return; }
      await maintain(env, deps(env)).catch((e) => log(`maintenance failed: ${safeReason(e)}`));
    },
  };
}
