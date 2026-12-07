// The one adapter between Yomli's weekly articles and a site's own article files.
//
// Yomli hands over an article in its own shape (core/schema/yomli-article.schema.json). This
// file turns it into what every site already builds from: an article's front matter and a body
// of Markdown, cleaned. Nothing else in the core knows of Yomli, so if Yomli sends another
// shape, this is the file that changes.
//
// What the site decides, in its settings (site.json, "yomli"):
//   - whose articles it takes: each expert's Yomli account, and who that is on the site, a person
//     of site.json by id or the person written out. The name on the page comes from there, never
//     from the article;
//   - the topics an expert's articles go under;
//   - whether a new article goes live on arrival (the default) or waits for the client's yes.
import { validate } from '../load.js';
import { slugify, dayProblem } from '../util.js';
import { DESCRIPTION } from '../head-rules.js';
import { cleanBody, plainText, safeHttps } from './clean.js';

export const SYSTEM = 'yomli';
export const MAX_BODY = 400000;

// An article's address may not be one that the build gives to its lists.
const RESERVED_SLUGS = new Set(['page', 'topics', 'feed', 'index']);

// An article's own address, normalised, by which two copies of one article are found to be
// one, whatever their ids (core/articles-in.js): the copy Yomli hands over and the copy the
// expert's feed brings name the same address where the article was first published. Scheme,
// a leading "www.", the usual port, a closing "/", the fragment and the tracking marks that
// sharing adds (utm_*, fbclid, gclid and the like) say nothing of which article it is, and are
// left out; the other query marks stay, sorted. null for anything that is not a web address.
const TRACKING = /^(utm_[a-z_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|li_fat_id|trk|trackingid|ref|ref_src|source)$/i;
export function canonicalLink(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 2000 || /[\s<>"'`\\]/.test(text)) return null;
  let u;
  try { u = new URL(text); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || !u.hostname.includes('.')) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const port = u.port && !((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) ? `:${u.port}` : '';
  const pathPart = u.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '';
  const kept = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0));
  const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : '';
  return `${host}${port}${pathPart}${query}`;
}

// The articles in a handed-over file: one article, a list, or { articles: [...] }.
export function articlesIn(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object' && Array.isArray(data.articles)) return data.articles;
  if (data && typeof data === 'object' && !Array.isArray(data)) return [data];
  return null;
}

// The day of a date or a timestamp ("2026-11-30", "2026-11-30 09:00:00", "2026-11-30T09:00:00Z").
function dayOf(v) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(String(v ?? '').trim());
  return m && !dayProblem(m[1]) ? m[1] : null;
}

// A list, or the same list as JSON text; a text that cannot be read is left out, and said.
function jsonText(v, what, notes) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { notes.push(`its ${what} could not be read as JSON, and were left out`); return null; }
}

// A description the check takes: 50 to 170 characters. The dek, else the teaser, else the
// opening of the article; cut at a sentence's end where one falls in range, else at a word.
export function fitDescription(candidates) {
  const tried = candidates.map((c) => plainText(c)).filter(Boolean);
  const fit = (t) => {
    if (t.length <= DESCRIPTION.max) return t;
    const cut = t.slice(0, DESCRIPTION.max);
    const sentence = cut.match(/^.*[.!?](?=\s|$)/)?.[0];
    if (sentence && sentence.length >= DESCRIPTION.min) return sentence;
    return `${cut.slice(0, DESCRIPTION.max - 1).replace(/\s+\S*$/, '').replace(/[\s,;:.–—-]+$/, '')}…`;
  };
  for (const t of tried) if (t.length >= DESCRIPTION.min) return fit(t);
  const joined = tried.join(' ');
  return joined ? fit(joined) : '';
}

// Questions and answers: [{question, answer}] or [{q, a}].
function questionsOf(list) {
  if (!Array.isArray(list)) return [];
  return list.map((f) => (f && typeof f === 'object' ? { q: plainText(f.question ?? f.q), a: plainText(f.answer ?? f.a) } : null))
    .filter((f) => f && f.q && f.a);
}

// Sources, as links where they have an https address, and as words where they do not.
function sourcesOf(list) {
  if (!Array.isArray(list)) return [];
  return list.map((s) => {
    if (typeof s === 'string') { const href = safeHttps(s); return href ? { label: href, href } : null; }
    if (!s || typeof s !== 'object') return null;
    const href = safeHttps(s.url ?? s.href);
    const label = plainText(s.title ?? s.label ?? s.name ?? '') || href;
    return label ? { label, href } : null;
  }).filter(Boolean).slice(0, 20);
}

// An article's topics: Yomli's words that match a topic of the site, then the expert's own.
function topicsOf(article, expert, siteTopics) {
  const byWord = new Map();
  for (const t of siteTopics) { byWord.set(t.slug.toLowerCase(), t.slug); byWord.set(String(t.name).toLowerCase().trim(), t.slug); }
  const out = [];
  for (const w of Array.isArray(article.topics) ? article.topics : []) { const slug = byWord.get(String(w).toLowerCase().trim()); if (slug && !out.includes(slug)) out.push(slug); }
  for (const slug of expert.topics) if (!out.includes(slug)) out.push(slug);
  return out.slice(0, 4);
}

// The site's settings for Yomli, with what is wrong in them. A site with none takes no article.
export function yomliSettings(settings) {
  const y = settings.yomli;
  if (!y) return { experts: [], problems: [] };
  const topics = new Set((settings.topics || []).map((t) => t.slug));
  const people = new Set((settings.people || []).map((p) => p.id));
  const problems = [];
  const seen = new Set();
  for (const e of y.experts || []) {
    const acct = String(e.account);
    if (seen.has(acct)) problems.push(`site.json: yomli.experts names the account "${acct}" twice; each account is one expert`);
    seen.add(acct);
    if ((e.person == null) === (e.author == null)) problems.push(`site.json: the Yomli expert "${acct}" needs one of "person" (a person of site.json by id) or "author" (the person written out), and not both`);
    if (e.person != null && !people.has(e.person)) problems.push(`site.json: the Yomli expert "${acct}" names the person "${e.person}", and site.json has no such person`);
    if (e.reviewer != null && !people.has(e.reviewer)) problems.push(`site.json: the Yomli expert "${acct}" names the reviewer "${e.reviewer}", and site.json has no such person`);
    for (const t of e.topics || []) if (!topics.has(t)) problems.push(`site.json: the Yomli expert "${acct}" names the topic "${t}", and site.json has no such topic`);
  }
  return { experts: y.experts || [], publish: y.publish || 'on_arrival', problems };
}

// One handed-over article, made into a site's article: { ok, slug?, meta, body, notes } or
// { ok: false, why }. `settings` is the site's site.json.
export function fromYomli(article, settings) {
  const shape = validate('yomli-article.schema.json', article, 'the article');
  if (shape.length) return { ok: false, why: shape.slice(0, 4).join('; ') };
  const { experts, publish, problems } = yomliSettings(settings);
  if (problems.length) return { ok: false, why: problems.join('; ') };
  const id = String(article.id).trim();
  const account = String(article.account).trim();
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(id)) return { ok: false, why: `the id "${id.slice(0, 40)}" is not a plain id (letters, digits, ".", "_", ":" and "-", up to 80)` };
  if (!experts.length) return { ok: false, why: 'this site takes no Yomli article: its settings name no Yomli expert (site.json, "yomli")' };
  const expert = experts.find((e) => String(e.account) === account);
  if (!expert) return { ok: false, why: `this site takes no article from the Yomli account "${account.slice(0, 80)}": its settings do not name that account as one of its experts` };
  const notes = [];
  const title = plainText(article.title).slice(0, 200);
  if (!title) return { ok: false, why: 'its title is empty once markup is left out' };

  // A week's article is some thousands of words; a body far beyond that is no article, and would only cost time.
  if (article.body.length > MAX_BODY) return { ok: false, why: `its body is ${article.body.length} characters long; an article takes at most ${MAX_BODY}` };
  const bodyNotes = {};
  let body = cleanBody(article.body, article.body_format, bodyNotes);
  if (bodyNotes.dropped) notes.push(`${bodyNotes.dropped} element${bodyNotes.dropped === 1 ? '' : 's'} that run, frame or collect something left out of its body`);
  if (bodyNotes.pictures) notes.push(`${bodyNotes.pictures} picture${bodyNotes.pictures === 1 ? '' : 's'} left out: a site shows only pictures of its own`);
  if (bodyNotes.links) notes.push(`${bodyNotes.links} link${bodyNotes.links === 1 ? '' : 's'} that ${bodyNotes.links === 1 ? 'was' : 'were'} not plain https kept as words`);
  // A heading at the top that says the title again would stand under the page's own title.
  const top = /^#{1,6}[ \t]+(.+)\n*/.exec(body);
  if (top && plainText(top[1]).toLowerCase() === title.toLowerCase()) body = body.slice(top[0].length);
  if (!plainText(body)) return { ok: false, why: 'its body is empty once it is cleaned' };

  const sources = sourcesOf(jsonText(article.sources, 'sources', notes));
  if (sources.length) body += `\n\n## Sources\n\n${sources.map((s) => `- ${s.href ? `[${s.label.replace(/([\\[\]])/g, '\\$1')}](${s.href})` : s.label.replace(/^([#>+-]|\d+[.)])/, '\\$1')}`).join('\n')}`;

  const date = dayOf(article.live_at) || dayOf(article.written_for);
  if (!date) return { ok: false, why: 'it gives no day it was published (live_at or written_for)' };
  let updated = dayOf(article.updated_at) || date;
  if (updated < date) updated = date;

  const description = fitDescription([article.dek, article.teaser ?? article.summary, body]);
  if (description.length < DESCRIPTION.min) notes.push(`its description is ${description.length} characters, under the ${DESCRIPTION.min} the check asks for: Yomli gave no dek or teaser long enough`);
  const faq = questionsOf(jsonText(article.faq, 'questions and answers', notes));
  const why = plainText(article.why_it_matters);
  const link = canonicalLink(article.url);

  const meta = {
    title,
    description,
    date,
    updated,
    topics: topicsOf(article, expert, settings.topics || []),
    author: expert.person ?? { ...expert.author },
    ...(expert.reviewer ? { reviewer: expert.reviewer } : {}),
    ...(why ? { in_short: { text: why } } : {}),
    ...(faq.length ? { faq } : {}),
    yomli: { id, account, ...(link ? { link } : {}), ...(article.via === 'feed' ? { via: 'feed' } : {}) },
  };
  const slug = (slugify(plainText(article.slug || '')) || slugify(title)).slice(0, 80).replace(/-+$/, '') || `article-${slugify(id)}`;
  return { ok: true, id, account, slug: RESERVED_SLUGS.has(slug) ? `${slug}-article` : slug, meta, body, notes, publish: expert.publish || publish };
}
