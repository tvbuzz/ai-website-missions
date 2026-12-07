// The consent gate: one small decision about whether any tracking tag may load.
// The two functions below are pure, tested in Node, and written into the page's
// script as they stand, so what is tested is what runs.

// inEurope answers true for a zone in Europe, and for the zones of places that belong to a
// European country but lie elsewhere (the Canaries, Madeira, the Azores, Réunion and others).
// Whether any of them has a rule on consent, and what it asks, is not judged here.
export function inEurope(timeZone) {
  // No zone, or one that names no place (UTC, Etc/..., GMT): unknown, so ask.
  if (!timeZone || !/^[A-Z][A-Za-z]+\/./.test(timeZone) || /^Etc\//.test(timeZone)) return true;
  return /^(Europe\/|Atlantic\/(Reykjavik|Canary|Madeira|Azores|Faroe)|Arctic\/Longyearbyen|Asia\/(Nicosia|Famagusta)|Africa\/Ceuta|Indian\/(Reunion|Mayotte)|America\/(Guadeloupe|Martinique|Cayenne|Marigot))/.test(timeZone);
}

// Returns 'load', 'ask' or 'blocked'.
export function decide({ mode, europe, gpc, stored }) {
  if (stored === 'yes') return 'load';
  if (stored === 'no') return 'blocked';
  if (gpc) return 'blocked'; // Global Privacy Control is a "no" the visitor already gave
  if (mode === 'ask_everyone' || europe) return 'ask';
  return 'load';
}

// The words of the panel. When it opens before anything loaded, nothing loads without a yes.
// When a visitor reopens it after the tags loaded (outside Europe they load unasked), it says so.
export function panelText({ loaded, words }) {
  return loaded && words.textOn ? words.textOn : words.text;
}

// The key under which the gate keeps the visitor's answer in the browser's lasting storage:
// the word yes or no. The privacy page of a site whose forms carry "Not you?" names it
// (forms/kept.js).
export const CHOICE_KEY = 'consent';

// Other scripts of a site ask the gate what the visitor chose: consentChoice() answers 'yes',
// 'no', or null while they have not chosen. Only the visitor's own click counts: a tag that
// loads unasked outside Europe is no yes. They ask each time anew, since the choice can change
// on another page, and are told to ask again by the event consent:change: at a click on this
// page, at a choice made in another tab of the same browser, and when the Back button brings
// this page back as it was, without running its scripts again. A browser that keeps nothing
// holds a choice for the page it was made on, and no longer than until that page is left.
export function gateScript() {
  return `// Consent gate. Built from core/foundation/consent/gate.js.
(() => {
  ${inEurope.toString()}
  ${decide.toString()}
  ${panelText.toString()}
  const config = JSON.parse(document.getElementById('consent-config').textContent);
  const KEY = '${CHOICE_KEY}';
  const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const write = (v) => { try { localStorage.setItem(KEY, v); } catch { /* the choice lasts for this page only */ } };
  let here = null;
  window.consentChoice = () => { const kept = read(); return kept === 'yes' || kept === 'no' ? kept : here; };
  const told = () => document.dispatchEvent(new Event('consent:change'));
  const choose = (v) => { here = v; write(v); told(); };
  addEventListener('storage', (e) => { if (e.key === KEY) told(); });
  addEventListener('pageshow', (e) => { if (e.persisted) { here = null; told(); } });
  let loaded = false;
  const load = () => {
    loaded = true;
    for (const tag of config.tags) {
      if (document.querySelector('script[data-tag="' + tag.id + '"]')) continue;
      const s = document.createElement('script');
      s.src = tag.src; s.async = true; s.dataset.tag = tag.id;
      document.head.append(s);
    }
  };
  let panel;
  const close = () => { if (panel) { panel.remove(); panel = null; } };
  const ask = () => {
    if (panel) return;
    panel = document.createElement('div');
    panel.className = 'consent';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', config.words.title);
    const p = document.createElement('p');
    p.textContent = panelText({ loaded: loaded, words: config.words }) + ' ';
    const more = document.createElement('a');
    more.href = config.privacy; more.textContent = config.words.more;
    p.append(more);
    const yes = document.createElement('button');
    yes.type = 'button'; yes.className = 'btn'; yes.textContent = config.words.accept; yes.dataset.consent = 'yes';
    const no = document.createElement('button');
    no.type = 'button'; no.className = 'btn btn--ghost'; no.textContent = config.words.decline; no.dataset.consent = 'no';
    yes.addEventListener('click', () => { choose('yes'); close(); load(); });
    no.addEventListener('click', () => { choose('no'); close(); });
    panel.append(p, yes, no);
    document.body.append(panel);
  };
  let zone;
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { zone = ''; }
  const verdict = decide({ mode: config.mode, europe: inEurope(zone), gpc: navigator.globalPrivacyControl === true, stored: read() });
  if (verdict === 'load') load();
  if (verdict === 'ask') ask();
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-privacy-choices]')) { event.preventDefault(); ask(); }
  });
})();
`;
}
