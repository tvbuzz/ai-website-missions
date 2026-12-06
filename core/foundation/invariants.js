// Rules every built page keeps, whatever the theme or the content. The build
// checks them on the finished HTML and stops on a miss, so a block or a
// site-owned section cannot quietly break the foundation.
import { validateGraph, extractJsonLd } from './jsonld/validate.js';
import { headFacts, headMisses } from './head-rules.js';
import { findLeaks, pageWords } from './leaks.js';
import { cloudflareHides } from './email-off.js';

// An address on the site itself: a path, an anchor or a query. Browsers read a backslash as a
// slash and drop tabs and line breaks, so "/\host/" is another host; neither may be in an address.
export const ownAddress = (value) => value === '' || (/^(\/(?![/\\])|#|\?)/.test(value) && !/[\\\u0000-\u001f\u007f]/.test(value));
const cleanAddress = (value) => !/[\\\u0000-\u001f\u007f]/.test(value);

const count = (s, re) => (s.match(re) || []).length;

export function checkPage(page, htmlText, site) {
  const p = [];
  const say = (m) => p.push(`${page.path}: ${m}`);
  if (count(htmlText, /<h1[\s>]/g) !== 1) say(`has ${count(htmlText, /<h1[\s>]/g)} h1 headings; a page has exactly one`);
  if (count(htmlText, /<main[\s>]/g) !== 1) say('needs exactly one main landmark');
  if (!htmlText.includes('<a class="skip" href="#main">')) say('has no skip link');
  if (!/<html lang="[a-z]{2}(-[A-Z]{2})?">/.test(htmlText)) say('does not state its language');
  if (!/<meta name="description" content="[^"]{20,}">/.test(htmlText)) say('has no description of at least 20 characters');
  for (const tag of htmlText.match(/<img\b[^>]*>/g) || []) {
    if (!/\swidth="\d+"/.test(tag) || !/\sheight="\d+"/.test(tag)) say(`has an image without its size: ${tag.slice(0, 80)}`);
    if (!/\salt="/.test(tag)) say(`has an image without alt text: ${tag.slice(0, 80)}`);
  }
  if (count(htmlText, /fetchpriority="high"/g) > 1) say('marks more than one image as high priority');
  for (const tag of htmlText.match(/<script\b[^>]*>/g) || []) {
    if (/\ssrc=/.test(tag) && !/\s(defer|async)\b/.test(tag) && !/type="module"/.test(tag)) say(`loads a script that blocks rendering: ${tag}`);
    if (!/\ssrc=/.test(tag) && !/type="application\/(ld\+)?json"/.test(tag)) say('has an inline script; scripts are files, so the content-security header can stay strict');
  }
  // Markup is read tag by tag. Text between tags is always escaped, so a tag is
  // what starts with "<"; an article that writes about <img src=x> has no such tag.
  const markup = htmlText.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
  const tags = markup.match(/<[a-z][^>]*>/gi) || [];
  // An attribute may follow a space, a slash or a closing quote: "<svg/onload=...>" is a handler too.
  const bare = (t) => t.replace(/"[^"]*"/g, '""');
  if (tags.some((t) => /[\s/"']on[a-z]+\s*=/i.test(bare(t)))) say('has an inline event handler');
  const odd = tags.find((t) => /^<[a-z][a-z0-9-]*\/[^>]/i.test(t) || /""[^\s/>]/.test(bare(t)));
  if (odd) say(`has a tag written as no page built here writes one: ${odd.slice(0, 60)}`);
  for (const tag of htmlText.match(/<script\b[^>]*>/g) || []) {
    const src = /\ssrc="([^"]*)"/.exec(tag)?.[1];
    if (/\ssrc=/.test(tag) && !(src && src.startsWith('/assets/'))) say(`loads a script that is not one of the site's own files: ${tag}`);
  }
  // Every address in the page: the site's own, a web address, mail or telephone. Never a script or data address.
  for (const tag of tags) {
    for (const [, name, value] of tag.matchAll(/[\s/"'](href|src|action|formaction|poster|xlink:href)\s*=\s*"([^"]*)"/gi)) {
      const own = ownAddress(value);
      const ok = /^(src|poster)$/i.test(name) ? own : own || (/^(https?:\/\/|mailto:|tel:)/i.test(value) && cleanAddress(value));
      if (!ok) say(`has the address ${name}="${value.slice(0, 80)}", which is not allowed there`);
      // A field that was not there, put into an address: "/img-undefined.jpg", "/topics/null/".
      const piece = /(?:^|[/._=-])(undefined|null|NaN)(?=[/._?#&=-]|$)/.exec(value)?.[1];
      if (piece && !(page.says || []).includes(piece.toLowerCase())) say(`has the address ${name}="${value.slice(0, 80)}", which holds "${piece}": a field that was not there was put into an address`);
    }
    for (const [, loose] of bare(tag).matchAll(/[\s/"'](?:href|src|action|formaction|poster|xlink:href)\s*=\s*([^"\s>][^\s>]*)/gi)) say(`has an address without quotes: ${loose.slice(0, 60)}`);
  }
  // An address that Cloudflare's email obfuscation would turn into "[email protected]" for a
  // reader that runs no script, as an AI assistant's fetch does not (foundation/email-off.js).
  const hidden = [...new Set(cloudflareHides(htmlText).map((h) => h.address))];
  if (hidden.length) say(`shows ${hidden.join(', ')} where Cloudflare's email obfuscation would hide ${hidden.length === 1 ? 'it' : 'them'} from a reader that runs no script: the build wraps every address in <!--email_off--> and <!--/email_off-->, and this one was not`);
  // A paragraph cannot hold a block: a browser ends it there and leaves empty paragraphs behind.
  const split = /<p\b[^>]*>(?:(?!<\/p>)[\s\S])*?<(figure|div|ul|ol|dl|table|section|article|h[1-6]|p|blockquote|form|pre)\b/.exec(markup);
  if (split) say(`has a paragraph that holds a <${split[1]}>, which a browser splits into empty paragraphs`);
  // An empty part is a field that was left out or lost. One that is hidden waits for a script to fill it.
  for (const [open, name] of markup.matchAll(/<(p|h[1-6]|li|dt|dd|figcaption|blockquote|button|label|summary|ul|ol|dl|table|section|nav)\b[^>]*>\s*<\/\1>/g)) {
    if (!/\shidden[\s>=]/.test(open) && !/\saria-label="[^"]+"/.test(open)) { say(`has an empty <${name}>`); break; }
  }
  // An id names one place on a page: a heading called "Main" must not take the id the skip link jumps to.
  const ids = new Map();
  for (const tag of [...tags, ...(htmlText.match(/<script\b[^>]*>/g) || [])]) { const id = /\sid="([^"]*)"/.exec(tag)?.[1]; if (id !== undefined) ids.set(id, (ids.get(id) || 0) + 1); }
  const twice = [...ids].find(([, n]) => n > 1);
  if (twice) say(`uses the id "${twice[0]}" ${twice[1]} times; an id names one place`);
  if (/<(iframe|object|embed|base|frame)\b/i.test(markup)) say('holds an element that pages built here never use (iframe, object, embed, base)');
  if (/<meta[^>]+http-equiv/i.test(markup)) say('holds a meta http-equiv tag');
  if (count(htmlText, /<style\b/g) > 1) say('has more than one style block');
  if (/<link[^>]+rel="stylesheet"[^>]+href="https?:/.test(htmlText)) say('loads a stylesheet from another host');
  for (const must of [site.urls.rssPath, site.urls.jsonFeedPath, site.urls.llmsPath]) {
    if (!htmlText.includes(`href="${must}"`)) say(`does not link ${must} in its footer`);
  }
  // The head: every tag the head builder writes, on this page too.
  const article = page.kind === 'article';
  for (const miss of headMisses(headFacts(htmlText), {
    url: page.kind === 'notfound' ? null : page.url, origin: site.origin, rss: site.urls.rss, jsonFeed: site.urls.jsonFeed,
    licence: site.urls.licence, siteName: site.name, article, ownFiles: true, noindex: Boolean(page.noindex),
  })) say(miss);
  // A site with a tracking tag gives every page the control that reopens the choice.
  if (site.tags?.length && !/<button\b[^>]*\sdata-privacy-choices[\s>]/.test(markup)) say('has no privacy-choices control, though the site sets a tracking tag');
  // Words only a program writes.
  for (const leak of findLeaks(pageWords(htmlText), page.says)) say(`shows "${leak.word}", which no text of the site holds: a field that is not text was printed (near "${leak.around}")`);
  const blocks = extractJsonLd(htmlText);
  if (blocks.length !== 1) say(`has ${blocks.length} schema blocks; a page has exactly one graph`);
  for (const b of blocks) {
    let doc;
    try { doc = JSON.parse(b); } catch { say('has schema that is not valid JSON'); continue; }
    for (const m of validateGraph(doc)) say(`schema: ${m}`);
  }
  return p;
}
