// What a site whose forms carry "Not you?" keeps in a visitor's browser, as its privacy page
// names it.
//
// Only a site that greets a returning visitor (returning.js, greets) keeps any of this, and
// only its privacy page (legal.privacy in site.json) gets the list: the build adds it after
// the page's own words. A site as it comes keeps none of it, and its privacy page is, letter
// for letter, what it was. The list goes by the site's way, so that it names only what that
// site keeps:
//
//   the cookie         __Host-lv, set by the form function after a form (lead-handler.js)
//   lead-known         localStorage, the word "1", while the function knows this browser
//   lead-forgotten     localStorage, the mark of the last press of "Not you?"; read by every
//                      page with a form, and by every page where campaign tags are kept,
//                      with its copy in the page's entry of the tab's history
//   lead-campaign      sessionStorage, the campaign tags, the first page of the visit and the
//                      host of the site that led there, and the mark they went by; only
//                      where the site keeps campaign tags (campaign.js)
//   lead-campaign-cut  sessionStorage, the note that "Not you?" cut the tab: mark, time and
//                      the history entries' own keys; only where campaign tags are kept
//   lead-sent          localStorage, the offers asked for from this browser and the day of each;
//                      only where campaign tags are kept, by their rule, on a site that greets
//                      a returning visitor (campaign.js, sentOf)
//   consent            localStorage, the answer in the site's consent gate; only where it has one
//
// and, not in the browser but in every form, the hidden field that tells the function of the
// visitor's choice (choice.js). The words are in strings.js (S.kept): they say what is kept,
// for what and for how long, and nothing of what a law asks of the site, which is its owner's
// to settle.
import { html, slugify } from '../util.js';
import { S } from '../strings.js';
import { CHOICE_KEY } from '../consent/gate.js';
import { greets } from './returning.js';
import { waitsForYes } from './lead-form.js';
import { KEY, CUT_KEY, MARK_KEY, KNOWN_KEY, SENT_KEY } from './campaign.js';
import { CHOICE_FIELD } from './choice.js';
import { VISITOR_COOKIE } from './names.js';

// The lines of the list for a site: each a name, where it is kept, and what it is. Empty for a
// site that keeps none of it.
export function keptInBrowser(site) {
  if (!greets(site)) return [];
  const W = S.kept;
  const gate = (site.tags || []).length > 0;
  const tags = site.campaignTags && site.campaignTags !== 'none';
  const waits = waitsForYes(site);
  const way = (w, g, n) => (waits ? w : gate ? g : n);
  const lines = [
    { name: VISITOR_COOKIE, where: W.cookie, text: `${W.cookieText} ${way(W.cookieWaits, W.cookieGate, W.cookieNoGate)}` },
    { name: KNOWN_KEY, where: W.local, text: W.knownText },
    { name: MARK_KEY, where: W.local, text: `${W.markText} ${tags ? W.markReadAll : W.markReadForms} ${W.markWhy}` },
  ];
  if (tags) {
    lines.push({ name: KEY, where: W.session, text: `${W.tagsText} ${way(W.tagsWaits, W.tagsGate, W.tagsNoGate)}` });
    lines.push({ name: CUT_KEY, where: W.session, text: waits ? `${W.cutText} ${W.cutWaits}` : W.cutText });
    lines.push({ name: SENT_KEY, where: W.local, text: W.sentText });
  }
  if (gate) lines.push({ name: CHOICE_KEY, where: W.local, text: W.choiceText });
  return lines;
}

// The section the build adds to the privacy page's words, and its heading for a layout that
// lists the page's sections. Null for a site that keeps none of it. `taken` holds the ids the
// page's own headings use, so that this one is never the same.
export function keptSection(site, taken = []) {
  const lines = keptInBrowser(site);
  if (!lines.length) return null;
  const W = S.kept;
  const base = slugify(W.heading);
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  const gate = (site.tags || []).length > 0;
  // The field's name stands in the text once, as a name: it is shown as one.
  const [before, after] = (gate ? W.fieldGate : W.fieldNoGate).split(` named ${CHOICE_FIELD}.`);
  const body = html`
<h2 id="${id}">${W.heading}</h2>
<p>${W.intro}</p>
<ul class="kept">
${lines.map((l) => html`<li><p><strong><code>${l.name}</code></strong>, ${l.where}.</p><p>${l.text}</p></li>`)}
</ul>
<p>${before} named <code>${CHOICE_FIELD}</code>.${after}</p>${gate ? html`
<p>${W.others}</p>` : ''}`;
  return { html: String(body), heading: { id, text: W.heading } };
}
