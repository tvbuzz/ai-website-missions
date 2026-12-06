// What every invented panel needs besides its people: the facts about the business, in the
// interview's own fields, and the studio's words for the site. Everything a panel passes in is
// invented: the business, its town, its people, its customers, every line. Addresses end in
// example.com, which is kept for examples.

// The facts, as each person answers them (questions 1, 3 to 7 and 10). Each `said` holds every
// word its reading uses, so a pasted brief made from them reads back whole.
export function facts(f) {
  const steps = f.steps.map((s) => `${s.step}, ${s.takes}`).join('; then ');
  const offers = f.offers.map((o) => `${o.name}: ${o.one_liner}`).join(' ');
  const proof = f.proof.map((p) => `${p.text}, fine to show.`).join(' ');
  return {
    1: {
      said: `${f.name}, ${f.site}. ${f.one_liner}`,
      reading: { name: f.name, current_site: f.site, one_liner: f.one_liner },
    },
    3: {
      said: `${f.buyer.label}. They want ${lower(f.buyer.wants)} They worry about ${lower(f.buyer.worries)} ${KNOWS_SAID[f.buyer.knows]}`,
      reading: { buyers: [{ label: f.buyer.label, wants: f.buyer.wants, worries: f.buyer.worries, knows_the_field: f.buyer.knows }] },
    },
    4: {
      said: `${f.action.label}. Enquiries go to our inbox by email. It starts with ${lower(steps)}. Write to ${f.email}, we answer ${f.reply}.`,
      reading: { primary_action: { type: f.action.type, label: f.action.label }, lead_delivery: 'email', first_steps: f.steps, contact: { email: f.email, reply_time: f.reply } },
    },
    5: {
      said: `${offers} ${f.pricing}`,
      reading: { offers: f.offers, pricing: { published: false, line: f.pricing } },
    },
    6: {
      said: proof,
      reading: { proof: f.proof.map((p) => ({ type: p.type, text: p.text, may_show: 'yes' })) },
    },
    7: {
      said: 'We have a logo, keep it. We have our own photos. Colours: we don\'t mind. Articles: not decided.',
      reading: { logo: 'have', photos: 'have_own', brand_colours: { policy: 'dont_mind' }, articles_feed: 'not_decided' },
    },
    10: {
      said: `Keep ${lower(f.keep)} Lose ${lower(f.lose)}`,
      reading: { keep: [f.keep.replace(/\.$/, '')], lose: [f.lose.replace(/\.$/, '')] },
    },
  };
}
const KNOWS_SAID = { new: 'They are new to all this.', familiar: 'They are familiar with it, more or less.', specialist: 'They are specialists themselves.' };
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);

// A simple invented picture, as an SVG file: shapes in the panel's own colours, no words.
export function picture(seed, [a, b, c]) {
  const n = [...seed].reduce((x, ch) => (x * 31 + ch.charCodeAt(0)) % 997, 7);
  const shapes = [0, 1, 2, 3].map((i) => {
    const x = (n * (i + 3) * 37) % 1100, y = (n * (i + 5) * 53) % 700, r = 80 + ((n * (i + 2)) % 160);
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="${[b, c][i % 2]}" opacity="0.85"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800"><rect width="1200" height="800" fill="${a}"/>${shapes}<rect x="0" y="620" width="1200" height="180" fill="${c}" opacity="0.5"/></svg>\n`;
}

// The studio's words for the site, from a short description of it.
export function site(s) {
  const img = (name, alt) => `\n    image:\n      src: img/${name}.svg\n      alt: ${JSON.stringify(alt)}`;
  const home = `---
title: ${s.name}
description: ${s.description}
updated: 2026-12-08
sections:
  hero:
    eyebrow: ${s.eyebrow}
    headline: ${JSON.stringify(s.headline)}
    lead: ${s.lead}${img('first', s.picture)}
    stats:
${s.stats.map((x) => `      - value: ${JSON.stringify(x.value)}\n        label: ${x.label}\n        source:\n          label: About us\n          href: /about/`).join('\n')}
  proof_bar:
    heading: ${s.proofHeading}
  offers:
    heading: What we offer
    lead: ${s.offersLead}
  method:
    heading: How it works${img('second', s.picture2)}
    steps:
${s.method.map((m) => `      - title: ${m.title}\n        text: ${m.text}`).join('\n')}
  results:
    heading: What people get
    stats:
${s.stats.map((x) => `      - value: ${JSON.stringify(x.value)}\n        label: ${x.label}\n        source:\n          label: About us\n          href: /about/`).join('\n')}
  faq:
    heading: Questions people ask first
    items:
${s.faq.map((q) => `      - q: ${JSON.stringify(q.q)}\n        a: ${JSON.stringify(q.a)}`).join('\n')}
  cta_band:
    heading: ${s.ctaHeading}
    text: ${s.ctaText}
---
`;
  return {
    origin: s.origin,
    email: s.email,
    updated: '2026-12-08',
    pages: [{ path: s.service.path, nav: s.service.nav, template: 'service', title: s.service.title, description: s.service.description, body: s.service.body }],
    article: s.article,
    about: { description: `Who ${s.name} are, and how the work is done.`, body: s.about },
    contact: { description: `Write to ${s.name}. We reply within two working days.`, body: 'A few lines are enough.' },
    home,
  };
}
