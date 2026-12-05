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
// returning visitor) cuts a tab off from its campaign tags: what was kept is taken away, and
// a note is left in the tab's storage (CUT_KEY). While the note stands, the scripts of such a
// site keep and send nothing from that tab, since nothing in its storage, its list of
// addresses or the page that led here can be told apart from the earlier visitor's.
//
// The scripts below are written into a site's files by the build. They are text here, so
// that a site ships only the lines of its own way.
import { CHOICE_FIELD, said } from './choice.js';

export const KEY = 'lead-campaign';
export const CUT_KEY = 'lead-campaign-cut';
// The note that the form function knew this browser, kept by the form's page (returning.js).
// The script of a page with no form takes it away when it asks for the browser to be forgotten.
export const KNOWN_KEY = 'lead-known';
export const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
export const MODES = ['none', 'after_yes', 'unasked'];
const NAMES = TAGS.map((t) => `'${t}'`).join(', ');
// The question for the visitor's choice, as it is written into a script, inside its function.
const ASK = said.toString().replace(/\n/g, '\n  ');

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
  const keep = () => {
    try {
      const choice = said();
      if (choice === 'no') { sessionStorage.removeItem('${KEY}'); return; }
${mode === 'after_yes' ? `      if (choice !== 'yes') return;
` : ''}${forgets ? `      if (sessionStorage.getItem('${CUT_KEY}')) return; // "Not you?" was pressed in this tab
` : ''}      const q = new URLSearchParams(location.search), found = {};
      for (const k of [${NAMES}]) { const v = (q.get(k) || '').trim(); if (v) found[k] = v.slice(0, 100); }
      if (Object.keys(found).length && !sessionStorage.getItem('${KEY}')) sessionStorage.setItem('${KEY}', JSON.stringify(found));
    } catch { /* storage is off: nothing is kept here */ }
  };
  keep();
  document.addEventListener('consent:change', keep); // a click in the gate, a choice in another tab, or this page brought back by Back as it was
${forgetAt ? `  // A no: the form function forgets this browser now.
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
`}  const KEY = '${KEY}';
  const TAGS = [${NAMES}];
  const pick = (get) => {
    const found = {};
    for (const k of TAGS) { const v = get(k); if (typeof v === 'string' && v.trim()) found[k] = v.trim().slice(0, 100); }
    return found;
  };
  const tagsOf = (address) => { try { const q = new URL(address).searchParams; return pick((k) => q.get(k)); } catch { return {}; } };
  const any = (tags) => Object.keys(tags).length > 0;
  const campaign = () => {
    const choice = said();
    if (choice === 'no') { try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ } return {}; }
${waits ? `    if (choice !== 'yes') return {};
` : ''}${forgets ? `    // "Not you?" was pressed in this tab: nothing of it is read again, and a form that falls
    // back to a plain post says so too, with an empty field, so that the form function does
    // not look in the address of this page either.
    try {
      if (sessionStorage.getItem('${CUT_KEY}')) {
        for (const form of document.querySelectorAll('form[data-lead-form]')) if (!form.elements.campaign) form.insertAdjacentHTML('beforeend', '<input type="hidden" name="campaign">');
        return {};
      }
    } catch { /* storage is off: no note could be left */ }
` : ''}    let tags = {};
    try {
      const kept = JSON.parse(sessionStorage.getItem(KEY)) || {};
      tags = pick((k) => kept[k]);
    } catch { /* storage is off, or holds something that is not ours */ }
    if (any(tags)) return tags;
    const seen = [];
    try { for (const entry of navigation.entries()) seen.push(entry.url); } catch { /* a browser with no such list: an older Safari or Firefox */ }
    try { if (new URL(document.referrer).origin === location.origin) seen.push(document.referrer); } catch { /* no page led here */ }
    seen.push(location.href);
    for (const address of seen) { tags = tagsOf(address); if (any(tags)) break; }
    try { if (any(tags)) sessionStorage.setItem(KEY, JSON.stringify(tags)); } catch { /* storage is off: the next page with a form looks again */ }
    return tags;
  };
  // Read now, while this page's address may carry them, and again when a form is sent: a page
  // that the Back button brings back as it was does not run this script a second time.
  campaign();
  // And when the gate says that the choice may have changed: ${waits ? 'a yes reads them, a no takes away what was kept' : 'a no takes away what was kept'}.
  document.addEventListener('consent:change', campaign);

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
    .replace(SEND_MARK, () => (keeps ? '      data.campaign = campaign();\n' : '') + (tells ? '      data.consent = tell(form);\n' : ''));
}
