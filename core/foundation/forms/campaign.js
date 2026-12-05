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
//                sent without asking, also for a visitor who said no in the gate.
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
// The scripts below are written into a site's files by the build. They are text here, so
// that a site ships only the lines of its own way.

export const KEY = 'lead-campaign';
export const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
export const MODES = ['none', 'after_yes', 'unasked'];
const NAMES = TAGS.map((t) => `'${t}'`).join(', ');

// The way of one site. `unasked` is the settings' own statement, `gate` whether the site has a consent gate.
export const campaignMode = ({ unasked = false, gate = false } = {}) => (unasked === true ? 'unasked' : gate ? 'after_yes' : 'none');

// The script of a page with no form. A site that keeps no tags has none.
export function pageScript(mode) {
  if (mode === 'unasked') {
    return `// On a page with no form: keeps the campaign tags of the link a visitor came by, for the form they may send later.
(() => {
  try {
    const q = new URLSearchParams(location.search), found = {};
    for (const k of [${NAMES}]) { const v = (q.get(k) || '').trim(); if (v) found[k] = v.slice(0, 100); }
    if (Object.keys(found).length && !sessionStorage.getItem('${KEY}')) sessionStorage.setItem('${KEY}', JSON.stringify(found));
  } catch { /* storage is off: the form's script looks in the tab's history */ }
})();
`;
  }
  if (mode === 'after_yes') {
    return `// On a page with no form: keeps the campaign tags of the link a visitor came by, once they said yes in the consent gate. Until then it reads and keeps nothing; after a no it takes away what was kept.
(() => {
  const keep = () => {
    try {
      const said = window.consentChoice(); // the gate's answer; with no gate this throws, and nothing is read
      if (said === 'no') sessionStorage.removeItem('${KEY}');
      if (said !== 'yes') return;
      const q = new URLSearchParams(location.search), found = {};
      for (const k of [${NAMES}]) { const v = (q.get(k) || '').trim(); if (v) found[k] = v.slice(0, 100); }
      if (Object.keys(found).length && !sessionStorage.getItem('${KEY}')) sessionStorage.setItem('${KEY}', JSON.stringify(found));
    } catch { /* no gate answered, or storage is off */ }
  };
  keep();
  document.addEventListener('consent:change', keep); // a click in the gate, a choice in another tab, or this page brought back by Back as it was
})();
`;
  }
  return null;
}

// The lines of the form's script that find the tags. They stand inside its function.
function reader(mode) {
  const asks = mode === 'after_yes';
  return `  // The campaign tags of the first address of this visit that carried any. A page with no form
  // keeps them with campaign.js (same key, same names). Where nothing was kept, they are looked
  // for in the tab's list of this site's addresses, in the page that led here, and in this page.
${asks ? `  // None of it before the visitor has said yes in the consent gate: until then nothing is read,
  // from storage, that list, the page that led here or this page's address, and nothing is kept.
` : ''}  const KEY = '${KEY}';
  const TAGS = [${NAMES}];
  const pick = (get) => {
    const found = {};
    for (const k of TAGS) { const v = get(k); if (typeof v === 'string' && v.trim()) found[k] = v.trim().slice(0, 100); }
    return found;
  };
  const tagsOf = (address) => { try { const q = new URL(address).searchParams; return pick((k) => q.get(k)); } catch { return {}; } };
  const any = (tags) => Object.keys(tags).length > 0;
${asks ? `  // The gate's answer, asked anew each time: a page that the Back button brings back as it was
  // must go by the choice as it stands now. With no gate on the page there is no yes.
  const said = () => { try { return window.consentChoice(); } catch { return null; } };
` : ''}  const campaign = () => {
${asks ? `    const choice = said();
    if (choice === 'no') { try { sessionStorage.removeItem(KEY); } catch { /* nothing was kept */ } }
    if (choice !== 'yes') return {};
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
${asks ? `  // And when the gate says that the choice may have changed: a yes reads them, a no takes away what was kept.
  document.addEventListener('consent:change', campaign);
` : ''}
`;
}

// The form's script for one site: the core's client.js with the site's way written in at its
// two marks, or with both marks taken out for a site that keeps no tags.
const READER_MARK = /^ {2}\/\/:campaign-reader\b.*\n/m;
const SEND_MARK = /^ {6}\/\/:campaign-send\b.*\n/m;
export function formScript(source, mode) {
  if (!MODES.includes(mode)) throw new Error(`No such way to treat campaign tags: ${mode}`);
  for (const [name, mark] of [['//:campaign-reader', READER_MARK], ['//:campaign-send', SEND_MARK]]) {
    if (source.split(name).length !== 2 || !mark.test(source)) throw new Error(`The form's script must hold the line "${name}" once: the build writes the site's campaign tags in there, or leaves them out`);
  }
  const keeps = mode !== 'none';
  return source.replace(READER_MARK, () => (keeps ? reader(mode) : '')).replace(SEND_MARK, () => (keeps ? '      data.campaign = campaign();\n' : ''));
}
