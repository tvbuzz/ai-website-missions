// The next step, drawn (foundation/next-steps.js chooses it). Every container of next steps
// carries the class "next-step", so that a reader of the built page finds them all; the first
// link in it is the step the page offers most, the second a quieter one.
import { html } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { btn } from './parts.js';

// A step as a button: the first in the page's own colour, the next quieter. A step that is one
// of the brief's actions says which (data-action), as every button that carries one does.
export const stepButton = (s, i, cls = '') => btn({ label: s.label, href: s.href, action: s.action }, [i ? 'btn--ghost' : '', cls].filter(Boolean).join(' '));
export const stepButtons = (steps, cls) => steps.map((s, i) => stepButton(s, i, cls));

// A box at the end of what a reader came for (an article, a list of articles): what the first
// step is, in its own words, and the buttons.
export function nextBox(steps) {
  if (!steps.length) return '';
  const [first] = steps;
  const title = first.title && first.title !== first.label ? html`<p class="next-step__title">${first.title}</p>` : '';
  return html`<aside class="next-step" aria-label="${S.nextStep}"><p class="eyebrow">${S.nextStep}</p>${title}${first.text ? html`<p>${first.text}</p>` : ''}<p class="next-step__go">${stepButtons(steps, 'btn--sm')}</p></aside>`;
}

// The same steps inside a form, hidden until the form's script has sent it: then the visitor
// sees what the form's thank-you page would have offered, in place.
export const formNext = (steps) => (steps.length ? html`<p class="lead-form__next next-step" hidden>${stepButtons(steps, 'btn--sm')}</p>` : '');

// A thank-you page's list: the steps first, then the page's own links that lead elsewhere.
export function thanksNext(steps, links, link) {
  const to = new Set(steps.map((s) => s.href));
  const rest = links.filter((l) => !to.has(l.href));
  if (!steps.length && !rest.length) return '';
  return html`<ul class="next next-step" role="list">${steps.map((s, i) => html`<li>${stepButton(s, i)}</li>`)}${rest.map((l) => html`<li>${link(l)}</li>`)}</ul>`;
}
