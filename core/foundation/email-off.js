// A contact address that an assistant can read on the served page.
//
// Cloudflare's Email Address Obfuscation (on by default in a zone's Scrape Shield) rewrites
// every address it finds in a page's HTML as it is served: a mailto link's address becomes
// /cdn-cgi/l/email-protection#<code>, and an address in the text becomes "[email protected]",
// which a script in the visitor's browser turns back. A reader that runs no script, as an AI
// assistant's fetch does not, sees no address at all.
//
// Cloudflare documents its own exceptions: an address between <!--email_off--> and
// <!--/email_off--> is left as written, and so is one in the head, in script, noscript,
// textarea or xmp, or in any attribute but an a element's href. A response that is not HTML
// (llms.txt, the feeds) is never touched. So every page here wraps each address it shows in
// those two comments: the footer's and the contact page's by the block that writes them, and
// any other (an address typed into a page's words) by the pass below, over the finished page.
//
// cloudflareHides() reads a page as that rewrite would, and names each address it would hide.
// The build stops on one (core/foundation/invariants.js); the tests run it on every built page.
import { html, raw, fromRunStarts } from './util.js';

// Read from where a run of the address's first characters starts: tried from each character of
// a long run with no address in it (an article's code box), it read the rest of the run each time.
const ADDRESS = fromRunStarts(String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`, 'g', '[A-Za-z0-9._%+-]');
// A comment; the head, and the elements Cloudflare does not read, whole; a tag; text.
const TOKEN = /<!--[\s\S]*?-->|<head\b[^>]*>[\s\S]*?<\/head\s*>|<(script|style|noscript|textarea|xmp)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?[a-zA-Z][^>]*>|<![^>]*>|[^<]+|</g;
const SKIPPED = /^<(?:head|script|style|noscript|textarea|xmp)\b/i;
const OFF = /^<!--\s*email_off\s*-->$/i;
const ON = /^<!--\s*\/email_off\s*-->$/i;
const MAILTO = /\shref\s*=\s*(?:"\s*mailto:([^"?]*)|'\s*mailto:([^'?]*)|mailto:([^\s>?]*))/i;

export const EMAIL_OFF = '<!--email_off-->';
export const EMAIL_ON = '<!--/email_off-->';

// A mail link that Cloudflare leaves as written.
export const mailLink = (address, label = address) => html`${raw(EMAIL_OFF)}<a href="mailto:${address}">${label}</a>${raw(EMAIL_ON)}`;

// Every address in a page that the rewrite would hide: { address, at: 'link' | 'text' }.
export function cloudflareHides(page) {
  const found = [];
  let off = false;
  for (const [t] of String(page).matchAll(TOKEN)) {
    if (t.startsWith('<!--')) { if (OFF.test(t)) off = true; else if (ON.test(t)) off = false; continue; }
    if (off || SKIPPED.test(t)) continue;
    if (t.startsWith('<')) {
      const m = /^<a\b/i.test(t) && MAILTO.exec(t);
      if (m) found.push({ address: decodeURIComponent((m[1] ?? m[2] ?? m[3]).trim()), at: 'link' });
      continue;
    }
    for (const [a] of t.matchAll(ADDRESS)) found.push({ address: a, at: 'text' });
  }
  return found;
}

// The page with each address it shows wrapped, so that the rewrite leaves it: a mail link
// whole, from its opening tag to its closing one; an address in the text on its own.
// What is wrapped already is left as it is.
export function keepAddressesReadable(page) {
  let off = false;
  let inLink = false;
  return String(page).replace(TOKEN, (t) => {
    if (t.startsWith('<!--')) { if (OFF.test(t)) off = true; else if (ON.test(t)) off = false; return t; }
    if (off || SKIPPED.test(t)) return t;
    if (inLink) {
      if (/^<\/a\s*>$/i.test(t)) { inLink = false; return `${t}${EMAIL_ON}`; }
      return t;
    }
    if (t.startsWith('<')) {
      if (/^<a\b/i.test(t) && MAILTO.test(t)) { inLink = true; return `${EMAIL_OFF}${t}`; }
      return t;
    }
    return t.replace(ADDRESS, (a) => `${EMAIL_OFF}${a}${EMAIL_ON}`);
  });
}

// What Cloudflare serves in place of the page, as its documentation describes the rewrite: for
// the tests, which show an address that is not wrapped going missing, and a wrapped one staying.
export function cloudflareRewrite(page) {
  let off = false;
  const code = (a) => { const key = 0x5a; return key.toString(16).padStart(2, '0') + [...Buffer.from(a)].map((b) => (b ^ key).toString(16).padStart(2, '0')).join(''); };
  return String(page).replace(TOKEN, (t) => {
    if (t.startsWith('<!--')) { if (OFF.test(t)) off = true; else if (ON.test(t)) off = false; return t; }
    if (off || SKIPPED.test(t)) return t;
    if (t.startsWith('<')) {
      const m = /^<a\b/i.test(t) && MAILTO.exec(t);
      return m ? t.replace(MAILTO, ` href="/cdn-cgi/l/email-protection#${code((m[1] ?? m[2] ?? m[3]).trim())}"`) : t;
    }
    return t.replace(ADDRESS, (a) => `<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${code(a)}">[email&#160;protected]</a>`);
  });
}
