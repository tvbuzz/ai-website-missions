// The page's side of the cookie that recognises a returning visitor.
//
// The cookie is the form function's (lead-handler.js): a random number and its signature,
// set after a form was handed in and kept, out of the reach of any script. It is off unless
// a site's settings ask for it (forms.visitor_cookie in site.json). Only such a site gets
// what is in this file, and only where its form goes to the site's own host, since no other
// host sets the cookie. A site as it comes gets none of it: no line in a form, no script, no
// style, and no request to the function that the visitor did not start.
//
// What a visitor sees. The function knows a browser, not a person: it says only whether a form
// was handed in from this browser before. So a returning visitor's form says just that, with a
// control "Not you?" beside it. Pressing it asks the function to forget this browser (DELETE on
// the form's address, which takes the cookie away), and then nothing of the earlier visitor may
// show again on this computer:
//
//   in this tab         every form of the page is emptied and set back to how it came, and the
//                       line is taken away
//   in another tab      a page that stands open there is told at once and does the same
//   after Back          a page that the Back button brings back, as it was or loaded anew with
//                       what the browser kept of its fields, does the same; until this script
//                       has looked, the styles keep what stands in a field unseen
//
// How the other pages learn of it: the page that was pressed on leaves a mark in the browser's
// lasting storage (localStorage, key "lead-forgotten": a random number, new with every press,
// nothing of the person). A browser tells its other open pages of that write; a page that comes
// back holds the mark it last went by, in its own memory and in its entry in the tab's history,
// and compares. Every page with a form reads the mark, for every visitor; in a browser where
// nobody ever pressed "Not you?", nothing is written anywhere.
//
// A browser that refuses its lasting storage cannot leave that mark. There a page that the Back
// button brings back is emptied whoever wrote in it, since nothing can show that it was not an
// earlier visitor; and a page left open asks the function again each time it is looked at, and
// empties itself when the answer has turned from yes to no. A page left open that was never
// greeted is not reached there.
//
// What the page cannot do: take back what the browser itself remembers of a form (the names and
// addresses it offers to fill in), or a form that is still on its way to the function when
// "Not you?" is pressed in another tab.
//
// Who is not greeted, and not asked about: a browser that sends Global Privacy Control (the
// function would answer no anyway), and a visitor who declined in the site's consent gate, or
// whose gate did not load so that it cannot say. For them the function is not asked at all.
// A visitor who has made no choice in the gate is greeted: the site asked for this cookie in
// its settings, and whether that needs a visitor's consent where it serves is its owner's to
// settle, as the build's note says. Forgetting never waits for a choice: the mark is read for
// every visitor, so that a page of an earlier visitor is emptied whatever the gate says now.
//
// With scripts off nobody is greeted, and the form carries a plain button that posts the
// function's field "forget" in the greeting's place.
import { html } from '../util.js';
import { S } from '../strings.js';

// The key of the count in the browser's lasting storage.
export const FORGOTTEN_KEY = 'lead-forgotten';

// Whether a site's forms greet a returning visitor: its settings ask for the cookie, and its
// form goes to the site's own host.
export function greets(site) {
  if (site?.forms?.visitorCookie !== true) return false;
  const action = String(site.forms.action || '');
  if (!action) return false;
  try { return new URL(action, site.origin).origin === new URL(site.origin).origin; } catch { return false; }
}

// The lines of a form of such a site: the greeting, hidden until the function says that the
// browser is known, and the plain button for a browser with scripts off. Both come after the
// form's own button, so the Enter key in a field still sends the form.
export function greeting() {
  return html`<p class="lead-form__known" hidden>${S.knownVisitor} <button class="lead-form__forget" type="button">${S.notYou}</button></p>
<noscript><p class="lead-form__note">${S.sharedComputer} <button class="lead-form__forget" type="submit" name="forget" value="1" formnovalidate>${S.forgetBrowser}</button></p></noscript>`;
}

// The styles of those lines. The greeting keeps its place while it is hidden, so that a form
// does not move when it appears: the function's answer comes after the page was drawn.
//
// The last two rules are for the page that the Back button loads anew. A browser puts back
// what was typed into its fields and may draw the page before this file's script has run, so
// the words in a field of a form stay unseen until the script has looked and says so (the
// class lead-form--shown). Should the script never come, they show after three seconds: a
// form must stay usable. Without scripts, and in a browser that does not know the question
// "scripting", the rule does not hold and the fields show as on any site.
export const greetingCss = `
.lead-form__known{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:0 .75em;font-size:var(--step--1);color:var(--muted)}
.lead-form__known[hidden]{display:flex!important;visibility:hidden}
@media (scripting:none){.lead-form__known[hidden]{display:none!important}}
.lead-form__fields>noscript{grid-column:1/-1}
.lead-form__forget{padding:0;border:0;background:none;color:var(--link);font:inherit;text-decoration:underline}
@media (scripting:enabled){.lead-form:not(.lead-form--shown) :is(input,textarea){color:transparent;animation:lead-form-ink 0s 3s forwards!important}}
@keyframes lead-form-ink{to{color:var(--ink)}}
`;

// What runs in the browser. Written as a function so that it is read and checked as code;
// the build writes its text into the site's file, with the words and the key.
function onPage(words, KEY) {
  const forms = [...document.querySelectorAll('form[data-lead-form]')].filter((f) => f.querySelector('.lead-form__known'));
  if (!forms.length) return;
  const address = forms[0].action;
  const note = (form) => form.querySelector('.lead-form__known');
  const line = (form) => form.querySelector('[data-form-status]');

  let known = false; // the function's last answer
  let turn = 0; // counts every ask and every forgetting: an answer that was overtaken is dropped
  const greet = (yes) => { for (const form of forms) note(form).hidden = !yes; };
  // Whether the words in the fields are seen: not before this script has looked at them (see greetingCss).
  const show = (yes) => { for (const form of forms) form.classList.toggle('lead-form--shown', yes); };
  // A form as it came: no field filled, no word of how a sending went, every button ready.
  const empty = (form) => {
    form.reset();
    form.querySelector('[data-form-fields]').hidden = false;
    line(form).hidden = true;
    line(form).textContent = '';
    for (const button of form.querySelectorAll('button')) button.disabled = false;
  };
  const forget = () => { turn += 1; known = false; greet(false); forms.forEach(empty); };

  // The mark that the last press of "Not you?" left in this browser, and the mark this page
  // last went by. A browser that refuses its storage is blind: no page of it learns of a press.
  let blind = false;
  const pressed = () => { try { return localStorage.getItem(KEY) || ''; } catch { blind = true; return ''; } };
  let wentBy = '';
  try { wentBy = String((history.state && history.state.leadForgotten) || ''); } catch { /* a page with no history of its own */ }
  // Writes the mark this page went by into its entry in the tab's history.
  const keep = () => {
    try {
      const state = history.state && typeof history.state === 'object' ? history.state : {};
      history.replaceState({ ...state, leadForgotten: wentBy }, '');
    } catch { /* this page's own memory still holds it */ }
  };
  const settle = () => { wentBy = pressed(); keep(); };
  // Someone pressed since this page last looked: whatever it shows may be an earlier visitor's.
  // Gives back whether it had to forget.
  const catchUp = () => { if (pressed() === wentBy) return false; forget(); settle(); return true; };

  const may = () => {
    if (navigator.globalPrivacyControl === true) return false;
    if (!document.getElementById('consent-config')) return true; // a site with no consent gate
    try { return window.consentChoice() !== 'no'; } catch { return false; } // the gate did not load: it cannot say
  };
  const ask = async () => {
    turn += 1;
    const mine = turn;
    if (!may()) { known = false; greet(false); return; }
    let answer = null;
    try {
      const response = await fetch(address, { headers: { accept: 'application/json' } });
      if (response.ok) answer = await response.json();
    } catch { /* no answer: what stands, stands */ }
    if (mine !== turn || !answer) return; // a choice that changed meanwhile asked anew, and so overtook this answer
    // Known a moment ago and not now: the browser was forgotten by a way this page was not told of.
    if (known && answer.known !== true) { forget(); return; }
    known = answer.known === true;
    greet(known);
  };

  for (const form of forms) {
    const button = note(form).querySelector('button');
    button.addEventListener('click', async () => {
      button.disabled = true;
      let done = false;
      try {
        const response = await fetch(address, { method: 'DELETE', headers: { accept: 'application/json' } });
        const said = await response.json();
        done = response.ok && said.known === false;
      } catch { /* not done */ }
      if (done) {
        try { localStorage.setItem(KEY, crypto.getRandomValues(new Uint32Array(2)).join('')); } catch { blind = true; /* other pages learn of it when they ask the function */ }
        forget();
        settle();
      } else button.disabled = false;
      const status = line(form);
      status.textContent = done ? words.forgotten : words.notForgotten;
      status.hidden = false;
      status.focus();
    });
  }

  // Before anything is asked. A page that a link or a typed address opened holds nothing of
  // anyone yet: it notes the mark, and its fields are seen. A page that Back, Forward or Reload
  // loaded anew may come with what the browser kept of its fields. If nobody pressed since this
  // entry of the tab's history was last gone by, those words are the visitor's own and are seen.
  // If someone did, or the browser is blind, the page is emptied now and once more when it is
  // shown, since a browser may fill the fields in only then; they stay unseen until that
  // second look, which notes the mark.
  let opened = false;
  try { opened = performance.getEntriesByType('navigation')[0].type === 'navigate'; } catch { /* not said: taken as brought back */ }
  const due = pressed() !== wentBy || (blind && !opened);
  if (due) { forms.forEach(empty); if (opened) settle(); }
  if (opened || !due) show(true);
  ask();
  // Forgetting drops an answer that was on its way, so the function is asked anew after it.
  addEventListener('pageshow', (event) => {
    const unsure = blind && (event.persisted || !opened);
    if (unsure) forget();
    if (catchUp() || unsure || event.persisted) ask();
    show(true);
  });
  // A page that is left may be brought back as it was: it then shows no greeting until the function has answered anew.
  addEventListener('pagehide', () => greet(false));
  // Another page of this browser was pressed on, or the browser's storage was emptied.
  addEventListener('storage', (event) => { if ((event.key === KEY || event.key === null) && catchUp()) ask(); });
  // A link to a place in this page makes a new entry in the tab's history: it goes by the same mark.
  addEventListener('hashchange', () => { if (wentBy) keep(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (known || blind)) ask(); });
  document.addEventListener('consent:change', ask);
  // A form that was sent keeps nothing of its sender for the browser to fill in again, and the
  // function is asked anew: this browser is known from now on.
  document.addEventListener('lead:submitted', (event) => { if (forms.includes(event.target)) event.target.reset(); ask(); });
}

export function returningScript() {
  return `// On a page with a lead form, on a site that asked for the cookie that recognises a returning visitor: the greeting and "Not you?". Built from core/foundation/forms/returning.js.
(${onPage.toString()})(${JSON.stringify({ forgotten: S.forgotten, notForgotten: S.notForgotten })}, ${JSON.stringify(FORGOTTEN_KEY)});
`;
}
