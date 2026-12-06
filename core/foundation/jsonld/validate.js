// Checks one page's schema graph. The build runs it on every page and stops on a
// fault; the check command runs it again on what the browser actually received.
// It checks shape and wiring. It does not know schema.org's whole vocabulary.
import { unmarked } from '../unconfirmed.js';
import { dayProblem } from '../util.js';
import { BUSINESS_TYPES, isBusinessNode } from './business-types.js';

const PAGE = ['url', 'name', 'isPartOf'];
const REQUIRED = {
  ...Object.fromEntries(BUSINESS_TYPES.map((t) => [t, ['name', 'url']])),
  WebSite: ['name', 'url', 'publisher'],
  WebPage: PAGE, AboutPage: PAGE, ContactPage: PAGE, CollectionPage: PAGE,
  BreadcrumbList: ['itemListElement'],
  Service: ['name', 'provider'],
  Blog: ['name', 'url'],
  ItemList: ['itemListElement'],
  BlogPosting: ['headline', 'description', 'datePublished', 'dateModified', 'author', 'publisher', 'mainEntityOfPage', 'image'],
  Article: ['headline', 'description', 'dateModified', 'author', 'publisher', 'mainEntityOfPage'],
  FAQPage: ['mainEntity'],
  Person: ['name'],
};
const URL_KEYS = new Set(['url', 'item', 'license', 'publishingPrinciples', 'sameAs']);
const DATE_KEYS = new Set(['datePublished', 'dateModified']);
const isUrl = (s) => { try { return ['https:', 'http:'].includes(new URL(s).protocol); } catch { return false; } };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/.test(s) && !dayProblem(s) && !Number.isNaN(Date.parse(s));

export function validateGraph(doc, { requireSiteNodes = true } = {}) {
  const problems = [];
  if (!doc || typeof doc !== 'object') return ['The schema is not a JSON object'];
  if (doc['@context'] !== 'https://schema.org') problems.push('@context is not https://schema.org');
  const graph = doc['@graph'];
  if (!Array.isArray(graph) || !graph.length) return [...problems, '@graph is missing or empty'];

  const byId = new Map();
  for (const n of graph) {
    if (!n || typeof n !== 'object' || !n['@type']) { problems.push('A node has no @type'); continue; }
    if (!n['@id'] || !isUrl(n['@id'])) { problems.push(`A ${n['@type']} node has no absolute @id`); continue; }
    if (byId.has(n['@id'])) problems.push(`Two nodes share the id ${n['@id']}`);
    byId.set(n['@id'], n);
  }

  const walk = (v, key, where) => {
    if (v === null || v === undefined || v === '') { problems.push(`${where}: "${key}" is empty`); return; }
    if (Array.isArray(v)) { if (!v.length) problems.push(`${where}: "${key}" is an empty list`); v.forEach((x) => walk(x, key, where)); return; }
    if (typeof v === 'object') {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === '@id') { if (!byId.has(v['@id'])) problems.push(`${where}: "${key}" points at ${v['@id']}, which is not in the graph`); return; }
      for (const k of keys) if (!k.startsWith('@')) walk(v[k], k, where);
      return;
    }
    if (typeof v === 'string') {
      if (URL_KEYS.has(key) && !isUrl(v)) problems.push(`${where}: "${key}" is not an absolute address (${v})`);
      if (DATE_KEYS.has(key) && !isDate(v)) problems.push(`${where}: "${key}" is not an ISO date (${v})`);
    }
  };

  for (const n of byId.values()) {
    const types = [].concat(n['@type']);
    const where = `${types.join('/')} ${n['@id']}`;
    for (const t of types) for (const k of REQUIRED[t] || []) if (n[k] === undefined) problems.push(`${where}: "${k}" is missing`);
    for (const k of Object.keys(n)) if (!k.startsWith('@')) walk(n[k], k, where);
    if (types.includes('BreadcrumbList') || types.includes('ItemList')) {
      [].concat(n.itemListElement || []).forEach((it, i) => {
        if (it.position !== i + 1) problems.push(`${where}: list positions must run 1, 2, 3 (item ${i + 1} says ${it.position})`);
        if (types.includes('BreadcrumbList') && (!it.name || !it.item)) problems.push(`${where}: a crumb needs a name and an address`);
      });
    }
    if (types.includes('FAQPage')) for (const q of [].concat(n.mainEntity || [])) {
      if (q['@type'] !== 'Question' || !q.name || !q.acceptedAnswer?.text) problems.push(`${where}: each question needs a name and an answer with text`);
    }
    if (types.includes('BlogPosting') && unmarked(String(n.headline || '')).length > 110) problems.push(`${where}: the headline is longer than 110 characters`);
  }
  // The business may be an Organization or a more specific kind of one (a Restaurant).
  if (requireSiteNodes && ![...byId.values()].some(isBusinessNode)) problems.push('The graph has no Organization node (nor one of a more specific kind of business)');
  if (requireSiteNodes && ![...byId.values()].some((n) => [].concat(n['@type']).includes('WebSite'))) problems.push('The graph has no WebSite node');
  return problems;
}

export function extractJsonLd(htmlText) {
  const out = [];
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(htmlText))) out.push(m[1]);
  return out;
}
