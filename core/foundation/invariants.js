// Rules every built page keeps, whatever the theme or the content. The build
// checks them on the finished HTML and stops on a miss, so a block or a
// site-owned section cannot quietly break the foundation.
import { validateGraph, extractJsonLd } from './jsonld/validate.js';

const count = (s, re) => (s.match(re) || []).length;

export function checkPage(page, htmlText, site) {
  const p = [];
  const say = (m) => p.push(`${page.path}: ${m}`);
  if (count(htmlText, /<h1[\s>]/g) !== 1) say(`has ${count(htmlText, /<h1[\s>]/g)} h1 headings; a page has exactly one`);
  if (count(htmlText, /<main[\s>]/g) !== 1) say('needs exactly one main landmark');
  if (!htmlText.includes('<a class="skip" href="#main">')) say('has no skip link');
  if (!/<html lang="[a-z]{2}(-[A-Z]{2})?">/.test(htmlText)) say('does not state its language');
  if (page.kind === 'notfound' ? htmlText.includes('rel="canonical"') : !htmlText.includes(`<link rel="canonical" href="${page.url}">`)) say(page.kind === 'notfound' ? 'the not-found page must not name a canonical address' : 'has no canonical link to its own address');
  if (!/<meta name="description" content="[^"]{20,}">/.test(htmlText)) say('has no description of at least 20 characters');
  if (!/<title>[^<]{5,}<\/title>/.test(htmlText)) say('has no title');
  for (const tag of htmlText.match(/<img\b[^>]*>/g) || []) {
    if (!/\swidth="\d+"/.test(tag) || !/\sheight="\d+"/.test(tag)) say(`has an image without its size: ${tag.slice(0, 80)}`);
    if (!/\salt="/.test(tag)) say(`has an image without alt text: ${tag.slice(0, 80)}`);
  }
  if (count(htmlText, /fetchpriority="high"/g) > 1) say('marks more than one image as high priority');
  for (const tag of htmlText.match(/<script\b[^>]*>/g) || []) {
    if (/\ssrc=/.test(tag) && !/\s(defer|async)\b/.test(tag) && !/type="module"/.test(tag)) say(`loads a script that blocks rendering: ${tag}`);
    if (!/\ssrc=/.test(tag) && !/type="application\/(ld\+)?json"/.test(tag)) say('has an inline script; scripts are files, so the content-security header can stay strict');
  }
  const markup = htmlText.replace(/<script[\s\S]*?<\/script>/g, '');
  const tags = markup.match(/<[a-z][^>]*>/gi) || [];
  if (tags.some((t) => /\son[a-z]+\s*=/i.test(t.replace(/"[^"]*"/g, '""')))) say('has an inline event handler');
  for (const tag of htmlText.match(/<script\b[^>]*>/g) || []) {
    const src = /\ssrc="([^"]*)"/.exec(tag)?.[1];
    if (/\ssrc=/.test(tag) && !(src && src.startsWith('/assets/'))) say(`loads a script that is not one of the site's own files: ${tag}`);
  }
  // Every address in the page: the site's own, a web address, mail or telephone. Never a script or data address.
  for (const [, name, value] of markup.matchAll(/\s(href|src|action|formaction|poster)="([^"]*)"/gi)) {
    const own = /^(\/(?!\/)|#|\?)/.test(value) || value === '';
    const ok = /^(src|poster)$/i.test(name) ? own : own || /^(https?:\/\/|mailto:|tel:)/i.test(value);
    if (!ok) say(`has the address ${name}="${value.slice(0, 80)}", which is not allowed there`);
  }
  for (const [, bare] of markup.matchAll(/\s(?:href|src|action|formaction)=([^"\s>][^\s>]*)/gi)) say(`has an address without quotes: ${bare.slice(0, 60)}`);
  if (/<(iframe|object|embed|base|frame)\b/i.test(markup)) say('holds an element that pages built here never use (iframe, object, embed, base)');
  if (/<meta[^>]+http-equiv/i.test(markup)) say('holds a meta http-equiv tag');
  if (count(htmlText, /<style\b/g) > 1) say('has more than one style block');
  if (/<link[^>]+rel="stylesheet"[^>]+href="https?:/.test(htmlText)) say('loads a stylesheet from another host');
  for (const must of [site.urls.rssPath, site.urls.jsonFeedPath, site.urls.llmsPath]) {
    if (!htmlText.includes(`href="${must}"`)) say(`does not link ${must} in its footer`);
  }
  const blocks = extractJsonLd(htmlText);
  if (blocks.length !== 1) say(`has ${blocks.length} schema blocks; a page has exactly one graph`);
  for (const b of blocks) {
    let doc;
    try { doc = JSON.parse(b); } catch { say('has schema that is not valid JSON'); continue; }
    for (const m of validateGraph(doc)) say(`schema: ${m}`);
  }
  return p;
}
