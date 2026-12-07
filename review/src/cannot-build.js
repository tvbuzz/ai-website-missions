// What a client may ask for that no site built here can ever have, why, and what we can do in
// its place. The intake reads it to say so as soon as a must-have is given; the review reads it
// so that such a must-have never holds approval for good: the decision-maker sees it named, with
// the reason, and chooses one of the ways we can do instead, or to leave it out. Nothing is taken
// out of the brief: the must-have stays in it, in the client's words, and the choice is kept
// beside it (the round's outcome, and the words of the approval).
//
// Every site is plain pages with one enquiry form, and runs no other company's script: its
// security header lets a page load scripts, frames, pictures and fonts from its own host only
// (core/foundation/outputs/headers.js). So a live feed, a player or a map from another site, a
// shop, a booking calendar, a chat window, a log-in or comments cannot be on it. Each entry says
// that in plain words, for a client who has never heard of a security header.
//
// A rule is read by its words, as the core reads where a rule must hold: one of these is matched
// only where the words ask for the thing itself. A rule that asks for a link to it ("a link to our
// Instagram") is something we build, and is never matched. A must-not is never matched: a ban on
// something we can't build holds, and the decision-maker confirms that it is absent like any other.

const NETWORKS = {
  instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', twitter: 'X (Twitter)', linkedin: 'LinkedIn',
  pinterest: 'Pinterest', threads: 'Threads', bluesky: 'Bluesky', youtube: 'YouTube', vimeo: 'Vimeo',
  'google maps': 'Google Maps', 'google reviews': 'Google', tripadvisor: 'Tripadvisor', trustpilot: 'Trustpilot',
};
const networkIn = (text) => {
  const t = text.toLowerCase();
  const hit = Object.keys(NETWORKS).find((k) => new RegExp(`\\b${k}\\b`).test(t));
  return hit ? NETWORKS[hit] : null;
};
const SOCIAL = /\b(instagram|insta|facebook|tiktok|twitter|linkedin|pinterest|threads|bluesky)\b/i;
// A rule that asks for a link, a button or an address of the thing asks for what we build.
const ONLY_A_LINK = /\b(?:links?|button|handle|icon|address|url)\s+(?:to|for|of|through\s+to|that\s+goes\s+to|leading\s+to)\b|\blinked\b|\blinks?\s+(?:out|across)\b/i;

// A must-have is read clause by clause: "our latest case studies, and our LinkedIn" asks for two
// things, neither a feed. A clause ends at ";", at a full stop, or at a comma before "and" or "plus".
const clauses = (t) => t.split(/[;.](?:\s|$)|,\s*(?=(?:and|plus|as\s+well\s+as)\b)/i).map((c) => c.trim()).filter(Boolean);
// Words said of something the client does not do ("say that we don't sell online") ask for words,
// not for the thing: a trigger with "not", "never", "no" or "without" up to two words before it
// is not asked for.
const NOT_BEFORE = /\b(?:don['’]?t|doesn['’]?t|do\s+not|does\s+not|won['’]?t|will\s+not|can['’]?t|cannot|isn['’]?t|aren['’]?t|never|not|no|without)\s+(?:[\w'’-]+\s+){0,2}$/i;
const asked = (clause, re) => {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of clause.matchAll(g)) if (!NOT_BEFORE.test(clause.slice(0, m.index))) return true;
  return false;
};
// Two words near each other in one clause: at most two words between them, either way round.
const near = (clause, a, b) => new RegExp(`\\b(?:${a})\\b(?:\\s+[\\w'’-]+){0,2}\\s+(?:${b})\\b|\\b(?:${b})\\b(?:\\s+[\\w'’-]+){0,2}\\s+(?:${a})\\b`, 'i').test(clause);

const OUTSIDE_SCRIPT = 'A site built here runs no other company\'s code: that is what keeps it fast, private for its visitors and hard to break into.';

export const CANNOT_BUILD = [
  {
    id: 'social_feed',
    // The feed's word next to the network's own name: "our latest TikTok videos", "Instagram feed".
    test: (t) => SOCIAL.test(t) && near(t, SOCIAL.source.slice(3, -3), "feeds?|posts?|grid|wall|stream|timeline|widget|embed(?:ded)?|latest|live|pictures?\\s+from|photos?\\s+from|stories|reels|videos|photos|pictures"),
    what: (t) => `A live feed of posts from ${networkIn(t) || 'a social network'}`,
    why: (t) => `A live feed is a piece of ${networkIn(t) || 'that network'}'s own code that runs in each visitor's browser, follows them and slows the page. ${OUTSIDE_SCRIPT}`,
    instead: (t) => [
      { id: 'link', text: `A link to your ${networkIn(t) || 'social'} page in the footer of every page, which search engines also read as yours` },
    ],
  },
  {
    id: 'video_player',
    test: (t) => /\b(youtube|vimeo)\b/i.test(t) && /\b(video|player|embed(?:ded)?|play(?:s|ing)?|watch|channel)\b/i.test(t),
    what: (t) => `A ${networkIn(t) || 'video site'} player on the page`,
    why: (t) => `A player from ${networkIn(t) || 'a video site'} is that company's code, running in each visitor's browser and following them. ${OUTSIDE_SCRIPT}`,
    instead: (t) => [
      { id: 'link', text: `A link to the video on ${networkIn(t) || 'the site that hosts it'}, where it plays` },
    ],
  },
  {
    id: 'map',
    test: (t) => /\b(google\s+maps?|embedded\s+map|interactive\s+map|live\s+map|map\s+(?:embed|widget))\b/i.test(t) || (/\bmap\b/i.test(t) && /\b(embed(?:ded)?|interactive|zoom|google)\b/i.test(t)),
    what: () => 'A map from a map service, set in the page',
    why: () => `A map you can move and zoom is a map company's code, running in each visitor's browser. ${OUTSIDE_SCRIPT}`,
    instead: () => [
      { id: 'link', text: 'Your address, with a link that opens it in the visitor\'s own map app' },
    ],
  },
  {
    id: 'shop',
    test: (t) => asked(t, /\b(online\s+(?:shop|store|ordering|orders?|sales|payments?|checkout)|e-?commerce|web\s?shop|shopping\s+(?:cart|basket)|checkout|take\s+payments?|pay\s+online|(?:order|buy|sell|purchase)(?:ing|s)?\s+(?:[\w'’-]+\s+){0,3}online|(?:add|put)\s+to\s+(?:cart|basket))\b/i),
    what: () => 'Taking orders and payments on the site',
    why: () => 'Orders and payments need a shop behind the site: stock, a basket, a payment company and someone to keep it all safe. A site built here is plain pages with one enquiry form, so it can\'t take an order or a payment itself.',
    instead: () => [
      { id: 'link', text: 'A clear button that takes buyers to the shop or ordering service you already use' },
      { id: 'form', text: 'Orders asked for through the enquiry form, which you confirm and take payment for yourself' },
    ],
  },
  {
    id: 'booking',
    // A booking on the site itself, with its free times: a "table" is a booking only as "book a
    // table" or "table bookings", "live" only of times or bookings, a calendar only one to book in.
    // Words on how to book by phone or by email are something we build.
    test: (t) => /\b(book(?:ings?|ed)?|reserv(?:e|ation|ations)|appointments?)\b/i.test(t)
      && asked(t, /\b(?:(?:booking|reservation|appointment)s?\s+(?:calendar|diary|system|widget)|calendar\s+(?:to|for|where|that)\s+(?:[\w'’-]+\s+){0,4}(?:book|reserv)|availability|available\s+(?:times|slots|dates)|free\s+(?:times|slots|dates)|time\s*slots?|(?:real[- ]time|instant(?:ly)?|live)\s+(?:availability|bookings?|reservations?|booking|times|slots|diary|calendar)|book(?:ed|ings?)?\s+(?:[\w'’-]+\s+){0,3}(?:instantly|in\s+real[- ]time|straight\s+away)|confirmed\s+(?:at\s+once|straight\s+away|instantly))\b/i),
    what: () => 'Booking with live free times',
    why: () => 'Showing which times are free, and holding one for a visitor, needs a booking system behind the site that knows your diary. A site built here is plain pages with one enquiry form, so it can\'t show your free times or confirm a booking itself.',
    instead: () => [
      { id: 'link', text: 'A clear button that takes visitors to the booking service you already use' },
      { id: 'form', text: 'Booking requests through the enquiry form, which you confirm yourself' },
    ],
  },
  {
    id: 'chat',
    test: (t) => /\b(live\s+chat|chat\s*(?:bot|box|window|widget|bubble)|chatbot|whatsapp\s+(?:chat|widget|button\s+on\s+the\s+page))\b/i.test(t),
    what: () => 'A chat window on the site',
    why: () => `A chat window is a chat company's code that runs in each visitor's browser, and someone must answer it at once. ${OUTSIDE_SCRIPT}`,
    instead: () => [
      { id: 'form', text: 'The enquiry form, with your phone number and email beside it' },
    ],
  },
  {
    id: 'accounts',
    test: (t) => asked(t, /\b(log\s?-?ins?|sign\s?-?ins?|members?(?:'|’)?\s*(?:area|section|only|portal)|client\s+(?:portal|area|log\s?-?in)|customer\s+(?:accounts?|portal|area|log\s?-?in)|user\s+accounts?|password[- ]protected)\b/i),
    what: () => 'Accounts that people log in to',
    why: () => 'Accounts mean keeping people\'s passwords and private pages behind the site, and keeping them safe. A site built here is the same plain pages for everyone, with nothing behind them to log in to.',
    instead: () => [
      { id: 'link', text: 'A link to the portal or log-in page you already use, from every page' },
    ],
  },
  {
    id: 'comments',
    test: (t) => /\b(comments?\s+(?:on|under|section|box)|comment\s+on\s+(?:articles|posts)|leave\s+(?:a\s+)?(?:comments?|reviews?)|forum|message\s+board|guest\s?book)\b/i.test(t) && !/\bno\s+comments?\b/i.test(t),
    what: () => 'Visitors writing on the site',
    why: () => 'Comments and reviews written on the site need somewhere to keep them, and someone to clear spam and abuse before it shows. A site built here is plain pages that visitors read, with one enquiry form.',
    instead: () => [
      { id: 'form', text: 'Visitors write to you through the enquiry form, and you add the best as quotes, with their yes' },
    ],
  },
];

// The entry a must-have's words match, as shown to the client: what it is, why we can't build
// it, and what we can do instead. Null for anything we build, and for every must-not.
export function cannotBuild(rule, list = rule?.list ?? 'must_have') {
  if (list !== 'must_have') return null;
  const text = String(rule?.text ?? '');
  if (!text || ONLY_A_LINK.test(text)) return null;
  const part = clauses(text).find((c) => !ONLY_A_LINK.test(c) && CANNOT_BUILD.some((x) => x.test(c)));
  const e = part && CANNOT_BUILD.find((x) => x.test(part));
  if (!e) return null;
  return { kind: e.id, what: e.what(part), why: e.why(part), instead: e.instead(part) };
}

// The choices the decision-maker has for one such must-have: each way we can do instead, by its
// id, or to leave it out. The words of each, for the approval's sentence.
export const LEAVE_OUT = 'leave_out';
export function choicesFor(entry) {
  return [...entry.instead.map((i) => ({ id: i.id, text: i.text })), { id: LEAVE_OUT, text: 'Leave it out of the site' }];
}
export function choiceWords(entry, choice) {
  if (choice === LEAVE_OUT) return 'left out';
  const i = entry.instead.find((x) => x.id === choice);
  return i ? `in its place: ${i.text.charAt(0).toLowerCase()}${i.text.slice(1)}` : null;
}
