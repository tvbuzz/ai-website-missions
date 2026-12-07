// An invented legacy site, served on this machine, to measure the tool against right answers.
// Every name, address, number and word in it is made up: Pellow Brook Surveyors of Marlwick
// does not exist, the telephone number is from the range kept for drama, and the email
// address is on a reserved test domain.
//
// It is messy on purpose, as old sites are: a home page on two addresses, pages that a query
// string picks (index.php?page=about), one page under two spellings of its address, an alias
// with an old redirect in front of it, a print copy, a dead page the sitemap still lists, a
// page only the sitemap knows, a PDF, an old blog with dates in its addresses, a category and a
// second page of the blog, a feed, a search page, a login page, and a calendar that robots.txt
// keeps crawlers out of.
import http from 'node:http';

const NAME = 'Pellow Brook Surveyors';
const nav = `<div id="menu"><ul>
<li><a href="/">Home</a></li>
<li><a href="/index.php?page=about">About us</a></li>
<li><a href="/index.php?page=services">Services</a></li>
<li><a href="/prices.html">Prices</a></li>
<li><a href="/news/">News</a></li>
<li><a href="/index.php?page=contact">Contact</a></li>
</ul></div>`;
const footer = `<div id="footer">
<address>Pellow Brook Surveyors, 14 Tanner's Row, Marlwick, MW1 4QT</address>
<p>Tel: <a href="tel:+441632960418">01632 960418</a> &middot; <a href="mailto:info@pellowbrook-surveyors.example">info@pellowbrook-surveyors.example</a></p>
<p>&copy; 2012&ndash;2019 Pellow Brook Surveyors Ltd. Members of the Marlwick Guild of Surveyors.</p>
<p><a href="/privacy.html">Privacy</a> | <a href="/search.php">Search</a> | <a href="/login.php">Client login</a> | <a href="/cgi-bin/calendar.pl?month=2019-03">Calendar</a> | <a href="/links.html">Useful links</a> | <a href="/gallery/">Gallery</a></p>
<p><a href="https://www.linkedin.com/company/pellow-brook-surveyors-invented">LinkedIn</a> <a href="https://www.facebook.com/sharer.php?u=pellowbrook">Share on Facebook</a></p>
</div>`;

const page = ({ title, description, body, canonical, noindex }) => `<!DOCTYPE html>
<html lang="en-gb"><head><meta charset="utf-8"><title>${title}</title>
${description ? `<meta name="description" content="${description}">` : ''}
${canonical ? `<link rel="canonical" href="${canonical}">` : ''}${noindex ? '<meta name="robots" content="noindex">' : ''}
<link rel="alternate" type="application/rss+xml" href="/news/feed/">
</head><body><div id="header"><a href="/index.php"><img src="/img/logo.gif" alt="Pellow Brook Surveyors"></a></div>
${nav}
<div id="content">${body}</div>
${footer}
</body></html>`;

const HOME = {
  title: `${NAME} | Chartered building surveyors in Marlwick`,
  description: 'Chartered building surveyors in Marlwick: homebuyer surveys, building surveys and party wall advice for homes across the Vale.',
  body: `<h1>Know the house before you buy it</h1>
<p>Pellow Brook has surveyed homes in Marlwick and the villages around it since 1998.</p>
<p>Over 4,000 surveys carried out for buyers, owners and housing associations.</p>
<div class="figures"><div>98% of reports sent within 5 working days</div><div>Zero hidden extras</div></div>
<h2>Our services</h2>
<ul><li><a href="/Services/Homebuyer-Survey.html">Homebuyer survey</a></li><li><a href="/services/building-survey.html">Building survey</a></li><li><a href="/services/party-wall.html">Party wall advice</a></li></ul>
<p><a href="/downloads/survey-sample-report.pdf">See a sample report (PDF)</a> or read <a href="/how-it-works.html">how it works</a>.</p>
<h2>What our clients say</h2>
<blockquote>&ldquo;Ruth found the damp the agent had painted over. Worth every penny.&rdquo; &mdash; Mr and Mrs D., Marlwick</blockquote>
<p><a href="/testimonials.html">More from our clients</a></p>`,
};
const ABOUT = {
  title: `About us - ${NAME}`,
  description: 'Who we are: a three-person surveying practice in Marlwick, founded in 1998.',
  body: `<h1>About Pellow Brook</h1>
<p>Pellow Brook Surveyors Ltd was founded in 1998 by Ruth Calloway, a chartered building surveyor who grew up in Marlwick.</p>
<p>We are a small practice of three: two surveyors and an office manager. We do not sell houses and take no commission from estate agents.</p>
<p><a href="/team.php">Meet our surveyors</a> | <a href="/print.php?page=about">Print this page</a></p>`,
};
const SERVICE = (h1, description, words) => ({ title: `${h1} - ${NAME}`, description, body: `<h1>${h1}</h1>${words}<p><a href="/prices.html">See our prices</a></p>` });
const HOMEBUYER = SERVICE('Homebuyer survey', 'A homebuyer survey for conventional houses and flats in reasonable condition: what it covers and what it costs.', '<p>For conventional houses and flats in reasonable condition. We look at everything we can see and tell you what needs attention, in plain words.</p><p>From &pound;450.</p>');
const POST = (title, date, words) => ({ title: `${title} - News - ${NAME}`, description: '', body: `<h1>${title}</h1><p class="date">Posted ${date} in <a href="/news/category/advice/">Advice</a></p>${words}` });

// What each address answers. A query string picks the page on index.php and print.php, as the
// old CMS did; any other query is ignored by the page, as most old servers ignore it.
const ROUTES = {
  '/': () => page(HOME),
  '/index.php': (q) => ({ about: page({ ...ABOUT, canonical: '/about-us/' }), services: page({ title: `Our services - ${NAME}`, description: 'Surveys and party wall advice from Pellow Brook.', body: '<h1>Our services</h1><ul><li><a href="/services/homebuyer-survey.html">Homebuyer survey</a>: for conventional houses in reasonable condition.</li><li><a href="/services/building-survey.html">Building survey</a>: for older or altered buildings.</li><li><a href="/services/party-wall.html">Party wall advice</a>: notices and awards.</li></ul>' }), contact: page({ title: `Contact us - ${NAME}`, description: 'Call or email Pellow Brook Surveyors.', body: '<h1>Contact us</h1><p>Call us on 01632 960418 or email <a href="mailto:info@pellowbrook-surveyors.example">info@pellowbrook-surveyors.example</a>.</p><p>We aim to reply within two working days.</p><form action="/contact.php" method="post"><input name="email"><button>Send</button></form>' }) }[q.get('page')] ?? page(HOME)),
  '/about-us/': () => page({ ...ABOUT, canonical: '/about-us/' }),
  '/about-us.html': { status: 301, location: '/about-us/' },
  '/print.php': (q) => (q.get('page') === 'about' ? page({ ...ABOUT, canonical: '/about-us/', noindex: true }) : null),
  '/team.php': () => page({ title: `Our surveyors - ${NAME}`, description: 'The people who will survey your house.', body: '<h1>Our surveyors</h1><h2>Ruth Calloway</h2><p>Founder and chartered surveyor</p><h2>Dev Lindqvist</h2><p>Building surveyor</p><h2>Ana Moreno</h2><p>Office manager</p><p><a href="/about-us.html">Back to About us</a></p>' }),
  '/services/homebuyer-survey.html': () => page(HOMEBUYER),
  '/Services/Homebuyer-Survey.html': () => page(HOMEBUYER),
  '/services/building-survey.html': () => page(SERVICE('Building survey', 'A full building survey for older, altered or unusual buildings, with costs and priorities for each defect.', '<p>For older, altered or unusual buildings. We go into the roof space and under the floors where we can.</p><p>From &pound;750.</p>')),
  '/services/party-wall.html': () => page(SERVICE('Party wall advice', 'Party wall notices and awards for neighbours on both sides of the wall.', '<p>Building on or near a shared wall needs notice to your neighbour. We serve notices and act as surveyor for either side.</p>')),
  '/services/surveys-for-landlords.html': () => page(SERVICE('Surveys for landlords', 'Condition reports for landlords before a tenancy starts.', '<p>A condition report before a tenancy starts.</p>')),
  '/prices.html': () => page({ title: `Prices - ${NAME}`, description: 'What our surveys cost.', body: '<h1>Our fees</h1><table><tr><th>Service</th><th>Fee</th></tr><tr><td>Homebuyer survey</td><td>from &pound;450</td></tr><tr><td>Building survey</td><td>from &pound;750</td></tr><tr><td>Party wall advice</td><td>&pound;120 an hour</td></tr></table><p>All fees include VAT.</p><p>Not sure which survey you need? The first phone call is free.</p>' }),
  '/old-prices.php': { status: 301, location: '/prices.html' },
  '/how-it-works.html': () => page({ title: `How it works - ${NAME}`, description: 'What happens from your first call to your report.', body: '<h1>How it works</h1><h2>What happens when you book</h2><ol><li>Call or email us with the address of the property.</li><li>We send a quote and our terms within one working day.</li><li>A surveyor visits the property; the visit takes two to four hours.</li><li>You receive the written report within five working days of the visit.</li></ol>' }),
  '/news/': (q) => (q.get('p') === '2'
    ? page({ title: `News - page 2 - ${NAME}`, description: '', body: '<h1>News</h1><ul><li><a href="/news/2019/03/damp-myths.html">Five damp myths</a></li></ul><p><a href="/news/">Newer posts</a></p>' })
    : page({ title: `News - ${NAME}`, description: 'Advice and news from Pellow Brook.', body: '<h1>News</h1><ul><li><a href="/news/2021/01/survey-levels-explained.html">Survey levels explained</a></li><li><a href="/news/2019/07/japanese-knotweed.html">Japanese knotweed and your mortgage</a></li></ul><p><a href="/news/?p=2">Older posts</a> | <a href="/news/category/advice/">Advice</a> | <a href="/news/feed/">RSS</a> | <a href="/search.php?q=damp">Search the news for damp</a></p>' })),
  '/news/category/advice/': () => page({ title: `Advice - News - ${NAME}`, description: '', body: '<h1>Advice</h1><ul><li><a href="/news/2021/01/survey-levels-explained.html">Survey levels explained</a></li><li><a href="/news/2019/07/japanese-knotweed.html">Japanese knotweed and your mortgage</a></li><li><a href="/news/2019/03/damp-myths.html">Five damp myths</a></li></ul>' }),
  '/news/2019/03/damp-myths.html': () => page(POST('Five damp myths', '12 March 2019', '<p>Not every damp patch means rising damp. Most damp in older houses comes from rain getting in, or from condensation.</p><h2>Myth one: it is always rising damp</h2><p>True rising damp is rare. Look at gutters and downpipes first.</p>')),
  '/news/2019/07/japanese-knotweed.html': () => page(POST('Japanese knotweed and your mortgage', '2 July 2019', '<p>Lenders ask about knotweed within three metres of a house. A survey will say whether we saw any.</p>')),
  '/news/2021/01/survey-levels-explained.html': () => page(POST('Survey levels explained', '18 January 2021', '<p>A homebuyer survey suits a conventional house in reasonable condition. A building survey suits an older or altered one.</p>')),
  '/news/feed/': { status: 200, type: 'application/rss+xml', body: '<?xml version="1.0"?><rss version="2.0"><channel><title>News</title></channel></rss>' },
  '/downloads/survey-sample-report.pdf': { status: 200, type: 'application/pdf', body: '%PDF-1.4\n% an invented sample report\n%%EOF\n' },
  '/testimonials.html': () => page({ title: `What our clients say - ${NAME}`, description: 'Words from people we have surveyed for.', body: '<h1>What our clients say</h1><blockquote>&ldquo;Ruth found the damp the agent had painted over. Worth every penny.&rdquo; &mdash; Mr and Mrs D., Marlwick</blockquote><blockquote>&ldquo;Clear, quick and no jargon. The report was with us in four days.&rdquo; &mdash; J. Okonedo, Upper Marlwick</blockquote><p>See <a href="/old-prices.php">our prices</a>.</p>' }),
  '/privacy.html': () => page({ title: `Privacy policy - ${NAME}`, description: 'How we use your details.', body: '<h1>Privacy policy</h1><p>We use your details to reply to you and to carry out your survey.</p>' }),
  '/login.php': () => page({ title: `Client login - ${NAME}`, description: '', body: '<h1>Client login</h1><form action="/login.php" method="post"><input name="user"><input name="pass" type="password"><button>Log in</button></form>' }),
  '/search.php': () => page({ title: `Search - ${NAME}`, description: '', body: '<h1>Search</h1><form action="/search.php"><input name="q"><button>Search</button></form>' }),
  '/gallery/': () => page({ title: `Gallery - ${NAME}`, description: 'Photographs from our surveys.', body: '<h1>Gallery</h1><p>A few of the houses we have surveyed.</p><img src="/img/house1.jpg" alt="A stone cottage in Marlwick">' }),
  '/links.html': () => page({ title: `Useful links - ${NAME}`, description: 'Other organisations that may help.', body: '<h1>Useful links</h1><p>Websites that buyers have found useful.</p>' }),
};

const SITEMAP = ['/', '/index.php?page=about', '/index.php?page=services', '/index.php?page=contact', '/services/homebuyer-survey.html', '/services/building-survey.html', '/services/party-wall.html', '/services/asbestos.html', '/services/surveys-for-landlords.html', '/prices.html', '/how-it-works.html', '/news/', '/news/2019/03/damp-myths.html', '/news/2019/07/japanese-knotweed.html', '/news/2021/01/survey-levels-explained.html', '/testimonials.html', '/privacy.html', '/gallery/', '/team.php'];

export function serveLegacySite() {
  const hits = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    hits.push(u.pathname + u.search);
    const origin = `http://${req.headers.host}`;
    if (u.pathname === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }).end(`User-agent: *\nDisallow: /cgi-bin/\n\nSitemap: ${origin}/sitemap.xml\n`); return; }
    if (u.pathname === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${SITEMAP.map((p) => `<url><loc>${origin}${p.replace(/&/g, '&amp;')}</loc><lastmod>2019-08-01</lastmod></url>`).join('')}</urlset>`);
      return;
    }
    const route = ROUTES[u.pathname];
    const out = typeof route === 'function' ? route(u.searchParams) : route;
    if (out == null) { res.writeHead(404, { 'content-type': 'text/html' }).end(page({ title: 'Page not found', body: '<h1>Sorry, that page has gone</h1>' })); return; }
    if (typeof out === 'string') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(out); return; }
    if (out.location) { res.writeHead(out.status, { location: out.location }).end(); return; }
    res.writeHead(out.status, { 'content-type': out.type }).end(out.body);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((c) => { server.closeAllConnections?.(); server.close(c); }) })));
}
