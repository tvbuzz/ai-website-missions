// The next step a page offers, chosen from where the page sits in a buyer's path, and the
// next step a form's thank-you offers, chosen from what that form asked for. Nothing about
// the visitor is read, kept or sent for it: every visitor of a page sees the same steps,
// written into the page when it is built. No cookie, no storage, no tag in an address.
//
// The path has three stages, and a fourth for the moment after a form:
//   learn    reading about a problem: an article, the list of articles, a topic's page
//   compare  looking at what the business does and whether to trust it: a service page, a
//            case study and their list, the company's page, a plain page (the method)
//   decide   ready to act: a page marked pricing (mark: pricing). The contact page and an
//            offer's own landing page are a step themselves: their form is what they offer.
//   after    a form was just sent: its thank-you page, and the line that a form shows in
//            place when the page's script sent it. It never offers again what the form just
//            asked for: no guide after a guide, no call after a call.
// The home page offers the brief's main action and its first lighter one, as its first screen
// and its closing band always have; a legal page and the not-found page stand outside the path.
//
// A step is one of the words below, or the address of a page of the site. Each kind of page
// lists its steps in order of preference; a page shows the first two that lead somewhere other
// than the page itself and other than what the page already offers. The words come from the
// brief and the site: "primary" is the brief's main action (goals.primary_action), "secondary"
// its first lighter one (goals.secondary_actions), so a brief that names other actions, or
// names them in another order, changes what every page offers. The site's settings (site.json,
// next_steps) can give any kind of page its own list, and say which service an article on a
// topic leads to; site control's update_settings changes those settings.

export const STAGES = {
  learn: ['article', 'listing', 'topic'],
  compare: ['service', 'case_study', 'case_studies', 'about', 'page'],
  decide: ['pricing'],
  after: ['after_download', 'after_newsletter', 'after_enquiry'],
};

// What each step word leads to.
export const STEPS = {
  primary: 'the brief\'s main action (goals.primary_action), at the address site.json gives it',
  secondary: 'the brief\'s first lighter action (goals.secondary_actions), at the address site.json gives it',
  guide: 'the page of the site\'s first offer of kind download',
  newsletter: 'the page of the site\'s first offer of kind newsletter',
  service: 'the service the page is about: for an article or a topic, the one next_steps.services names for its topic, else the one service page whose address shares the most words with the topic; for a case study, the one its "offer" line names; else the brief\'s first offer that has a service page',
  pricing: 'the page marked pricing',
  case_studies: 'the page that lists the case studies',
  method: 'the page marked method',
  articles: 'the list of articles',
};

// What each kind of page offers when the site's settings say nothing.
export const DEFAULT_STEPS = Object.freeze({
  article: ['service', 'secondary', 'primary'],
  listing: ['secondary', 'service', 'primary'],
  topic: ['service', 'secondary', 'primary'],
  service: ['primary', 'pricing', 'case_studies'],
  case_study: ['primary', 'service'],
  case_studies: ['primary', 'method'],
  about: ['primary', 'case_studies'],
  page: ['primary', 'case_studies'],
  pricing: ['primary'],
  after_download: ['primary', 'case_studies'],
  after_newsletter: ['guide', 'primary', 'case_studies'],
  after_enquiry: ['method', 'case_studies', 'articles'],
});
export const KINDS = Object.keys(DEFAULT_STEPS);
// The brief's action types that ask for a conversation: after an enquiry, none is offered again.
// Words a topic and a service's address share that say nothing of what either is about.
const SMALL_WORDS = ['and', 'the', 'for', 'with', 'our', 'your', 'how', 'what', 'why', 'who', 'about'];
const TALK = ['book_call', 'request_demo', 'contact_form', 'get_quote', 'phone_call'];
const KIND_OF_ACTION = (type) => (type === 'download' ? 'download' : type === 'subscribe' ? 'newsletter' : TALK.includes(type) ? 'enquiry' : type || null);

// The kind of page that the mapping knows a page by, or null for one outside the path.
export function mappingKind(page) {
  if (page.kind === 'thanks') return `after_${page.after || 'enquiry'}`;
  if (page.kind === 'page' && page.source?.mark === 'pricing') return 'pricing';
  return KINDS.includes(page.kind) ? page.kind : null;
}

// One site's plan: every step it can resolve, and what each page and each form offers.
export function nextStepsPlan({ settings, brief, site, actions, pages, servicePages, caseStudiesIndex }) {
  const own = settings.next_steps || {};
  const problems = [];
  const notes = [];
  const byPath = new Map(pages.map((p) => [p.path, p]));
  const named = (mark) => pages.find((p) => p.source?.mark === mark) || null;
  const titleOf = (p) => p.source?.nav_title || p.h1 || p.title;
  const goals = brief.goals || {};
  const asPage = (step, p, extra = {}) => (p ? { step, href: p.path, label: titleOf(p), title: titleOf(p), text: p.description, ...extra } : null);
  // A goal's button: its words from the brief, its address from the settings, and the words of the page it leads to.
  const action = (step, a, type) => {
    if (!a?.href) return null;
    const to = byPath.get(a.href.split('#')[0]);
    const offer = site.leadOffers.find((o) => o.page && o.page === a.href);
    return { step, href: a.href, label: a.label, title: a.label, text: offer?.text || to?.description || null, action: a.action, kind: KIND_OF_ACTION(type) };
  };
  const offerStep = (step, kind) => {
    const list = site.leadOffers.filter((o) => o.kind === kind && o.page && byPath.has(o.page));
    // The one the brief's lighter action leads to, where it is one of them.
    const o = list.find((x) => x.page === actions.secondary[0]?.href) || list[0];
    return o ? { step, href: o.page, label: o.button, title: o.title, text: o.text || null, kind, offer: o.key } : null;
  };
  // Which service a topic's articles lead to.
  const services = new Map();
  for (const [slug, to] of Object.entries(own.services || {})) {
    const t = site.topics.find((x) => x.slug === slug);
    const p = byPath.get(to);
    if (!t) problems.push(`site.json: next_steps.services names the topic "${slug}", which the site does not have (it has: ${site.topics.map((x) => x.slug).join(', ')})`);
    // A page this build leaves out (one that waits to be confirmed) is passed over, as a link to it is.
    else if (!p) notes.push(`site.json: next_steps.services.${slug} is ${to}, which this build does not have, so articles on that topic lead to the first service instead`);
    else if (p.kind !== 'service') problems.push(`site.json: next_steps.services.${slug} is ${to}, which is not a service page of the site${servicePages.size ? ` (they are: ${[...servicePages.values()].join(', ')})` : ''}`);
    else services.set(slug, p);
  }
  // A topic the settings do not name leads to the one service page whose address shares the most
  // words with the topic's slug (tax-returns -> /tax-return-help/), when one alone does.
  const matched = [];
  const words = (slug) => new Set(String(slug).split('-').filter((w) => w.length > 2 && !SMALL_WORDS.includes(w)).map((w) => (w.length > 4 ? w.replace(/s$/, '') : w)));
  const servicePagesBuilt = pages.filter((p) => p.kind === 'service');
  for (const t of site.topics) {
    if (services.has(t.slug)) continue;
    const mine = words(t.slug);
    const scored = servicePagesBuilt.map((p) => [p, [...words(p.path.split('/').filter(Boolean).pop() || '')].filter((w) => mine.has(w)).length]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    if (scored.length && (scored.length === 1 || scored[0][1] > scored[1][1])) { services.set(t.slug, scored[0][0]); matched.push(t.slug); }
  }
  // The service a page leads to when nothing names one: the brief's first offer, by its priority, that has a page.
  const offers = [...(brief.offers || [])].sort((x, y) => (x.priority ?? 99) - (y.priority ?? 99));
  const first = offers.map((o) => byPath.get(servicePages.get(o.id))).find(Boolean) || null;
  const serviceFor = (page) => {
    const topics = page.kind === 'article' ? page.article.topics.map((t) => t.slug) : page.kind === 'topic' ? [site.topics.find((t) => t.path === page.path)?.slug] : [];
    for (const slug of topics) if (services.has(slug)) return services.get(slug);
    if (page.kind === 'case_study' && page.source?.offer) {
      const p = byPath.get(servicePages.get(page.source.offer));
      if (p) return p;
      notes.push(`${page.source.source}: "offer" names ${page.source.offer}, which has no service page of the site, so the case study's next step is the first service instead`);
    }
    return first;
  };

  const resolve = (step, page) => {
    switch (step) {
      case 'primary': return action(step, actions.primary, goals.primary_action?.type);
      case 'secondary': return action(step, actions.secondary[0], goals.secondary_actions?.[0]?.type);
      case 'guide': return offerStep(step, 'download');
      case 'newsletter': return offerStep(step, 'newsletter');
      case 'service': return asPage(step, serviceFor(page));
      case 'pricing': return asPage(step, named('pricing'));
      case 'case_studies': return asPage(step, caseStudiesIndex);
      case 'method': return asPage(step, named('method'));
      case 'articles': return { step, href: site.articles.path, label: site.articles.title, title: site.articles.title, text: site.articles.description };
      default: return asPage(step, byPath.get(step));
    }
  };
  const listFor = (kind) => own[kind] || DEFAULT_STEPS[kind];
  // An address the settings name must be a page of this build, and one a visitor may open.
  for (const kind of KINDS) {
    for (const step of own[kind] || []) {
      if (step in STEPS) continue;
      const p = byPath.get(step);
      if (!p) notes.push(`site.json: next_steps.${kind} names ${step}, which this build does not have, so such pages offer their next step without it`);
      else if (p.kind === 'thanks' || p.kind === 'notfound') problems.push(`site.json: next_steps.${kind} names ${step}, a page that follows a form or a wrong address, which nobody should be sent to`);
    }
  }
  // The steps a page offers: at most two, never the page itself, never what it already shows
  // (`shown`: addresses), and after a form never what that form asked for.
  function stepsFor(page, { kind = mappingKind(page), shown = [], max = 2 } = {}) {
    if (!kind) return [];
    const after = kind.startsWith('after_') ? kind.slice(6) : null;
    const out = [];
    const take = (list) => {
      for (const step of list) {
        if (out.length >= max) break;
        const s = resolve(step, page);
        if (!s) continue;
        const to = s.href.split('#')[0];
        if (to === page.path || shown.includes(to) || out.some((x) => x.href.split('#')[0] === to)) continue;
        if (after && s.kind === after) continue;
        out.push(s);
      }
    };
    take(listFor(kind));
    // Never nothing: the main action, then the articles.
    if (!out.length) take(['primary', 'articles']);
    return out;
  }

  // The steps a form's thank-you offers: those of the thank-you page it leads to, which the
  // form also shows in place once its script has sent it.
  const afterForm = (thanks, formKind) => {
    const kind = `after_${formKind === 'contact' ? 'enquiry' : formKind}`;
    const page = byPath.get(thanks);
    return page?.kind === 'thanks' ? stepsFor(page) : stepsFor({ path: thanks, kind: 'thanks', after: kind.slice(6) }, { kind });
  };

  return { stepsFor, afterForm, problems, notes, listFor, services: Object.fromEntries([...services].map(([slug, p]) => [slug, p.path])), matched };
}

// The thank-you page each form leads to. An offer that names its own (lead_offers[].thanks)
// keeps it; a download or a newsletter gets one of its own beside the site's thank-you page
// (/thanks/<offer>/), made by the build from that page, so that what it offers next fits what
// the form asked for; an enquiry and a form with no offer go to the site's thank-you page.
export function thanksPaths(site, thanksPage) {
  const map = new Map();
  for (const o of site.leadOffers) {
    if (o.thanks) map.set(o.key, o.thanks);
    else if (thanksPage && (o.kind === 'download' || o.kind === 'newsletter')) map.set(o.key, `${thanksPage.path.replace(/\/?$/, '/')}${o.key}/`);
  }
  return map;
}
