// The tools an assistant sees, and what each one does.
//
// No tool takes a site as an argument: the site is the one the caller's token
// was issued for (ctx.store), so an assistant cannot be talked into another
// client's site. Reads look at the draft. Writes make a new version of the
// draft and change nothing a visitor sees. Only `publish`, and `undo` with
// make_live, change the live site.
//
// Whatever reads a text with the Markdown library or builds the site is not
// done here but handed to the work process (ctx.env.work, see work.js): every
// change to the draft, and the reads that look into a page's Markdown. This
// module, and with it the server's own process, loads neither the library nor
// the generator.
import crypto from 'node:crypto';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { InputError } from './input-error.js';
import { readSite, todayIn, normalPath, parseDoc } from './content.js';
import { NEXT_KINDS, NEXT_WORDS } from './next-steps.js';
import { treeHash, StoreError } from './store.js';
import { cleanup, photoCopiesOf } from './build.js';
import { BUSY, readBack } from './work.js';
import { fetchImage } from './images.js';
import { PublishError } from './publisher.js';
import { LeadsError } from './leads.js';

export const SCOPES = { read: 'site:read', write: 'site:write', publish: 'site:publish' };

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DRAFT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
// Going live is the one thing that reaches the public and that a client should
// always be asked about, so these two carry the marks that make an assistant ask.
const LIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

const FLOW = 'It changes the draft only: visitors see nothing until a preview of it is published, and publishing waits for the client\'s word (see publish).';
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const note = str('Optional: why this change is made, in a few of the client\'s own words. Kept in the version history.', { maxLength: 300 });
const faqList = (description) => ({ type: 'array', description, items: { type: 'object', properties: { question: str('The question, as a visitor would ask it.'), answer: str('The answer, in plain words.') }, required: ['question', 'answer'], additionalProperties: false } });
const replaceList = { type: 'array', description: 'Exact find-and-replace in the words that are there, for a small correction. "find" must match the existing text letter for letter (read it first); every place it occurs in this page or post is changed.', items: { type: 'object', properties: { find: str('The exact words as they stand now.'), replace: str('The words to put in their place.') }, required: ['find', 'replace'], additionalProperties: false } };
const linkItem = { type: 'object', properties: { label: str('The words of the link.'), href: str('Where it leads: a page of the site such as /about/, or a full https:// address, mailto: or tel:.') }, required: ['label', 'href'], additionalProperties: false };
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'] });

const next = (version) => `Saved as draft version ${version}. Visitors do not see it yet. When the client's request is complete, call preview and show the client what will change and where to look. Publish only on the client's word (see publish).`;

// ---- shared pieces ----------------------------------------------------------

function siteName(site, store) { return site.settings.site_name || site.brief.company?.name || store.site.name; }

function summaryLine(v) {
  return { version: v.version, at: v.at, what: v.summary, by: v.by?.account, assistant: v.by?.assistant?.name, ...(v.reason ? { note: v.reason } : {}), ...(v.restores ? { same_content_as_version: v.restores } : {}) };
}

function liveState(store) {
  const live = store.live();
  const head = store.head();
  const ahead = [];
  for (let n = head; n > (live?.version ?? 0) && ahead.length < 15; n--) ahead.push(summaryLine(store.version(n)));
  const same = live ? store.same(live.version, head) : false;
  return { draft_version: head, live_version: live?.version ?? null, live_since: live?.at ?? null, draft_differs_from_live: !same, not_yet_public: same ? [] : ahead.reverse() };
}

// ---- reads ------------------------------------------------------------------

async function getSite(ctx) {
  const { store, env } = ctx;
  const site = readSite(store, store.head());
  const liveCopy = store.live() ? await env.publisher.liveUrl(store.site.id) : null;
  const s = site.settings;
  const signs = await whoSigns(ctx, site);
  return {
    name: siteName(site, store),
    public_address: s.origin,
    language: s.language,
    today: todayIn(store.site.timezone),
    ...liveState(store),
    live_copy_address: liveCopy,
    home_page: { path: '/', title: site.home.meta.title, updated: String(site.home.meta.updated), sections: Object.keys(site.home.meta.sections || {}) },
    pages: site.pages.map((p) => ({ path: p.path, title: p.meta.title, template: p.meta.template, updated: String(p.meta.updated), ...(p.meta.lead_offers ? { form: [].concat(p.meta.lead_offers)[0] } : {}) })),
    posts: { address: site.articlesPath, heading: s.articles.title, signed_by_default: signs.byDefault, list: site.posts.map((p) => ({ slug: p.slug, address: p.path, title: p.meta.title, published: String(p.meta.date), updated: String(p.meta.updated), topics: p.meta.topics, author: signs.authors?.[p.slug] ?? (p.meta.author || 'team') })) },
    menu: s.navigation,
    footer_columns: s.footer?.columns || [],
    contact: { email: s.organization.email ?? null, telephone: s.organization.telephone ?? null, address: s.organization.address ?? null, area_served: s.organization.area_served ?? null },
    social_links: s.organization.same_as || [],
    topics: s.topics.map((t) => ({ slug: t.slug, name: t.name })),
    people: signs.people.map((p) => ({ id: p.id, name: p.name, job_title: p.job_title, ...(p.from_brief ? { from_the_brief: 'Named in the site\'s brief, which the studio set: a post can name them, and no tool here changes them.' } : {}) })),
    form_offers: (s.lead_offers || []).map((o) => ({ key: o.key, title: o.title, kind: o.kind, button: o.button, ...(o.page ? { page: o.page } : {}) })),
    // What the settings change of the next step each kind of page offers; a kind not named offers the usual (update_settings, next_steps).
    next_steps: s.next_steps || {},
    removed: { pages: site.archivedPages.map((p) => normalPath(p.meta.path)), posts: site.archivedPosts.map((p) => p.slug) },
    ...(() => { const w = waitingArticles(store); return w.length ? { waiting_articles: w } : {}; })(),
    ...(ctx.hold ? { changes_paused: { since: ctx.hold.since, why: ctx.hold.reason, still_works: 'Reading the site; the live site stays as it is.' } } : {}),
    not_changed_through_this_connection: 'The design (colours, type, layout, which sections the home page has), the logo and icons, the site\'s address, where forms are sent, tracking tags, forwarding rules and the legal pages\' place.',
  };
}

// Who signs a post that names no author, and so each post. Only a brief that names a person
// can have someone sign the articles; the builder's rule for it is read in the work process
// (signing.js), as the server's own process loads nothing of the generator. If that read
// cannot be made now, the rest of the overview still comes back, and says so.
async function whoSigns(ctx, site) {
  const settingsPeople = (site.settings.people || []).map((p) => ({ id: p.id, name: p.name, job_title: p.job_title }));
  const team = { id: 'team', why: 'No one person signs the articles: a post that names no author is the business\'s.' };
  if (!site.brief?.company?.person) return { people: settingsPeople, byDefault: team, authors: null };
  let r;
  try { r = await read(ctx, 'signing', {}); } catch (e) {
    return { people: settingsPeople, byDefault: { unknown: `Could not be read just now (${String(e?.message || e).slice(0, 200)}). get_post says who signs a post; get_site can be asked again shortly.` }, authors: null };
  }
  const byDefault = r.signer
    ? { ...r.signer, why: 'The site\'s brief names this person and says they sign the company\'s articles, so every post that names no author is signed by them. A post that names an author, or "team", keeps it.' }
    : team;
  return { people: r.people, byDefault, authors: r.authors };
}

// Articles that Yomli handed over and that wait (content/held, see
// core/articles-in.js): for the client's yes, or because the site did not
// build with them. Read from their front matter only.
function waitingArticles(store) {
  const out = [];
  for (const rel of store.list(store.head(), 'content/held/')) {
    if (!rel.endsWith('.md')) continue;
    let meta;
    try { ({ meta } = parseDoc(store.readText(store.head(), rel), rel)); } catch { continue; }
    if (meta?.yomli?.id == null) continue;
    out.push({ id: String(meta.yomli.id), title: meta.title ?? null, waits_for: meta.yomli.held_for === 'yes' ? 'the client\'s yes (release_articles)' : 'a build that goes through with it', ...(meta.yomli.held_because ? { why: String(meta.yomli.held_because).slice(0, 300) } : {}) });
  }
  return out;
}

// The client's yes to articles that wait for it: a job for the Yomli inbox,
// which writes them in, builds the site and makes it live (inbox.js), when
// the draft holds nothing else that the client has not published.
async function releaseArticles({ store, env, by }, args) {
  if (!env.inbox) throw new InputError('Articles from Yomli are not taken on this server, so there is nothing to release.');
  const waiting = new Map(waitingArticles(store).map((a) => [a.id, a]));
  const ids = [...new Set(args.ids.map(String))];
  const unknown = ids.filter((id) => !waiting.has(id));
  if (unknown.length) throw new InputError(`No article waits with the id ${unknown.map((id) => `"${id}"`).join(', ')}. get_site lists those that wait, under waiting_articles.`);
  const { addRelease } = await import('../../inbox/src/queue.js');
  const receipt = await addRelease(env.inbox.db, { site: store.site.id, ids, now: Math.floor(Date.now() / 1000) });
  await store.event({ kind: 'yomli_release', ids, by });
  env.inbox.wake();
  return {
    released: ids, receipt,
    what_happens: 'The articles are written into the site and tried in a build. If the draft holds no other change that the client has not published, the site goes live with them within a few minutes; otherwise they go live with the client\'s next publish. An article that stops the build stays waiting, and get_site says why.',
  };
}

// The feed of an expert's articles, for the Yomli inbox's feed pickup
// (../../inbox/src/feed-pickup.js): the Worker's timer reads it every few
// hours, and each article it has not brought before goes through the inbox
// as one from Yomli does. Kept in the inbox's tables, not in the site's files:
// a take-back of the site does not undo it.
const plainName = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
async function setArticleFeed({ store, env, by }, args) {
  if (!env.inbox) throw new InputError('Articles of the site\'s experts are not taken on this server, so no feed can be set.');
  const site = readSite(store, store.head());
  const experts = site.settings.yomli?.experts || [];
  if (!experts.length) throw new InputError('This site takes no expert\'s articles: its settings name no expert for them. The studio connects an expert first.');
  const people = new Map((site.settings.people || []).map((p) => [p.id, p]));
  const nameOf = (e) => (e.person ? people.get(e.person)?.name ?? e.person : e.author?.name ?? String(e.account));
  let expert;
  if (args.expert != null) {
    const want = plainName(args.expert);
    expert = experts.find((e) => plainName(e.person) === want || plainName(nameOf(e)) === want);
    if (!expert) throw new InputError(`No expert of this site is "${String(args.expert).slice(0, 80)}". Its experts: ${experts.map(nameOf).join(', ')}.`);
  } else if (experts.length === 1) {
    [expert] = experts;
  } else {
    throw new InputError(`This site has ${experts.length} experts (${experts.map(nameOf).join(', ')}): say whose feed it is, in "expert".`);
  }
  const { setFeed, clearFeed, feedOf } = await import('../../inbox/src/feeds.js');
  const account = String(expert.account);
  const name = nameOf(expert);
  const shown = (f) => (f ? { address: f.url, ...(f.checked ? { last_read: new Date(f.checked * 1000).toISOString() } : {}), next_read: new Date(f.next_check * 1000).toISOString(), ...(f.outcome ? { last_reading: f.outcome } : {}) } : null);
  if (args.feed_url === undefined) return { expert: name, feed: shown(await feedOf(env.inbox.db, store.site.id, account)) };
  if (args.feed_url === null) {
    const had = await clearFeed(env.inbox.db, { site: store.site.id, account });
    await store.event({ kind: 'article_feed', expert: name, feed: null, by });
    return { expert: name, feed: null, what_happens: had ? 'No more articles are taken from the feed. The articles it brought stay on the site. Set it again later and it brings only articles it has not brought before.' : 'No feed was set for this expert; nothing changed.' };
  }
  let feed;
  try { feed = await setFeed(env.inbox.db, { site: store.site.id, account, url: args.feed_url, now: Math.floor(Date.now() / 1000) }); } catch (e) { throw new InputError(e.message); }
  await store.event({ kind: 'article_feed', expert: name, feed: feed.url, by });
  // Whether the client's yes is asked: the expert's own setting where it has one, else the
  // site's (core/foundation/inbound/yomli.js, and site.schema.json's yomli.experts[].publish).
  return {
    expert: name, feed: shown(feed),
    what_happens: `The feed is read within a few minutes, then every few hours. Each article it has not brought before is written into the site under ${name}'s name, cleaned and tried in a build, and goes live with it${(expert.publish || site.settings.yomli?.publish) === 'after_approval' ? ', after the client\'s yes: get_site lists those that wait, and release_articles lets them go' : ''}. The first reading takes the ten newest; older ones never come. An article is taken once: one the client takes off does not come back. Call this tool again without feed_url to see how the last reading went.`,
  };
}

// The reads that look into a page's Markdown (which pictures it shows) are jobs
// of the work process: get_page, get_post and list_images.
async function read({ store, env }, kind, args) {
  return (await env.work.run(store.site.id, { kind, store: store.dir, base: store.head(), args })).data;
}

const FIXED_WORDS = 'the words the studio set for the site';
function findText({ store }, args) {
  const want = String(args.text || '').trim();
  if (!want) throw new InputError('"text" is empty.');
  const site = readSite(store, store.head());
  const low = want.toLowerCase();
  const hits = [];
  const excerpt = (s, i) => `${i > 60 ? '…' : ''}${s.slice(Math.max(0, i - 60), i + want.length + 60).replace(/\s+/g, ' ')}${i + want.length + 60 < s.length ? '…' : ''}`;
  const scan = (value, where, field) => {
    if (typeof value === 'string') { const i = value.toLowerCase().indexOf(low); if (i >= 0) hits.push({ where, field, excerpt: excerpt(value, i), times: value.toLowerCase().split(low).length - 1 }); } else if (Array.isArray(value)) value.forEach((v) => scan(v, where, field));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) scan(v, where, field ? `${field}.${k}` : k);
  };
  scan(site.home.meta, 'the home page (/)', '');
  for (const p of site.pages) { scan(p.meta, `the page ${p.path}`, ''); scan(p.body, `the page ${p.path}`, 'main text'); }
  for (const p of site.posts) { scan(p.meta, `the post ${p.slug}`, ''); scan(p.body, `the post ${p.slug}`, 'main text'); }
  const s = site.settings;
  scan({ contact: s.organization, people: s.people, menu: s.navigation, footer_columns: s.footer?.columns, topics: s.topics, form_offers: s.lead_offers, notice: s.notice, posts_section: s.articles, editorial_team: s.editorial_team }, 'the settings', '');
  // Words the pages take from the site's brief: the studio set them, and no tool here changes them.
  const own = hits.length;
  const b = site.brief || {};
  scan({ services: (b.offers || []).map((o) => ({ name: o.name, one_liner: o.one_liner })), proof: (b.proof || []).filter((x) => x.may_show === 'yes').map((x) => x.text), key_messages: b.content?.key_messages }, FIXED_WORDS, '');
  const fixed = hits.length - own;
  const note = !hits.length ? 'Not found in the draft. The search ignores capitals but otherwise needs the exact characters.'
    : fixed ? `${fixed} of these ${hits.length === 1 ? 'is' : 'are'} in ${FIXED_WORDS}: the home page's list of services and the like. No tool here changes those; the client asks the studio.` : null;
  return { text: want, found_in: hits.slice(0, 40), places: hits.length, ...(note ? { note } : {}) };
}

function getHistory({ store }, args) {
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
  const live = store.live();
  const liveLog = store.liveLog();
  const versions = store.history({ limit, before: args.before }).map((v) => {
    const pre = store.preview(v.version);
    const wentLive = liveLog.filter((e) => e.version === v.version).map((e) => e.at);
    return {
      ...summaryLine(v),
      tool: v.tool,
      files_changed: v.changed.length,
      ...(v.version === live?.version ? { live_now: true } : {}),
      ...(wentLive.length ? { went_live: wentLive } : {}),
      ...(pre ? { previewed: pre.check.passed ? 'check passed' : 'check not passed' } : {}),
    };
  });
  return { ...liveState(store), versions, older: versions.length && versions.at(-1).version > 1 ? `Call again with before: ${versions.at(-1).version} for older versions.` : null, how_to_go_back: 'undo with to_version makes a new draft version with the content of that older version; nothing is ever deleted.' };
}

// ---- writes -----------------------------------------------------------------

const locks = new Map();
// One change to a site at a time, in this process. The store itself refuses a
// second writer on its own (a version number can be taken once), so this only
// saves the loser of a race from having to try again. The line has an end:
// when `most` are waiting behind the one at work, one more is refused at once
// and holds nothing, so slow work cannot pile requests up without limit.
export function oneAtATime(key, fn, most = 8) {
  const line = locks.get(key) || { tail: Promise.resolve(), held: 0 };
  if (line.held > most) throw new InputError(BUSY);
  line.held += 1;
  locks.set(key, line);
  const run = line.tail.then(fn, fn).finally(() => { line.held -= 1; if (!line.held) locks.delete(key); });
  line.tail = run.catch(() => {});
  return run;
}

// For the core roll-out (rollout.js): fn runs when no tool of this process
// is changing the site's draft or its live site, and holds both lines.
export const inSiteLine = (siteId, fn) => oneAtATime(siteId, () => oneAtATime(`${siteId}:live`, fn));

// A change to the draft. The work process does all of it but the last step:
// it reads what was sent, makes the changed files, builds the site with them
// and holds the result to the limit on a site's size (jobs.js). It stores
// nothing. Only when its answer says the change is good are the new files put
// into the store and the version made, here. A change that is refused, by its
// own words or because the work ran out of memory or time, leaves the store
// exactly as it was.
//
// `fetchPhoto`, for a photo that comes by its address, is called here, inside the
// site's line, and not before it. A site so has one fetched photo at a time in
// the server's memory, however many requests it sends at once, and a request
// that the line has no room for is refused before anything is fetched.
async function write(ctx, tool, args, fetchPhoto) {
  const { store, env } = ctx;
  const waiting = env.work.limits.workWaiting;
  return oneAtATime(store.site.id, async () => {
    const fetched = fetchPhoto ? await fetchPhoto() : null;
    const base = store.head();
    const { bytes, ...about } = fetched || {};
    const job = { kind: 'change', tool, store: store.dir, base, args, today: todayIn(store.site.timezone), by: ctx.by, ...(fetched ? { fetched: about } : {}) };
    return env.work.run(store.site.id, job, {
      ...(fetched ? { files: { fetched: bytes } } : {}),
      then: async (a, dir) => {
        const changes = a.changes.map((c) => (c.remove ? { path: c.path, remove: true } : { path: c.path, data: readBack(path.join(dir, 'changes', String(Number(c.file)))) }));
        // What is stored is what was built and measured, or nothing: the
        // files that came back are compared, by their hashes, before any of
        // them is kept.
        if (treeHash(store.applyChanges(base, changes, { keep: false })) !== a.tree_hash) throw new Error('the files the work process left are not the ones it built');
        const tree = store.applyChanges(base, changes);
        const record = await store.commit({ base, tree, by: ctx.by, tool, summary: a.summary, reason: a.reason });
        return { saved: true, draft_version: record.version, what: a.summary, ...a.result, live_version: store.live()?.version ?? null, next: next(record.version) };
      },
    });
  }, waiting);
}

async function doSwapImage(ctx, args) {
  const given = ['from_url', 'from_library', 'from_upload'].filter((k) => args[k] != null);
  const byAddress = given.length === 1 && given[0] === 'from_url';
  const byUpload = given.length === 1 && given[0] === 'from_upload';
  const site = ctx.store.site.id;
  let sent = null;
  const r = await write(ctx, 'swap_image', args, byAddress ? async () => {
    const fetched = await fetchImage(args.from_url, { allowOrigins: ctx.env.fetchAllowOrigins || [] });
    fetched.hash = crypto.createHash('sha256').update(fetched.bytes).digest('hex');
    return fetched;
  } : byUpload ? async () => { const t = await ctx.env.uploads.take(site, args.from_upload); sent = t.sent; return t; } : null);
  // The photo is in the library now, under its own name: the upload is done with.
  if (byUpload && r?.saved) {
    await ctx.env.uploads.used(site, args.from_upload);
    // What the client sent, so the assistant need not guess which file it was.
    if (sent) r.photo_sent = sent;
  }
  return r;
}

// A link for the client to send a photo from their own device (uploads.js).
async function requestUpload(ctx, args) {
  const what = args.what == null ? null : String(args.what).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) || null;
  const u = await ctx.env.uploads.request(ctx.store.site.id, { what, by: ctx.by });
  return {
    upload_id: u.id,
    upload_address: u.address,
    runs_out_at: u.until,
    takes: 'One JPEG, PNG, WebP or GIF photo, up to 8 MB and at least 200 pixels wide.',
    next: `Give the client this address and ask them to open it on the phone or computer that has the photo, choose it and press "Send the photo". The address is for the client only. When they say it is sent, call swap_image with from_upload "${u.id}", a description of what the photo shows, and current and page as for any swap (or without current, to only add it to the library). Nothing changes on the site before that.`,
  };
}

// ---- preview, publish, undo ---------------------------------------------------

function pageDiff(before, after) {
  if (!before || !after) return null;
  const a = new Map(before.map((p) => [p.path, p.sha])), b = new Map(after.map((p) => [p.path, p.sha]));
  return {
    added: [...b.keys()].filter((p) => !a.has(p)),
    removed: [...a.keys()].filter((p) => !b.has(p)),
    changed: [...b.keys()].filter((p) => a.has(p) && a.get(p) !== b.get(p)),
  };
}

function liveBuildVersion(store) {
  const live = store.live();
  return live ? live.serves_build_of ?? live.version : null;
}

// The check behind a preview runs one at a time for all sites and takes a
// quarter of a minute or more (build.js). So a site has one preview under
// way and one more waiting at most, and all sites together previews-waiting
// besides the one being checked; one more is refused at once and changes
// nothing. A second preview of a version that passed is answered from the first.
const PREVIEWS_FULL = 'The server is checking other previews just now, and as many wait as it holds. This preview was not started and changed nothing. Try again in a minute.';
async function preview(ctx) {
  const { store, env } = ctx;
  const line = env.previews || { held: 0 };
  const most = (env.work?.limits?.previewsWaiting ?? 8) + 1;
  if (line.held >= most) throw new InputError(PREVIEWS_FULL);
  line.held += 1;
  try { return await previewInLine(ctx); } finally { line.held -= 1; }
}
function previewInLine(ctx) {
  const { store, env } = ctx;
  return oneAtATime(`${store.site.id}:preview`, async () => {
    // Changes to this site that arrived before this preview are made first:
    // an assistant may send a change and the preview of it in one turn, and
    // the preview is of the draft with that change in it.
    await locks.get(store.site.id)?.tail;
    const n = store.head();
    if (n < 1) throw new InputError('The site has no content yet.');
    let rec = store.preview(n);
    let fresh = false;
    if (!rec || !rec.check?.passed) {
      const r = await env.check(store, n, { work: env.work });
      if (r.fault) env.log?.({ level: 'error', site: store.site.id, job: 'check', version: n, error: 'the check stopped on a fault of its own', ...r.fault });
      try {
        let address = null;
        // A refusal of the host's is said in words for the client, as publish says it.
        if (r.outDir) {
          try { ({ url: address } = await env.publisher.preview(store.site.id, n, r.outDir)); } catch (e) { if (e instanceof PublishError) throw new InputError(`Version ${n} was built and checked, but could not be put up for a preview: ${e.message}.`); throw e; }
        }
        const photoCopies = await photoCopiesOf(store, n, r);
        rec = await store.recordPreview(n, {
          by: ctx.by, preview_address: address,
          // The photos' smaller copies, kept for every later build of the same photos (build.js).
          ...(photoCopies.length ? { photo_copies: photoCopies } : {}),
          // The core it was built on: the core roll-out (rollout.js) reads it to know which live sites have a newer core to get.
          ...(r.manifest?.core ? { core: r.manifest.core } : {}),
          check: { ran: r.ran, passed: r.passed === true && r.ran === true, kind: r.kind, summary: r.summary, problems: (r.problems || []).slice(0, 30), seconds: r.seconds ?? null, ...(r.forAPerson?.length ? { for_a_person: r.forAPerson } : {}), ...(r.drawn?.length ? { drawn: r.drawn } : {}) },
          pages: r.manifest ? r.manifest.pages.map((p) => ({ path: p.path, sha: p.sha })) : null,
        });
        fresh = true;
      } finally { cleanup(r.dir); }
    }
    const state = liveState(store);
    const liveBuild = liveBuildVersion(store);
    const livePages = liveBuild ? store.preview(liveBuild)?.pages : null;
    const diff = pageDiff(livePages, rec.pages);
    const passed = rec.check.passed === true;
    return {
      version: n,
      preview_address: rec.preview_address,
      check: {
        passed, summary: rec.check.summary,
        ...(rec.check.problems.length ? { problems: rec.check.problems } : {}),
        ...(rec.check.for_a_person?.length ? { for_a_person: { rules: rec.check.for_a_person, note: 'Rules the site was designed to, which no machine can judge. They do not stop a publish. If this change could touch one of them (a new photo, for example), tell the client which.' } } : {}),
        ...(rec.check.drawn?.length ? { share_pictures_drawn: { posts: rec.check.drawn, note: 'These posts had no picture for when they are shared, so the preview drew one from the post\'s title and topic in the site\'s colours. Nothing to do; a post may name its own with save_post\'s "image".' } } : {}),
        ...(fresh ? {} : { note: 'This version was checked before; its result still stands because the content has not changed.' }),
      },
      compared_with_live: state.live_version == null ? 'Nothing is live yet.' : !state.draft_differs_from_live ? 'This version has the same content as the live site.' : diff ? { pages_added: diff.added, pages_removed: diff.removed, pages_changed: diff.changed } : 'The live build is not on record, so pages cannot be compared.',
      changes_not_yet_public: state.not_yet_public,
      live_version: state.live_version,
      next: passed
        ? `Show the client what will change and where to look (${rec.preview_address}). Then publish with version ${n} only if the client has asked for it to go out (to publish, post it or put it live) or has said you need not ask; otherwise ask them whether to publish, and wait for their answer.`
        : rec.check.ran === false ? 'The check could not run, so this version cannot be published. Try preview again; if it keeps failing, the client must contact the studio.' : 'This version cannot be published until the problems above are fixed. Fix them with the edit tools, then call preview again.',
    };
  }, 1);
}

// The core roll-out's own steps (rollout.js) are the studio's, and are not counted against the client.
const STUDIO_STEPS = new Set(['core_rollout', 'core_back']);
function publishesLastHour(store) {
  const since = Date.now() - 3600 * 1000;
  return store.liveLog().filter((e) => Date.parse(e.at) > since && !STUDIO_STEPS.has(e.how)).length;
}

async function publish(ctx, args) {
  const { store, env } = ctx;
  const version = args.version;
  return oneAtATime(`${store.site.id}:live`, async () => {
    const head = store.head();
    const refuse = async (why, message) => { await store.event({ kind: 'publish_refused', version, why, by: ctx.by }); throw new InputError(message); };
    if (!Number.isInteger(version) || version < 1 || version > head) await refuse('no_such_version', `There is no version ${version}. The newest is ${head}. publish takes the version number that preview returned.`);
    const rec = store.preview(version);
    if (!rec) await refuse('not_previewed', `Version ${version} has not been previewed, so it cannot be published. Call preview first: it builds and checks the draft and returns the version number to publish.`);
    if (rec.check.passed !== true || rec.check.ran !== true) await refuse('check_not_passed', `Version ${version} did not pass its check, so it cannot be published: ${rec.check.summary}${rec.check.problems?.length ? `\n- ${rec.check.problems.slice(0, 10).join('\n- ')}` : ''}\nFix the problems, then call preview again.`);
    const live = store.live();
    if (live && live.version === version) throw new InputError(`Version ${version} is the live version already.`);
    if (live && version < live.version) await refuse('older_than_live', `Version ${version} is older than the live version, ${live.version}. To return the site to an earlier state, use undo.`);
    const limit = env.limits?.publishesPerHour ?? 20;
    if (publishesLastHour(store) >= limit) await refuse('too_many', `The site has been published ${limit} times within the last hour, which is the limit. Try again later.`);
    // While the studio holds back the shared core this version was built on (rollout.js), it does not go live.
    const held = await env.heldCore?.(rec.core);
    if (held) await refuse('core_held', `${held}.`);
    let out;
    try { out = await env.publisher.makeLive(store.site.id, version); } catch (e) { if (e instanceof PublishError) await refuse('publisher', `The site could not be made live: ${e.message}. Call preview again, then publish.`); throw e; }
    const from = live?.version ?? 0;
    const entry = await store.setLive(version, { by: ctx.by, how: 'publish' });
    const went = [];
    for (let n = version; n > from && went.length < 20; n--) went.push(summaryLine(store.version(n)));
    const site = readSite(store, version);
    return {
      published: true, live_version: version, was_live_before: from || null, at: entry.at,
      public_address: site.settings.origin, live_copy_address: out.url,
      now_public: went.reverse(),
      ...(head > version ? { note: `The draft is at version ${head}, which is newer than what is live. Preview and publish again to make the rest public.` } : {}),
      undo: from ? `To take this back: undo with to_version ${from} and make_live true.` : null,
    };
  });
}

async function undo(ctx, args) {
  const { store, env } = ctx;
  const to = args.to_version;
  const makeLive = args.make_live === true;
  // The note is words like any other: the work process reads them.
  const reason = args.note != null ? (await env.work.run(store.site.id, { kind: 'note', note: args.note })).reason : undefined;
  return oneAtATime(store.site.id, () => oneAtATime(`${store.site.id}:live`, async () => {
    const head = store.head();
    if (!Number.isInteger(to) || to < 1 || to >= head) throw new InputError(`"to_version" must be an earlier version, from 1 to ${head - 1}. get_history lists the versions and what each one changed.`);
    // The same content can be live as another build: a core roll-out
    // (rollout.js) rebuilds the live content on a newer core. Putting the
    // older build back live is then an undo like any other.
    const sameContent = store.same(to, head);
    const otherBuild = makeLive && sameContent && store.wasLive(to) && liveBuildVersion(store) !== (store.liveLog().filter((e) => e.version === to).at(-1)?.serves_build_of ?? to);
    if (sameContent && !otherBuild) throw new InputError(`The draft already has the content of version ${to}; there is nothing to undo.${store.live() && !store.same(store.live().version, head) ? ' It is not live yet: call preview, then publish.' : ''}`);
    let build = null;
    if (makeLive) {
      const entry = store.liveLog().filter((e) => e.version === to).at(-1);
      if (!entry) throw new InputError(`Version ${to} was never live, so it cannot be put straight back. Leave make_live out: undo then changes the draft, and preview and publish make it live after a fresh check.`);
      build = entry.serves_build_of ?? entry.version;
      const limit = env.limits?.publishesPerHour ?? 20;
      if (publishesLastHour(store) >= limit) throw new InputError(`The live site has been changed ${limit} times within the last hour, which is the limit. Try again later.`);
      const held = await env.heldCore?.(store.preview(build)?.core);
      if (held) throw new InputError(`Version ${to} cannot be put straight back live just now. ${held}.`);
    }
    const undone = [];
    for (let n = head; n > to && undone.length < 20; n--) undone.push(summaryLine(store.version(n)));
    const record = await store.restore({ to, by: ctx.by, reason });
    const base = { done: true, draft_version: record.version, same_content_as_version: to, undone_in_the_draft: undone.reverse(), note: 'Nothing was deleted: the undone versions stay in the history, and undo can return to any of them.' };
    if (!makeLive) {
      const live = store.live();
      return { ...base, live_version: live?.version ?? null, live_site: live && store.same(live.version, record.version) ? 'The live site already has this content.' : 'The live site is unchanged.', next: live && store.same(live.version, record.version) ? 'Nothing more to do.' : `To make this public, call preview, then publish with the version it returns.${store.wasLive(to) ? ` (Version ${to} was live before, so undo with make_live true would have put it straight back.)` : ''}` };
    }
    let out;
    try { out = await env.publisher.takeBack(store.site.id, build); } catch (e) { if (e instanceof PublishError) throw new InputError(`The draft was returned to version ${to} (now draft version ${record.version}), but the live site could not be put back: ${e.message}. Call preview, then publish version ${record.version}.`); throw e; }
    const entry = await store.setLive(record.version, { by: ctx.by, how: 'take_back', serves: build });
    return { ...base, live_version: record.version, live_site: `The live site is back to the content of version ${to}, exactly as it was built then.`, at: entry.at, live_copy_address: out.url, next: 'Nothing more to do.' };
  }));
}

// ---- the client's enquiries -------------------------------------------------

// What brought the site's enquiries, counted (leads.js). The site is the caller's own, from
// the sign-in; the tool takes none. Offer keys are given the site's own titles.
const SOURCE_NOTE = 'A source is kept with an enquiry only where the visitor allowed it: where the site asks first, after the visitor accepted in "Privacy choices"; never when they declined or their browser sends Global Privacy Control. Those enquiries are counted under "Not recorded", never as "Direct". The page a form was sent from and what it asked for are kept with every enquiry.';
async function leadsBySource({ store, env }, args) {
  if (!env.leads) throw new InputError('The site\'s enquiries are not linked to site control on this server, so they cannot be counted here. The client receives each enquiry by email.');
  const site = readSite(store, store.head());
  const titles = new Map((site.settings.lead_offers || []).map((o) => [o.key, o.title || o.key]));
  const query = { by: args.by ?? 'channel', contacts: args.include_contacts === true, latest: args.latest ?? 3 };
  // Both forms go on as asked, so that the store refuses a question that gives both.
  if (args.from !== undefined) query.from = args.from;
  if (args.to !== undefined) query.to = args.to;
  if (args.days !== undefined || (args.from === undefined && args.to === undefined)) query.days = args.days ?? 30;
  let out;
  try {
    out = await env.leads.sources(store.site.id, query);
  } catch (e) {
    if (e instanceof LeadsError) {
      if (e.cause) env.log?.({ level: 'error', site: store.site.id, leads: String(e.cause?.message || e.cause).slice(0, 500) });
      throw new InputError(e.message);
    }
    throw e;
  }
  const title = (key) => titles.get(key) || key;
  const groups = (out.groups || []).map((g) => ({
    ...g,
    ...(g.offer !== undefined && titles.has(g.offer) ? { offer: title(g.offer) } : {}),
    latest: (g.latest || []).map((l) => ({ ...l, offers: (l.offers || []).map(title) })),
  }));
  const { site: _site, ...rest } = out;
  return { ...rest, groups, note: SOURCE_NOTE, ...(out.more ? { more_note: 'There were more enquiries in this time than one count reads: these are the newest. Ask for a shorter time to count the rest.' } : {}) };
}

// ---- the list ---------------------------------------------------------------

export const TOOLS = [
  {
    name: 'get_site', title: 'Read the site', scope: SCOPES.read, annotations: READ,
    description: 'Start here. Returns an overview of the client\'s website as it stands in the draft: every page and post with its address, the menu, the footer links, contact details, topics, people, who signs a post that names no author (posts.signed_by_default), the forms a page can carry, which version is live and what has changed since. Use get_page or get_post for the words of one page or post.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (ctx) => getSite(ctx),
  },
  {
    name: 'get_page', title: 'Read a page', scope: SCOPES.read, annotations: READ,
    description: 'Returns one page of the draft with all its words: title, description, headline, opening lines, main text (Markdown), questions and answers, and the pictures it shows. Path "/" is the home page, which is made of named sections instead of one main text. Read a page before changing it.',
    inputSchema: { type: 'object', properties: { path: str('The page\'s address as get_site lists it, such as /about/. "/" is the home page.') }, required: ['path'], additionalProperties: false },
    run: (ctx, args) => read(ctx, 'page', args),
  },
  {
    name: 'get_post', title: 'Read a post', scope: SCOPES.read, annotations: READ,
    description: 'Returns one post (blog article) of the draft: title, description, dates, topics, author, summary box, questions and answers, and its main text in Markdown. Read a post before correcting it.',
    inputSchema: { type: 'object', properties: { slug: str('The post\'s slug as get_site lists it (the last part of its address).') }, required: ['slug'], additionalProperties: false },
    run: (ctx, args) => read(ctx, 'post', args),
  },
  {
    name: 'list_images', title: 'List the pictures', scope: SCOPES.read, annotations: READ,
    description: 'Lists every picture in the site\'s library with its name, size, description and the pages it is shown on. Use it to find the name of "that photo" before swap_image.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (ctx) => read(ctx, 'images', {}),
  },
  {
    name: 'find_text', title: 'Find words on the site', scope: SCOPES.read, annotations: READ,
    description: 'Searches the whole draft (pages, posts, home page sections and settings) for a word or phrase and says where it appears. Use it to find which page says something, or to make sure an old phone number, price or name is gone everywhere. It reads the draft, not the live site (get_site says whether the two differ). It also searches the few words the studio set for the site (the home page\'s list of services, for example) and marks them: no tool here changes those. Capitals are ignored; otherwise it needs the exact characters, so try a phone number in each way it may be written.',
    inputSchema: { type: 'object', properties: { text: str('The word or phrase to look for. Capitals are ignored.', { minLength: 1, maxLength: 200 }) }, required: ['text'], additionalProperties: false },
    run: findText,
  },
  {
    name: 'get_history', title: 'Read the version history', scope: SCOPES.read, annotations: READ,
    description: 'Lists the site\'s versions, newest first: what each one changed, when, by which account and through which assistant, which version is live now and which were live before. Use it to answer "what changed?" and to find the version to go back to with undo.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many versions to return. Default 20.' }, before: { type: 'integer', minimum: 2, description: 'Return versions older than this one.' } }, additionalProperties: false },
    run: getHistory,
  },
  {
    name: 'leads_by_source', title: 'Count the enquiries by what brought them', scope: SCOPES.read, annotations: { ...READ, idempotentHint: false },
    description: 'Counts the enquiries that the site\'s forms took in a time (the last 30 days unless said), grouped by what brought each one: a campaign link (its tags), a search engine, a social network, an AI assistant, another site\'s link, or direct. by "campaign", "landing" (the first page of the visit), "page" (the page the form was on) or "offer" (what the form asked for) groups them another way. Each group lists its newest few enquiries with their time, source and pages. It gives no names or email addresses unless include_contacts is true: ask for them only when the client wants to know who wrote, and say that they are personal details. It never gives what a visitor wrote. Enquiries whose visitors did not allow their source to be kept are counted apart, under "Not recorded"; say so when you report the numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 1095, description: 'Count the enquiries of the last this many days. Default 30. Leave it out when giving from and to.' },
        from: str('The first day to count, as YYYY-MM-DD (UTC).', { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
        to: str('The day after the last day to count, as YYYY-MM-DD (UTC). Default: tomorrow.', { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
        by: { type: 'string', enum: ['channel', 'campaign', 'landing', 'page', 'offer'], description: 'How to group them. Default "channel": where the visitor came from.' },
        latest: { type: 'integer', minimum: 0, maximum: 10, description: 'How many of the newest enquiries each group lists. Default 3.' },
        include_contacts: { type: 'boolean', description: 'true to list the name and email address of each enquiry listed. Default false.' },
      },
      additionalProperties: false,
    },
    run: leadsBySource,
  },
  {
    name: 'edit_page', title: 'Change, add or remove a page', scope: SCOPES.write, annotations: DRAFT,
    description: `Changes a page of the draft, makes a new page, or takes a page off the site. ${FLOW} Text is plain words or Markdown; HTML and script are refused. Give only what should change; everything else stays. For a small correction use replace_text rather than resending the whole body. The home page is path "/": its big headline is "headline", and its other sections are changed through "sections" (get_page with path "/" shows them). action "create" makes a new page (needs title and description; name lead_offer to put a form on it); action "remove" takes a page off the site and removes the links to it; action "restore" brings a removed page back. To put the site back the way it was, do not retype old words: use undo.`,
    inputSchema: {
      type: 'object',
      properties: {
        path: str('The page\'s address, such as /about/. "/" is the home page. For a new page, the address it should get, such as /spring-offer/ (lower-case words with hyphens).'),
        action: { type: 'string', enum: ['change', 'create', 'remove', 'restore'], description: 'Default "change".' },
        template: { type: 'string', enum: ['landing', 'service', 'legal'], description: 'Only with action "create". landing: words with, if lead_offer is named, a form beside them (the usual choice for an offer or campaign page). service: a service the business sells. legal: plain text. Default landing.' },
        title: str('The page\'s name, as shown in the browser tab, in search results and in breadcrumbs.'),
        description: str('One or two sentences shown under the title in search results: 50 to 170 characters, plain words.'),
        headline: str('The big heading at the top of the page. Words between *stars* are shown with emphasis. Defaults to the title.'),
        lead: str('The opening lines under the headline.'),
        eyebrow: str('The few small words above the headline, such as "Service" or "Spring offer".'),
        body: str('The page\'s main text in Markdown: ## headings, paragraphs, lists, links, **bold**. It replaces the whole main text. Do not repeat the headline in it. Not for the home page.'),
        replace_text: replaceList,
        add_faq: faqList('Questions and answers to add to the page\'s question list. The ones that are there stay.'),
        remove_faq: { type: 'array', items: str('The question to remove, as it stands.'), description: 'Questions to take out of the page\'s question list.' },
        lead_offer: nullable(str('The key of the form to show on the page, from form_offers in get_site (for example the key of "Book a survey call"). null removes the form.')),
        sections: { type: 'object', description: 'Home page only. Changes fields of its sections: { "<section>": { "<field>": value } }, with the section and field names that get_page with path "/" returns. Only the fields named change. The main picture is { "hero": { "image": { "src": "<library name>", "alt": "<what it shows>" } } }, or { "hero": { "image": null } } to take it out; a new photo goes in through swap_image with page "/".', additionalProperties: { type: 'object' } },
        redirect_to: str('Only with action "remove": an existing page to send visitors of the old address to, such as /energy-audit/. Without it they see the "page not found" page.'),
        note,
      },
      required: ['path'], additionalProperties: false,
    },
    run: (ctx, args) => write(ctx, 'edit_page', args),
  },
  {
    name: 'save_post', title: 'Write, change or remove a post', scope: SCOPES.write, annotations: DRAFT,
    description: `Writes a new post (blog article) into the draft, changes one, or removes one. ${FLOW} So "post it today", in which the client asks for it to go out, is three calls: save_post, then preview, then publish once the check passed. Leave "slug" out to write a new post: it then needs title, description, body and topics, it is dated today, and it appears first in the posts list and in the feeds once published. Give "slug" to change a post; for a small correction use replace_text, which leaves the rest untouched. The body is Markdown; HTML and script are refused. The date a post was first published never changes; the "updated" date moves to today by itself.`,
    inputSchema: {
      type: 'object',
      properties: {
        slug: str('The slug of the post to change or remove, as get_site lists it. Leave out to write a new post.'),
        title: str('The post\'s headline. A new post gets its address from it.'),
        description: str('One or two sentences that say what the post tells the reader; shown under the headline and in search results. 50 to 170 characters, plain words.'),
        body: str('The whole text in Markdown. Open with a paragraph, then use ## headings for the sections. Do not repeat the title in it. Links: [words](/about/) or [words](https://example.com). Pictures only from the library: ![what it shows](image-name).'),
        topics: { type: 'array', items: str('A topic\'s slug or name, from topics in get_site.'), minItems: 1, description: 'One or more of the site\'s topics.' },
        author: nullable(str('The id or name of a person from people in get_site, or "team" for the editorial team. Leave it out for a new post to be signed as get_site\'s posts.signed_by_default says: by the person the site\'s brief names, where the client said they sign the articles, else by the team. null takes a post\'s own author away, so that it is signed that way too.')),
        reviewer: nullable(str('The id or name of the person who checked the post, if any.')),
        in_short: nullable({ type: 'object', description: 'The summary box at the top of the post.', properties: { text: str('One or two sentences.'), points: { type: 'array', items: str('One short point.') } }, required: ['text'], additionalProperties: false }),
        add_faq: faqList('Questions and answers shown at the end of the post.'),
        remove_faq: { type: 'array', items: str('The question to remove, as it stands.') },
        lead_offer: nullable(str('The key of the form offer to show in the post, from form_offers in get_site.')),
        image: nullable(str('A picture from the library (list_images) to show when the post is shared.')),
        image_description: str('What that picture shows.'),
        replace_text: replaceList,
        date: str('Only for a new post: the day it was published, as 2026-03-09, today or earlier. Default today. A later day is refused: there is no scheduled publishing.'),
        remove: { type: 'boolean', description: 'true takes the post (named by slug) off the site.' },
        redirect_to: str('Only with remove: an existing page to send visitors of the old address to.'),
        note,
      },
      additionalProperties: false,
    },
    run: (ctx, args) => write(ctx, 'save_post', args),
  },
  {
    name: 'swap_image', title: 'Swap or add a picture', scope: SCOPES.write, annotations: { ...DRAFT, openWorldHint: true },
    description: `Replaces a picture on the site with a new one, or adds a picture to the library. ${FLOW} This tool cannot receive a file dropped into the chat. The new photo comes one of three ways: a web address (from_url, an https:// link to the image file itself); a photo the client sent from their own phone or computer through a link from request_upload (from_upload, the id request_upload returned); or a picture the library already has (from_library). Give exactly one. "description" is always needed: one sentence saying what the picture shows. "current" is the name of the picture to replace (list_images and get_page show the names). If the client names a page, give "page" so the picture changes on that page only; without "page" it changes everywhere it is shown. Leave "current" out to only add the photo to the library. The home page's main picture (the big one on its first screen) is put in, or changed, with page "/" and no "current", whether the space is empty or not; it must be a JPEG, PNG or WebP photo at least 640 pixels wide, and a design whose first screen has no place for a picture refuses it. To take the main picture out, use edit_page. Photos only: JPEG, PNG, WebP or GIF, up to 8 MB.`,
    inputSchema: {
      type: 'object',
      properties: {
        current: str('The library name of the picture to replace, such as img/site-survey.jpg.'),
        page: str('Where to swap it: a page\'s address such as /about/ ("/" for the home page) or a post\'s slug. Leave out to swap it everywhere. "/" without "current" puts the photo in as the home page\'s main picture.'),
        from_url: str('The web address of the new photo, starting with https://. It must return the image file itself.'),
        from_library: str('Instead of from_url: the name of a picture already in the library.'),
        from_upload: str('Instead of from_url: the upload_id that request_upload returned, once the client has sent the photo through its link.'),
        description: str('What the new picture shows, in one sentence. Used as its text alternative.', { minLength: 5, maxLength: 300 }),
        note,
      },
      required: ['description'], additionalProperties: false,
    },
    run: doSwapImage,
  },
  {
    name: 'request_upload', title: 'Get a link for the client to send a photo', scope: SCOPES.write, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: 'Makes a one-time link where the client can send a photo from their own phone or computer. Use it when the client has the photo as a file (in their camera roll, on their computer, or dropped into this chat) and not at a web address: a file in the chat does not reach this server, the link does. Show the client the link and ask them to open it, choose the photo and press "Send the photo". When they say it is sent, call swap_image with from_upload set to the upload_id returned here. The page refuses a file that is not a usable photo or is too big, and the client can try again on the same link; only a photo it accepts is kept, and swap_image says which. The link takes one photo and runs out after 30 minutes; a sent photo is kept 24 hours for swap_image. Nothing on the site changes until swap_image, and nothing public until publish.',
    inputSchema: { type: 'object', properties: { what: str('Optional: a few plain words for the upload page saying what the photo is for, such as "The new photo for the About page".', { maxLength: 120 }) }, additionalProperties: false },
    run: requestUpload,
  },
  {
    name: 'update_settings', title: 'Change contact details, menu and other settings', scope: SCOPES.write, annotations: DRAFT,
    description: `Changes site-wide settings in the draft: contact details (phone, email, address), the top menu, the footer links, social links, the people and topics lists, the wording of form offers, and the next step each kind of page offers. ${FLOW} Give only what should change. For the menu, add_menu_link and remove_menu_link change one entry and leave the rest as it is; "navigation" replaces the whole menu. Contact details appear on every page and in the data search engines read, so changing them here changes them everywhere. The design, the site's address, where forms are sent, tracking and forwarding rules cannot be changed here.`,
    inputSchema: {
      type: 'object',
      properties: {
        contact: { type: 'object', description: 'Contact details. Give only the fields that change; null removes one.', properties: { email: nullable(str('Email address.')), telephone: nullable(str('Phone number, written the way the site should show it.')), street: nullable(str('Street and number.')), locality: nullable(str('Town or city.')), region: nullable(str('County, state or region.')), postal_code: nullable(str('Postcode.')), country: nullable(str('Two-letter country code, such as GB.')), area_served: nullable(str('The area the business serves, in words.')) }, additionalProperties: false },
        social_links: { type: 'array', items: str('A full https:// address of the business\'s profile.'), description: 'The business\'s profiles on other sites. Replaces the list.' },
        notice: nullable(str('A short line shown at the foot of every page. null removes it.')),
        add_menu_link: { type: 'object', description: 'Adds one entry to the top menu.', properties: { label: str('The words shown in the menu.'), href: str('Where it leads: a page such as /audit-checklist/, or a full https:// address.'), after: str('The label of the entry it should come after. Default: at the end.'), before: str('Or the label of the entry it should come before.'), under: str('To put it in a drop-down: the label of the top entry it belongs under.') }, required: ['label', 'href'], additionalProperties: false },
        remove_menu_link: str('The label of the menu entry to remove.'),
        navigation: { type: 'array', description: 'The whole top menu, in order. Replaces it. Prefer add_menu_link or remove_menu_link for one change.', items: { type: 'object', properties: { label: str('The words shown.'), href: str('Where it leads.'), children: { type: 'array', items: linkItem, description: 'Entries of its drop-down.' } }, required: ['label', 'href'], additionalProperties: false } },
        footer_columns: { type: 'array', description: 'The footer\'s link columns. Replaces them all.', items: { type: 'object', properties: { title: str('The column\'s heading.'), links: { type: 'array', items: linkItem } }, required: ['title', 'links'], additionalProperties: false } },
        people: { type: 'array', description: 'Adds or changes people of the business (matched by id; a new person needs name and job_title). remove: true takes one out.', items: { type: 'object', properties: { id: str('The person\'s id from get_site. Leave out for a new person.'), name: str('Full name.'), job_title: str('Role.'), bio: str('One or two sentences.'), remove: { type: 'boolean' } }, additionalProperties: false } },
        topics: { type: 'array', description: 'Adds or changes topics for posts (matched by slug; a new topic needs name and description).', items: { type: 'object', properties: { slug: str('The topic\'s slug from get_site. Leave out for a new topic.'), name: str('The topic\'s name.'), description: str('What posts on this topic are about: 50 to 170 characters.') }, additionalProperties: false } },
        lead_offers: { type: 'array', description: 'Changes the wording of an existing form offer.', items: { type: 'object', properties: { key: str('The offer\'s key from form_offers in get_site.'), title: str('Its heading.'), text: str('Its one or two sentences.'), button: str('The words on its button.') }, required: ['key'], additionalProperties: false } },
        posts_section: { type: 'object', description: 'The heading and description of the posts list.', properties: { title: str('Its name, such as Insights or Blog.'), description: str('50 to 170 characters.') }, additionalProperties: false },
        next_steps: {
          type: 'object',
          description: `The next step a page offers, by the kind of page. Each page offers the first two steps of its kind's list that lead somewhere other than itself and what it already shows; every visitor sees the same, and nothing about them is kept. A step is ${NEXT_WORDS.join(', ')}, or a page's address such as /about/: primary is the site's main action (such as booking a call), secondary its lighter one (such as a guide), service the service the page is about, method the page that shows how the business works. after_download, after_newsletter and after_enquiry are the thank-you pages that follow each kind of form, which never offer again what that form asked for. A list replaces that kind's list; null puts back the usual one. Give only the kinds that change; get_site shows what is set.`,
          properties: {
            ...Object.fromEntries(NEXT_KINDS.map((k) => [k, nullable({ type: 'array', minItems: 1, maxItems: 4, items: { type: 'string' } })])),
            services: nullable({ type: 'object', description: 'Which service page an article on a topic leads to: the topic\'s slug from get_site, and the address of a service page. null removes one; null for the whole leads every article to the first service.', additionalProperties: nullable(str('The service page\'s address, such as /energy-audit/.')) }),
          },
          additionalProperties: false,
        },
        note,
      },
      additionalProperties: false,
    },
    run: (ctx, args) => write(ctx, 'update_settings', args),
  },
  {
    name: 'preview', title: 'Build and check the draft', scope: SCOPES.write, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: 'Builds the current draft into a complete site, runs the quality check on every page (speed, links, search data, feeds) and returns: the version number, an unlisted address where the built pages can be looked at (anyone who has it can open it: give it to the client only), what differs from the live site, and whether the check passed. It changes nothing a visitor sees. Call it when the client\'s request is complete, and show the client the address and what will change; the version number it returns is the only thing publish accepts. It can take up to a minute. The check may also name rules that only a person can judge (check.for_a_person): they do not stop a publish, but tell the client when the change could touch one.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: preview,
  },
  {
    name: 'publish', title: 'Make a previewed version public', scope: SCOPES.publish, annotations: LIVE,
    description: 'Makes one version of the site public: visitors see it at once. It takes only a version number that preview returned, and only if that preview\'s check passed; anything else is refused. Call it only on the client\'s word: when, in this conversation, they asked for the change to go out ("publish it", "post it today", "put it live", "go ahead") or said that changes may go live without asking them. A request for a change ("change the headline", "update the phone number") is not by itself that word: preview it, show the client the preview address and what will change, and ask whether to publish. If the client only asked to prepare or draft something, stop after preview and tell them where to look.',
    inputSchema: { type: 'object', properties: { version: { type: 'integer', minimum: 1, description: 'The version number that preview returned.' } }, required: ['version'], additionalProperties: false },
    run: publish,
  },
  {
    name: 'release_articles', title: 'Let waiting articles go live', scope: SCOPES.publish, annotations: LIVE,
    description: 'Gives the client\'s yes to articles that wait for it: those Yomli wrote for the site, and those taken from an expert\'s feed (set_article_feed) (get_site lists them under waiting_articles, with their ids). Each is written into the site, tried in a build, and goes live with it within a few minutes, unless the draft holds other changes the client has not published: then it goes live with their next publish. Call it only on the client\'s word, as publish is called: when they have read the article and said it may go out.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,80}$' }, description: 'The ids of the waiting articles, as get_site lists them.' } }, required: ['ids'], additionalProperties: false },
    run: releaseArticles,
  },
  {
    name: 'set_article_feed', title: 'Take an expert\'s articles from their feed', scope: SCOPES.publish, annotations: LIVE,
    description: 'Sets, changes or stops the feed (RSS, Atom or JSON Feed, at an https:// address) of the articles one of the site\'s experts writes elsewhere, such as on their author page on another site. The feed is read every few hours: each article it has not brought before is written into the site under that expert\'s name, cleaned and tried in a build like an article from Yomli, and goes live, or waits for the client\'s yes where that expert\'s own setting asks for it (or, where the expert has none, the site\'s). The first reading takes the ten newest; older ones never come, and an article is taken only once. Give feed_url to set or change it, null to stop it, or leave it out to see what is set and how the last reading went. Set an address only on the client\'s word, as publish is called: what the feed brings goes live without another question.',
    inputSchema: { type: 'object', properties: { feed_url: nullable(str('The feed\'s address, starting with https://. null stops taking articles from it.', { maxLength: 2000 })), expert: str('Whose articles: the expert\'s name or person id, as get_site lists the people. Needed only where the site has more than one expert.', { maxLength: 120 }) }, additionalProperties: false },
    run: setArticleFeed,
  },
  {
    name: 'undo', title: 'Go back to an earlier version', scope: SCOPES.write, annotations: LIVE,
    description: 'Returns the site to the content of an earlier version, by making a new draft version that equals it. Nothing is deleted and the step can itself be undone. Use it whenever a client wants something "back the way it was"; do not retype old words by hand. Everything changed after that version is undone together, so check get_history first: it shows each version and what it changed. If that would also take back a later change the client did not ask to undo (a post that is not published yet, say), tell the client before you call it. To take back one change and keep later ones, make the opposite change instead: an old picture stays in the library, so swap_image with from_library puts it back. With make_live true the live site also goes straight back to that version, exactly as it was built then; this works only for a version that was live before, and it changes the public site, so use it as publish is used: on the client\'s word. Without make_live only the draft changes, and preview and publish make it public. A version by "core roll-out" is the studio\'s: the live content rebuilt, unchanged, on a newer shared core; to take that back, undo to the version that was live before it with make_live true (where the draft had changes of its own, a second undo, without make_live, to the draft\'s newest version brings them back).',
    inputSchema: { type: 'object', properties: { to_version: { type: 'integer', minimum: 1, description: 'The earlier version whose content the site should have again.' }, make_live: { type: 'boolean', description: 'true also puts the live site back to that version at once. Only for a version that was live before. Default false.' }, note }, required: ['to_version'], additionalProperties: false },
    run: undo,
  },
];

export const scopesFor = (name, args) => {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return [];
  return name === 'undo' && args?.make_live === true ? [SCOPES.write, SCOPES.publish] : [tool.scope];
};

const OUTPUT = { type: 'object' };
export const toolList = () => TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, outputSchema: OUTPUT, annotations: { title, ...annotations } }));

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validators = new Map(TOOLS.map((t) => [t.name, ajv.compile(t.inputSchema)]));

function argumentProblems(name, args) {
  const v = validators.get(name);
  if (v(args)) return null;
  const tool = TOOLS.find((t) => t.name === name);
  const lines = v.errors.slice(0, 6).map((e) => {
    const at = e.instancePath ? `"${e.instancePath.slice(1).replace(/\//g, '.')}" ` : '';
    if (e.keyword === 'additionalProperties') return `${at}has "${e.params.additionalProperty}", which ${name} does not take${e.instancePath ? '' : `. It takes: ${Object.keys(tool.inputSchema.properties).join(', ') || 'no arguments'}`}`;
    if (e.keyword === 'required') return `${at}needs "${e.params.missingProperty}"`;
    if (e.keyword === 'enum') return `${at}must be one of: ${e.params.allowedValues.join(', ')}`;
    return `${at}${e.message}`;
  });
  return `${name} could not use those arguments: ${[...new Set(lines)].join('; ')}.`;
}

// What the client is told while their site's changes are paused: the reason, as the pause
// keeps it, and what still works.
const pausedMessage = (hold) => `Nothing was changed: ${hold.reason} Reading the site (get_site, get_page, get_post, list_images, find_text, get_history) still works, and the live site stays as it is.`;

const answer = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }], structuredContent: data });
const failure = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

export const hasTool = (name) => validators.has(name);

// Runs one tool. Faults in what the caller sent come back as a result marked
// isError, with words that say what to do instead; they are not protocol errors.
export async function callTool(name, args, ctx) {
  const tool = TOOLS.find((t) => t.name === name);
  // While the site's changes are paused (holds.js), every tool that is not a read refuses,
  // before it looks at its arguments: nothing is changed, built or sent.
  if (ctx.hold && tool.annotations.readOnlyHint !== true) return failure(pausedMessage(ctx.hold));
  const input = args ?? {};
  if (typeof input !== 'object' || Array.isArray(input)) return failure(`${name} takes its arguments as an object with named fields.`);
  const bad = argumentProblems(name, input);
  if (bad) return failure(bad);
  try {
    return answer(await tool.run(ctx, input));
  } catch (e) {
    if (e instanceof InputError) return failure(e.message);
    if (e instanceof StoreError) {
      if (e.code === 'conflict') return failure('The site was changed by someone else at the same moment. Read it again and repeat the change.');
      if (e.code === 'no_change') return failure('The site already says exactly that; nothing was changed.');
      if (e.code === 'no_version') return failure(e.message);
    }
    ctx.env.log?.({ level: 'error', tool: name, site: ctx.store.site.id, error: e.stack || String(e) });
    return failure('Something went wrong on the server while doing that, and nothing was changed. Try once more; if it happens again, the client should contact the studio.');
  }
}

export const INSTRUCTIONS = [
  'This server lets a client change their own website by asking: one site, the one their sign-in belongs to.',
  'Start with get_site. Changes (edit_page, save_post, swap_image, update_settings) go to a draft that visitors do not see. preview builds and checks the draft and returns a version number; publish makes that version public. undo returns to an earlier version; nothing is ever deleted.',
  'Nothing goes live without the client\'s word. After a change, call preview, show the client the preview address and what will change, and ask whether to publish. Call publish (or undo with make_live) when the client says so, or straight after a passing preview when the client\'s own words asked for it to go out ("post it today", "publish it", "put it live") or said you need not ask. Then say what went live. Text is plain words or Markdown: HTML and script are refused. A new photo comes as an https:// address, from the site\'s library, or from the client\'s own device through a link from request_upload, always with a description of what it shows.',
  'Of the addresses in the answers, public_address is the site\'s own and the one to give the client; preview_address and live_copy_address are where this server shows the built pages.',
].join(' ');
