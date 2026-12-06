// Campaign tags: the five tags (utm_...) of the link that brought a visitor, for the form
// they may send later. Whether a site keeps them in the browser, reads them from it and sends
// them with a form is a setting of the site. The build picks one of three ways from it:
//
//   'none'       A site as it comes, with no consent gate. No campaign tag is kept in the
//                browser, read from it or sent with a form. No page loads a script for them,
//                and the form's script holds no line about them.
//   'after_yes'  A site as it comes, with a consent gate (it sets a tracking tag). Nothing is
//                read, kept or sent until the visitor has said yes in the gate. After a yes the
//                tags are kept and sent; after a no, what was kept is taken away.
//   'unasked'    A site whose settings say that it serves only places with no consent rule
//                (serves.only_places_without_consent_rule in site.json). Tags are kept and
//                sent without asking, for a visitor who has made no choice. A visitor's no
//                holds here too: after one, nothing is read, kept or sent, and what was kept
//                is taken away.
//
// What counts as a no is said in choice.js, and is the same in both ways that keep tags: a
// decline in the site's consent gate, a browser that sends Global Privacy Control, and a gate
// whose script did not run. A site with no gate has nobody to decline to, so only the
// browser's signal can be a no there.
//
// Why the default waits: what a site as it comes does with campaign tags should not, of
// itself, call for a consent banner anywhere, and the European regulators' guidance on what
// a site keeps in or reads from a browser (EDPB Guidelines 2/2023 on Article 5(3) of the
// ePrivacy Directive, version 2 of 7 October 2024) reads that rule broadly: any information,
// any kind of storage, and links that carry a tag for tracking among them. It does not name
// campaign tags: that they fall under it is the careful reading that this default takes.
// Whether a place has such a rule, and what it asks of a site, is not judged here: it is the
// site owner's to settle, and the setting is how they say it.
//
// "Not you?" (returning.js, only on a site that asked for the cookie that recognises a
// returning visitor) cuts every tab of the browser off from the campaign tags it gathered
// before the press: what a tab kept is taken away, and a note is left in its storage
// (CUT_KEY) that says where it was cut. From then on the scripts of such a site read and keep
// only what the tab went to after the press, so that a new campaign link opened there counts
// again, and nothing of the earlier visitor's does. How each tab learns of a press, and what
// the note holds, is said at tabOf below.
//
// The scripts below are written into a site's files by the build. They are text here, so
// that a site ships only the lines of its own way.
import { CHOICE_FIELD, said } from './choice.js';
import { S } from '../strings.js';

export const KEY = 'lead-campaign';
export const CUT_KEY = 'lead-campaign-cut';
// The mark that each press of "Not you?" leaves in the browser's lasting storage (returning.js,
// which names it FORGOTTEN_KEY): a random number, new with every press, nothing of the person.
export const MARK_KEY = 'lead-forgotten';
// The note that the form function knew this browser, kept by the form's page (returning.js).
// The script of a page with no form takes it away when it asks for the browser to be forgotten.
export const KNOWN_KEY = 'lead-known';
export const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
export const MODES = ['none', 'after_yes', 'unasked'];
const NAMES = TAGS.map((t) => `'${t}'`).join(', ');
// The question for the visitor's choice, as it is written into a script, inside its function.
const ASK = said.toString().replace(/\n/g, '\n  ');

// Runs in the browser, in every script of a site whose forms carry "Not you?": the build
// writes this function, as it stands, into them. `K` names the three keys: `tags` (KEY),
// `cut` (CUT_KEY) and `mark` (MARK_KEY).
//
// Which press a tab went by. What a tab keeps carries the mark it was kept under (`by`, beside
// the tags, and only once a press has been made in this browser), and so does the note of a
// cut. A tab whose kept tags or note carry an older mark than the browser's gathered them
// before the last press, and is cut. So is a tab whose page saw the mark change while it
// stood open: the page of a tab on a page with no form hears the press at once (the storage
// event), and a page that the Back button brings back looks again. A page with a form that
// returning.js finds to be older than the last press asks for the same cut.
//
// What the note holds: the mark it went by (`by`), the time of the cut (`at`, by the same clock
// as the time a page's script started), and the keys of the entries of the tab's history that
// the tab went to after it (`now`: the browser's own random names for them, not their
// addresses). A page that a link or a typed address opened after the cut adds its own entry,
// and so does a link to a place in such a page; on a site that waits for a yes, only once the
// visitor has said it, since nothing is read before. The page that led to a page is read only
// in a browser where "Not you?" was never pressed: a tab opened from an earlier visitor's page
// carries no note. Any other
// entry is read as the earlier visitor's: one that stood at the press, one beyond a page of
// another site in the tab's history, one that Back or Reload brings back, and a link to a
// place in such a page. A browser with no list of the tab's addresses (an older Safari or
// Firefox) has only the page's own address to go by: it counts where the page was opened by
// a link or a typed address after the cut. A page that finds the tab's note out of date as it
// opens, having been opened afterwards by a link or a typed address, keeps its own address out
// of the cut.
//
// check(old): cuts the tab where it went by an older mark; `old`, this page is older than the
// last press, or was just pressed on (in a browser that keeps no mark, too). noted(): the tab
// was cut. pressed(): a press was made in this browser. note(): adds this page's entry to the note where the page came after the cut.
// may(key): whether an entry of the tab may be read, by its key; with none, this page. keep(tags):
// keeps the tags with the mark they went by.
export function tabOf(K) {
  const json = (k) => { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } };
  const mark = () => { try { return localStorage.getItem(K.mark) || ''; } catch { return ''; } };
  const here = () => { try { return navigation.currentEntry.key; } catch { return ''; } };
  const start = Date.now();
  const fresh = (cut) => { try { return performance.getEntriesByType('navigation')[0].type === 'navigate' && start >= cut.at; } catch { return false; } };
  let seen = mark();
  const write = (cut) => { try { sessionStorage.setItem(K.cut, JSON.stringify(cut)); } catch {} };
  const cut = (mine) => {
    try { sessionStorage.removeItem(K.tags); } catch {}
    write({ by: mark(), at: mine ? start : Date.now(), now: mine && here() ? [here()] : [] });
  };
  return {
    check(old) {
      const m = mark(), note = json(K.cut), kept = json(K.tags);
      if (old ? !m || note?.by !== m : m && note?.by !== m) {
        if (old || m !== seen) cut(false);
        else if (note || (kept && kept.by !== m)) cut(fresh({ at: 0 }));
      }
      seen = m;
    },
    noted: () => json(K.cut) !== null,
    pressed: () => mark() !== '',
    note() {
      const note = json(K.cut), key = here();
      if (note && key && fresh(note) && Array.isArray(note.now) && !note.now.includes(key)) write({ ...note, now: [...note.now, key] });
    },
    may(key = here()) {
      const note = json(K.cut);
      if (!note) return true;
      try { return key ? note.now.includes(key) || (key === here() && fresh(note)) : fresh(note); } catch { return false; }
    },
    keep(tags) { try { const m = mark(); sessionStorage.setItem(K.tags, JSON.stringify(m ? { ...tags, by: m } : tags)); } catch {} },
  };
}
// As it is written into a script, and the keys it is given there.
const TAB = tabOf.toString().replace(/\n/g, '\n  ');
export const TAB_KEYS = { tags: KEY, cut: CUT_KEY, mark: MARK_KEY };

// The note of the offers a visitor asked for from this browser, kept by the form's script in
// the browser's lasting storage under one key: each offer's key and the day it was asked for,
// nothing of the person. A later form for the same offer shows a thank-you line in its place,
// with a button to send it again (sentOf, below). Only on a site whose client asked to greet a
// returning visitor (returning.js, greets: off as a site comes), so that "Not you?" is there to
// take it away on a shared computer; and only where the campaign tags may be kept, by the same
// rule: a no, "Not you?" and Global Privacy Control take it away.
export const SENT_KEY = 'lead-sent';

// Runs in the browser, in the scripts of a site that keeps campaign tags, once the visitor's
// choice allows it: the build writes this function, as it stands, into them. What brought
// the visitor, beside the tags: the first page of this site in the visit (a path alone), and,
// read only on that first page, the host of the site whose link led there (a host alone,
// never its address). `may(key)`: whether an entry of the tab's history may be read (tabOf);
// `pressed()`: whether "Not you?" was pressed in this browser, after which the page that led
// to a page is not read. A browser with no list of the tab's addresses has only this page and
// the page that led here: this page is the first of the visit when no page of this site led
// to it.
export function visitOf(may, pressed) {
  const PATH = /^\/(?!\/)[A-Za-z0-9/_-]{0,300}$/;
  const own = (address) => { try { const u = new URL(address); return u.origin === location.origin && PATH.test(u.pathname) ? u.pathname : ''; } catch { return ''; } };
  let landing = '';
  let first = false;
  try {
    const all = navigation.entries();
    if (!all.length) throw new Error('no list');
    const at = all.findIndex((entry) => may(entry.key));
    if (at >= 0) { landing = own(all[at].url); first = at === navigation.currentEntry.index; }
  } catch {
    try { first = !document.referrer || new URL(document.referrer).origin !== location.origin; } catch { first = true; }
    if (first && may()) landing = own(location.href);
  }
  let from = '';
  if (first && !pressed()) {
    try { const u = new URL(document.referrer); if (u.origin !== location.origin && /^https?:$/.test(u.protocol)) from = u.hostname.toLowerCase().slice(0, 253); } catch { /* no page led here */ }
  }
  return { landing, from };
}
const VISIT = visitOf.toString().replace(/\n/g, '\n  ');

// Runs in the browser, in the form's script of a site that keeps campaign tags: a visitor who
// asked for a form's offers from this browser before sees, on a later page or visit, a line of
// thanks in that form's place, with the day, and a button that brings the form back. One small
// change for a returning visitor, with no cookie and nothing sent anywhere: the note stays in
// the browser (SENT_KEY). `mayKeep()`: whether the visitor's choice lets the form keep anything
// now; while it does not, nothing is noted, the note is taken away and every form shows as it
// came. A form that has no offer, or one of whose offers was not asked for, is left as it is.
// `W`: the words, { before, again }, with {date} in before.
export function sentOf(key, W, mayKeep) {
  const OFFER = /^[a-z0-9-]{1,60}$/;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const read = () => { try { const v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const offersOf = (form) => String(form.elements.offers?.value || '').split(',').filter((k) => OFFER.test(k));
  // The form's own lines go out of sight, and a line of its own takes their place; the greeting
  // with its "Not you?" (returning.js), which empties a form by its own lines, stays.
  const restore = (form, fields) => {
    delete form.dataset.sentShown;
    for (const line of fields.querySelectorAll('[data-sent-hid]')) { line.hidden = false; delete line.dataset.sentHid; }
    fields.querySelector('.lead-form__sent')?.remove();
  };
  const show = () => {
    // Before a yes nothing is read; a no takes the note away in the form's own reader, beside the
    // tags, so that no script reaches the storage before the visitor's choice allows it.
    const note = mayKeep() ? read() : {};
    for (const form of document.querySelectorAll('form[data-lead-form]')) {
      const fields = form.querySelector('[data-form-fields]');
      if (!fields) continue;
      const offers = offersOf(form);
      const days = offers.map((k) => note[k]);
      const day = offers.length && days.every((d) => typeof d === 'string' && DAY.test(d)) ? days.sort().at(-1) : '';
      if (!day) { if (form.dataset.sentShown) restore(form, fields); continue; }
      if (form.dataset.sentShown || form.dataset.sentAgain) continue;
      form.dataset.sentShown = '1';
      let when = day;
      try { when = new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }); } catch { /* the day as it is */ }
      for (const line of fields.children) if (!line.hidden && !line.matches('.lead-form__known, input[type=hidden], noscript')) { line.hidden = true; line.dataset.sentHid = '1'; }
      const line = document.createElement('p');
      line.className = 'lead-form__sent';
      line.textContent = `${W.before.replace('{date}', when)} `;
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'btn btn--ghost';
      again.textContent = W.again;
      again.addEventListener('click', () => { form.dataset.sentAgain = '1'; restore(form, fields); form.querySelector('input:not([type=hidden])')?.focus(); });
      line.append(again);
      fields.prepend(line);
    }
  };
  document.addEventListener('lead:submitted', (event) => {
    if (!mayKeep()) return;
    const note = read();
    for (const k of event.detail?.offers || []) if (OFFER.test(k)) note[k] = new Date().toISOString().slice(0, 10);
    try { localStorage.setItem(key, JSON.stringify(note)); } catch { /* storage is off: nothing is noted */ }
  });
  show();
  document.addEventListener('consent:change', show);
  // "Not you?" pressed here took the note away (returning.js): every form comes back.
  document.addEventListener('lead:forgotten', show);
  addEventListener('storage', (event) => { if (event.key === key || event.key === null) show(); });
  addEventListener('pageshow', (event) => { if (event.persisted) show(); });
}
const SENT = sentOf.toString().replace(/\n/g, '\n  ');

// The way of one site. `unasked` is the settings' own statement, `gate` whether the site has a consent gate.
export const campaignMode = ({ unasked = false, gate = false } = {}) => (unasked === true ? 'unasked' : gate ? 'after_yes' : 'none');

// The script of a page with no form. A site that keeps no tags has none. `forgets`: the
// site's forms carry "Not you?", so its scripts go by the note that a press leaves.
// `forgetAt`: the address of the site's form function, on a site that sets the cookie that
// recognises a returning visitor. A click on Decline on a page with no form then asks the
// function to forget the browser at once, as a page with a form does (returning.js), so that
// the cookie does not stay until the next form. Every site with a consent gate keeps tags in
// one way or the other, so every page where Decline can be clicked has this script or the
// form's. It adds some 340 bytes to this script before compression, some 130 after; the
// script is one file for the whole site, which the browser keeps after the first page.
export function pageScript(mode, { forgets = false, forgetAt = '' } = {}) {
  if (mode !== 'unasked' && mode !== 'after_yes') return null;
  const first = mode === 'unasked'
    ? '// On a page with no form: keeps the campaign tags of the link a visitor came by, for the form they may send later. Not after a no (a decline in the consent gate, or Global Privacy Control): then it reads and keeps nothing, and takes away what was kept.'
    : '// On a page with no form: keeps the campaign tags of the link a visitor came by, once they said yes in the consent gate. Until then it reads and keeps nothing; after a no it takes away what was kept.';
  return `${first}
(() => {
  ${ASK}
${forgets ? `  // "Not you?": which press this tab went by, and what it may read since (campaign.js, tabOf).
  const tabs = (${TAB})(${JSON.stringify(TAB_KEYS)});
` : ''}  const keep = () => {
    try {
      const choice = said();
${forgets ? `      if (choice === 'no') localStorage.removeItem('${SENT_KEY}');
` : ''}      if (choice === 'no') { sessionStorage.removeItem('${KEY}'); return; }
${mode === 'after_yes' ? `      if (choice !== 'yes') return;
` : ''}${forgets ? `      tabs.check();
      tabs.note();
      if (!tabs.may()) return; // this page's address is from before "Not you?" was pressed
` : ''}      const q = new URLSearchParams(location.search), found = {};
      for (const k of [${NAMES}]) { const v = (q.get(k) || '').trim(); if (v) found[k] = v.slice(0, 100); }
      // What brought the visitor beside the tags: the first page of the visit, and the site whose link led there.
      let kept = null;
      try { kept = JSON.parse(sessionStorage.getItem('${KEY}')); } catch { /* not ours */ }
      const save = (v) => ${forgets ? 'tabs.keep(v)' : `sessionStorage.setItem('${KEY}', JSON.stringify(v))`};
      if (!kept || typeof kept !== 'object') {
        const visit = (${VISIT})(${forgets ? 'tabs.may' : '() => true'}, ${forgets ? 'tabs.pressed' : '() => false'});
        const first = { ...found, ...(visit.landing ? { landing: visit.landing } : {}), ...(visit.from ? { from: visit.from } : {}) };
        if (Object.keys(first).length) save(first); // nothing to keep, nothing kept
      } else if (Object.keys(found).length && ![${NAMES}].some((k) => kept[k])) save({ ...kept, ...found });
    } catch { /* storage is off: nothing is kept here */ }
  };
  keep();
  document.addEventListener('consent:change', keep); // a click in the gate, a choice in another tab, or this page brought back by Back as it was
${forgets ? `  // "Not you?" pressed in another tab: this one is cut off at once, whatever the visitor's choice. And a page that Back brings back as it was looks again.
  addEventListener('storage', (event) => { if (event.key === '${MARK_KEY}') tabs.check(); });
  addEventListener('pageshow', (event) => { if (event.persisted) tabs.check(); });
  addEventListener('hashchange', keep); // a link to a place in this page: a new entry in the tab's history
` : ''}${forgetAt ? `  // A no: the form function forgets this browser now.
  let was = said();
  document.addEventListener('consent:change', () => {
    const now = said();
    if (now === 'no' && was !== 'no') fetch(${JSON.stringify(String(forgetAt))}, { method: 'DELETE', keepalive: true }).then((r) => { if (r.ok) localStorage.removeItem('${KNOWN_KEY}'); }).catch(() => {});
    was = now;
  });
` : ''}})();
`;
}

// The lines of the form's script that ask for the visitor's choice. They stand inside its
// function, ahead of the lines that go by it.
function asker(tells) {
  return `  // The visitor's choice: "no" after a decline in the consent gate, with Global Privacy Control,
  // or where the gate's script did not run; "yes" after an accept; nothing while they have not
  // chosen, and on a site with no gate. Asked anew each time: a page that the Back button
  // brings back as it was must go by the choice as it stands now.
  ${ASK}
${tells ? `  // A form tells the form function of the choice, in a field that it comes with: "yes" or "no"
  // once the visitor has chosen, and otherwise the word that the field came with.
  const tell = (form) => { const field = form.elements['${CHOICE_FIELD}']; return field ? (field.value = said() || field.defaultValue) : ''; };
` : ''}`;
}

// The lines of the form's script that find the tags. They stand inside its function.
function reader(mode, forgets) {
  const waits = mode === 'after_yes';
  return `  // The campaign tags of the first address of this visit that carried any. A page with no form
  // keeps them with campaign.js (same key, same names). Where nothing was kept, they are looked
  // for in the tab's list of this site's addresses, in the page that led here, and in this page.
${waits ? `  // None of it before the visitor has said yes in the consent gate: until then nothing is read,
  // from storage, that list, the page that led here or this page's address, and nothing is kept.
` : `  // None of it after a no: then nothing is read, from storage, that list, the page that led here
  // or this page's address, nothing is kept, and what was kept is taken away.
`}${forgets ? `  // "Not you?" (returning.js): a press since this tab last went by it cuts the tab off, and from
  // then on only what the tab kept, and the addresses it went to, after the press are read
  // (campaign.js, tabOf). The page that led here is not read in a tab that was cut off.
  const tabs = (${TAB})(${JSON.stringify(TAB_KEYS)});
` : ''}  const KEY = '${KEY}';
  const TAGS = [${NAMES}];
  const pick = (get) => {
    const found = {};
    for (const k of TAGS) { const v = get(k); if (typeof v === 'string' && v.trim()) found[k] = v.trim().slice(0, 100); }
    return found;
  };
  const tagsOf = (address) => { try { const q = new URL(address).searchParams; return pick((k) => q.get(k)); } catch { return {}; } };
  const any = (tags) => Object.keys(tags).length > 0;
  // Whether what brought the visitor may go with a form now: the form says so to the form
  // function in its field "source", "recorded" or "withheld" (lead-handler.js).
  let allowed = false;
  const campaign = () => {
    const choice = said();
    allowed = false;
${forgets ? `    if (choice === 'no') try { localStorage.removeItem('${SENT_KEY}'); } catch { /* nothing was noted */ }
` : ''}    if (choice === 'no') { try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ } return {}; }
${waits ? `    if (choice !== 'yes') return {};
` : ''}    allowed = true;
${forgets ? `    // In a tab that was cut off, a form that falls back to a plain post carries an empty field,
    // so that the form function does not look in the address of this page.
    tabs.check();
    tabs.note();
    if (tabs.noted()) for (const form of document.querySelectorAll('form[data-lead-form]')) if (!form.elements.campaign) form.insertAdjacentHTML('beforeend', '<input type="hidden" name="campaign">');
` : ''}    let tags = {};
    let kept = {};
    try {
      kept = JSON.parse(sessionStorage.getItem(KEY)) || {};
      tags = pick((k) => kept[k]);
    } catch { /* storage is off, or holds something that is not ours */ }
    // The first page of the visit and the site that sent the visitor there, kept by the first
    // page that may keep them, or found from here.
    const visit = typeof kept.landing === 'string' ? { landing: kept.landing, from: typeof kept.from === 'string' ? kept.from : '' } : (${VISIT})(${forgets ? 'tabs.may' : '() => true'}, ${forgets ? 'tabs.pressed' : '() => false'});
    const withVisit = (t) => ({ ...t, ...(visit.landing ? { landing: visit.landing } : {}), ...(visit.from ? { from: visit.from } : {}) });
    const fresh = typeof kept.landing !== 'string';
    if (any(tags)) {
      ${forgets ? 'if (fresh) tabs.keep(withVisit(tags));' : `if (fresh) try { sessionStorage.setItem(KEY, JSON.stringify(withVisit(tags))); } catch { /* storage is off */ }`}
      return withVisit(tags);
    }
    const seen = [];
    try { for (const entry of navigation.entries()) ${forgets ? 'if (tabs.may(entry.key)) ' : ''}seen.push(entry.url); } catch { /* a browser with no such list: an older Safari or Firefox */ }
    try { if (${forgets ? '!tabs.pressed() && ' : ''}new URL(document.referrer).origin === location.origin) seen.push(document.referrer); } catch { /* no page led here */ }
    ${forgets ? 'if (tabs.may()) ' : ''}seen.push(location.href);
    for (const address of seen) { tags = tagsOf(address); if (any(tags)) break; }
    ${forgets ? 'if ((any(tags) || fresh) && any(withVisit(tags))) tabs.keep(withVisit(tags));' : `try { if ((any(tags) || fresh) && any(withVisit(tags))) sessionStorage.setItem(KEY, JSON.stringify(withVisit(tags))); } catch { /* storage is off: the next page with a form looks again */ }`}
    return withVisit(tags);
  };
  // Read now, while this page's address may carry them, and again when a form is sent: a page
  // that the Back button brings back as it was does not run this script a second time.
  campaign();
${forgets ? `  // A returning visitor: a form whose offer this browser asked for before shows a line of thanks
  // in its place (campaign.js, sentOf). By the same rule as the tags.
  (${SENT})(${JSON.stringify(SENT_KEY)}, ${JSON.stringify({ before: S.sentBefore, again: S.sentAgain })}, () => { const c = said(); return ${waits ? "c === 'yes'" : "c !== 'no'"}; });
` : ''}  // And when the gate says that the choice may have changed: ${waits ? 'a yes reads them, a no takes away what was kept' : 'a no takes away what was kept'}.
  document.addEventListener('consent:change', campaign);
${forgets ? `  addEventListener('hashchange', campaign); // a link to a place in this page: a new entry in the tab's history
` : ''}
`;
}

// The form's script for one site: the core's client.js with the site's lines written in at
// its two marks, or with both marks taken out for a site that has none. `tells`: the site's
// forms carry the field by which a form tells the form function of the visitor's choice
// (lead-form.js). `forgets`: they carry "Not you?".
const READER_MARK = /^ {2}\/\/:campaign-reader\b.*\n/m;
const SEND_MARK = /^ {6}\/\/:campaign-send\b.*\n/m;
export function formScript(source, mode, { tells = false, forgets = false } = {}) {
  if (!MODES.includes(mode)) throw new Error(`No such way to treat campaign tags: ${mode}`);
  for (const [name, mark] of [['//:campaign-reader', READER_MARK], ['//:campaign-send', SEND_MARK]]) {
    if (source.split(name).length !== 2 || !mark.test(source)) throw new Error(`The form's script must hold the line "${name}" once: the build writes the site's campaign tags in there, or leaves them out`);
  }
  const keeps = mode !== 'none';
  const asks = keeps || tells;
  return source
    .replace(READER_MARK, () => (asks ? asker(tells) : '') + (keeps ? reader(mode, forgets) : asks ? '\n' : ''))
    .replace(SEND_MARK, () => (keeps ? '      data.campaign = campaign();\n      data.source = allowed ? \'recorded\' : \'withheld\';\n' : '') + (tells ? '      data.consent = tell(form);\n' : ''));
}
