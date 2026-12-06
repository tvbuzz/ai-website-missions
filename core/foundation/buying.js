// What a buyer asks before getting in touch, and what an assistant is asked on their behalf:
// what it costs, how it starts and how long each step takes, and how to reach the business.
// Every site states the three plainly, in the same words, on its home page, on its contact
// page (blocks/buying.js), in their FAQPage data and in llms.txt.
//
// The words are the brief's (buying: pricing, first_steps, contact), and the contact address
// and telephone are the settings' where they give them. Nothing is made up where the brief is
// silent. With no pricing line the site says that it publishes no prices, which is true of
// it. With no first steps it names the brief's own first action, and no time. With no address
// and no telephone it points to the contact form, where there is one. Each such gap is a
// warning of the build, so that someone asks the business.
import { S } from './strings.js';

const one = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
const sentence = (t) => { const x = one(t); return x && !/[.!?…]$/.test(x) ? `${x}.` : x; };
const bare = (t) => one(t).replace(/[.;,:]+$/, '');

export function buyingFacts({ brief, site, actions, contactPath }) {
  const b = brief.buying || {};
  const warnings = [];
  const p = b.pricing;
  let cost;
  if (!p) {
    cost = S.pricingOnRequest;
    warnings.push(`the brief gives no pricing (buying.pricing), so the home page, the contact page and llms.txt say "${S.pricingOnRequest}" Ask the business for a plain pricing line, or whether prices are on request`);
  } else if (p.published) cost = sentence(p.line);
  else cost = [S.onRequest, p.line && sentence(p.line)].filter(Boolean).join(' ');
  if (p?.free_first) cost = `${cost} ${sentence(p.free_first)}`;

  const steps = (b.first_steps || []).map((s) => ({ step: bare(s.step), takes: s.takes ? bare(s.takes) : undefined }));
  if (!steps.length) {
    steps.push({ step: bare(actions.primary.label), href: actions.primary.href });
    warnings.push(`the brief gives no first steps (buying.first_steps), so the site names only its first action ("${bare(actions.primary.label)}"), with no time. Ask the business what a buyer's first steps are, and how long each takes`);
  } else {
    const untimed = steps.map((s, i) => (s.takes ? null : i + 1)).filter(Boolean);
    if (untimed.length) warnings.push(`the brief's first steps give no time for step ${untimed.join(', ')} (buying.first_steps[].takes): the site says none. Ask the business how long ${untimed.length === 1 ? 'it takes' : 'each takes'}`);
  }

  const contact = { email: site.email, phone: site.telephone, reply: b.contact?.reply_time ? bare(b.contact.reply_time) : undefined, form: contactPath };
  if (!contact.email && !contact.phone) {
    warnings.push(`neither the brief (buying.contact) nor the settings (organization.email, organization.telephone) give an email address or a telephone number, so the site ${contactPath ? 'points to its contact form alone' : 'gives no way to reach the business but its first action'}. Ask the business for the address and number a buyer should use`);
  }
  return { cost, steps, contact, warnings };
}

// The three answers as plain text: the FAQPage data of the pages that show them, and llms.txt.
// `formUrl` is the contact form's full address where the text stands apart from the site.
export function buyingAnswers(f, { formUrl } = {}) {
  const c = f.contact;
  const ways = [c.email && `${S.email}: ${c.email}`, c.phone && `${S.phone.toLowerCase()}: ${c.phone}`].filter(Boolean).join('; ');
  const [open, words, close] = ways ? S.orForm : S.byForm;
  const form = c.form ? `${open}${words}${formUrl ? ` (${formUrl})` : ''}${close}` : '';
  return [
    { q: S.askCost, a: f.cost },
    { q: S.askStart, a: f.steps.map((s, i) => `${i + 1}. ${s.step}.${s.takes ? ` ${S.time}: ${s.takes}.` : ''}`).join(' ') },
    { q: S.askContact, a: [ways && `${ways.charAt(0).toUpperCase()}${ways.slice(1)}.`, c.reply && `${S.replyTime}: ${c.reply}.`, form].filter(Boolean).join(' ') },
  ].filter((x) => x.a);
}
