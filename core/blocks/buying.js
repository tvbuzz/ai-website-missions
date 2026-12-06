// What it costs, how it starts and how long each step takes, and how to reach the business
// (foundation/buying.js): one block, on the home page and on the contact page. Its three
// questions and answers join the page's FAQPage data, in the words the page shows.
import { html } from '../foundation/util.js';
import { S } from '../foundation/strings.js';
import { buyingAnswers } from '../foundation/buying.js';
import { mailLink } from '../foundation/email-off.js';
import { section, sectionHead } from './parts.js';

export function buying(ctx, { cls = 'tint' } = {}) {
  const { site, page } = ctx;
  const f = site.buying;
  if (!f) return '';
  page.faq = [...(page.faq || []), ...buyingAnswers(f)];
  const c = f.contact;
  const here = c.form && c.form === page.path;
  const formLink = (words) => (here ? words : html`<a href="${c.form}">${words}</a>`);
  const [open, words, close] = c.email || c.phone ? S.orForm : S.byForm;
  const reach = [
    c.email ? html`<li>${S.email}: ${mailLink(c.email)}</li>` : '',
    c.phone ? html`<li>${S.phone}: <a href="tel:${c.phone.replace(/[^+\d]/g, '')}">${c.phone}</a></li>` : '',
    c.reply ? html`<li>${S.replyTime}: ${c.reply}.</li>` : '',
    c.form ? html`<li>${open}${formLink(words)}${close}</li>` : '',
  ];
  return section('buying', html`${sectionHead(ctx, { heading: `${S.buyingHeading} ${site.name}` })}
<dl class="buying">
<div><dt>${S.askCost}</dt><dd><p>${f.cost}</p></dd></div>
<div><dt>${S.askStart}</dt><dd><ol class="buying__steps">${f.steps.map((s) => html`<li>${s.href && s.href !== page.path ? html`<a href="${s.href}">${s.step}</a>` : s.step}.${s.takes ? html` <span class="buying__time">${S.time}: ${s.takes}.</span>` : ''}</li>`)}</ol></dd></div>
${reach.some(Boolean) ? html`<div><dt>${S.askContact}</dt><dd><ul class="buying__reach" role="list">${reach}</ul></dd></div>` : ''}
</dl>`, { cls });
}
