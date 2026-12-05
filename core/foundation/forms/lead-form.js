// The lead form, as plain HTML. It posts to the address in site.json and works
// with scripts off; the small forms script only makes it smoother. A page names
// one or more offers, and the form carries them with the page's address. On a site that
// asked for the cookie that recognises a returning visitor, it also carries the greeting
// and "Not you?" (returning.js); on any other site, not a letter of them.
import { html, attrs } from '../util.js';
import { S } from '../strings.js';
import { TRAP_FIELD } from './names.js';
import { greets, greeting } from './returning.js';

export function leadForm(ctx, { offers = [], enquiry = false, button, cls = '' } = {}) {
  const { site, page } = ctx;
  page.forms = (page.forms || 0) + 1;
  const n = page.forms;
  const id = (f) => `f${n}-${f}`;
  const first = site.leadOffers.find((o) => o.key === offers[0]);
  const thanks = first?.thanks || site.forms.thanks;
  // contact: a visitor can write a message. Otherwise the kind of the offer the form is for.
  const kind = enquiry ? 'contact' : ['newsletter', 'download'].includes(first?.kind) ? first.kind : 'contact';
  return html`<form class="lead-form ${cls}" method="post" action="${site.forms.action}" data-form="${kind}" data-lead-form data-success="${S.formSuccess}" data-error="${S.formError}">
<div class="lead-form__fields" data-form-fields>
<p class="field"><label for="${id('name')}">${S.name}</label><input${attrs({ id: id('name'), name: 'name', type: 'text', autocomplete: 'name', required: true, maxlength: 100 })}></p>
<p class="field"><label for="${id('email')}">${S.email}</label><input${attrs({ id: id('email'), name: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254 })}></p>
${enquiry ? html`<p class="field field--wide"><label for="${id('message')}">${S.message}</label><textarea${attrs({ id: id('message'), name: 'message', rows: 5, maxlength: 5000 })}></textarea></p>` : ''}
<p class="hp" aria-hidden="true"><label for="${id(TRAP_FIELD)}">${S.trap}</label><input${attrs({ id: id(TRAP_FIELD), name: TRAP_FIELD, type: 'text', tabindex: -1, autocomplete: 'off' })}></p>
<input type="hidden" name="offers" value="${offers.join(',')}">
<input type="hidden" name="page" value="${page.path}">
<input type="hidden" name="thanks" value="${thanks}">
<p class="field field--action"><button class="btn" type="submit">${button || first?.button || 'Send'}</button></p>
${site.forms.privacyNote ? html`<p class="lead-form__note">${site.forms.privacyNote} <a href="${site.urls.privacyPath}">Privacy</a></p>` : ''}${greets(site) ? html`
${greeting()}` : ''}
</div>
<p class="lead-form__status" data-form-status role="status" tabindex="-1" hidden></p>
</form>`;
}
