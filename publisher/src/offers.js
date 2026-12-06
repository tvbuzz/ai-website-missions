// A site's offers and the lead store's list of them, held together.
//
// A site names its offers in its own settings (lead_offers in site.json): a key, a
// kind (download, newsletter, enquiry), a title, and for a download the address of
// its file. A form on a page carries the keys of the offers it is for. The lead
// store keeps its own list of each site's offers, by key, and that list alone
// decides what comes of a key: one that the store lacks is kept beside the lead as
// the sender's word, and brings no download; a download goes out only where the
// store's list holds its address.
//
// So the site's settings are the one list. The generator writes it into build.json
// beside the build (lead_offers). For a site with a lead store:
//
//   publish      reads that list, keeps it with the version, and counts it in the
//                version's digest: a change of offers is a new version
//   store-token  adds a new site to the store with that list as its offers, or
//                refuses settings for the store whose offers say otherwise
//   live         reads the store's list and stops while it differs from the
//                version's, naming every offer that is on one side only and every
//                download that would not go out as the site says, unless told to
//                go on (--offers-differ)
//   store-admin  set-offers puts the build's list in place of the store's
//
// A folder that the generator did not build, or a build.json from before the list
// was written, names no offers: nothing is compared, and the log says so.

// The store's own rule for a key (lead-store/src/validate.js) and the form
// function's (core/foundation/forms/lead-handler.js).
export const OFFER_KEY = /^[a-z0-9-]{1,60}$/;
export const OFFER_KINDS = Object.freeze(['download', 'newsletter', 'enquiry']);
// What the store keeps of a site: at most fifty offers, a title of at most 150.
const MAX_OFFERS = 50;
const MAX_TITLE = 150;

// The flag that lets "live" go on though the lists differ or could not be compared.
export const OFFERS_DIFFER_FLAG = '--offers-differ';

export class OffersRefused extends Error {}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A title as the store keeps it (lead-store/src/util.js, oneLine): carriage
// returns as line feeds, its control characters and the marks that turn the
// text's direction taken out, trimmed, its lines joined with a space. A title
// is taken only where it is already so, has something in it, and is at most
// 150 long, counted as the store counts (JavaScript's length): a title that the
// store would change, or refuse, is refused here, before anything is sent.
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
export const storeTitle = (value) => String(value ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim().replace(/\s*\n\s*/g, ' ');
export const titleTaken = (title) => typeof title === 'string' && title !== '' && title.length <= MAX_TITLE && storeTitle(title) === title;

// A download's address as the store keeps it, or '' for none that it would take.
export function downloadAddress(value) {
  if (typeof value !== 'string' || value === '') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 500 ? url.href : '';
  } catch {
    return '';
  }
}

// The list as build.json gives it (its "lead_offers"), checked. Answers null when
// the build names none (no build.json, or one that has no such list), and the
// list otherwise, as [{ key, kind, title, download? }] in the settings' order.
// A list that is there and is not what the generator writes is refused: the one
// statement of the site's offers is then lost, and nothing is guessed.
export function offersOfBuild(raw, { where = 'build.json beside the folder' } = {}) {
  if (raw === undefined) return null;
  const refuse = (why) => {
    throw new OffersRefused(`The list of offers in ${where} ("lead_offers") ${why}, so the site's offers cannot be told and nothing was planned, saved or sent. Build the site again.`);
  };
  if (!Array.isArray(raw)) refuse('is not a list');
  if (raw.length > MAX_OFFERS) refuse(`holds ${raw.length} offers, and the lead store keeps at most ${MAX_OFFERS} for a site`);
  const seen = new Set();
  return raw.map((offer, i) => {
    if (!isObject(offer)) refuse(`holds something other than an offer at place ${i + 1}`);
    const { key, kind, title, download } = offer;
    if (typeof key !== 'string' || !OFFER_KEY.test(key)) refuse(`holds a key that the lead store does not take at place ${i + 1}: small letters, digits and "-", at most 60`);
    if (seen.has(key)) refuse(`names the offer "${key}" twice`);
    seen.add(key);
    if (!OFFER_KINDS.includes(kind)) refuse(`gives the offer "${key}" a kind other than ${OFFER_KINDS.join(', ')}`);
    if (!titleTaken(title)) refuse(`gives the offer "${key}" no title, one of more than ${MAX_TITLE} characters, or one with a control character, a mark that turns the text's direction, a line break or a blank at either end, which the lead store would take out`);
    if (download !== undefined) {
      if (kind !== 'download') refuse(`gives the offer "${key}", which is no download, a download`);
      if (!downloadAddress(download)) refuse(`gives the offer "${key}" a download that is not an https address the lead store takes`);
    }
    return { key, kind, title, ...(download !== undefined ? { download } : {}) };
  });
}

// The list in the form that the store keeps: { key: { title, download_url? } }.
export function storeOffersOf(list) {
  return Object.fromEntries(list.map((offer) => [offer.key, offer.download ? { title: offer.title, download_url: offer.download } : { title: offer.title }]));
}

// The two lists side by side. list: the site's, as offersOfBuild answers it.
// store: the store's offers of the site, as it keeps them ({ key: { title,
// download_url? } }). Titles are not compared: the store names an offer in its
// notices by its own title, and a title of other words changes nothing a visitor
// gets. Answers what differs, each a list of keys:
//
//   siteOnly          the site names it, the store lacks it: a lead that asks for
//                     it is kept with the offer as the sender's word, and a
//                     download never goes out
//   storeOnly         the store has it, the site names none: no form of the site
//                     sends it, or a form that the site no longer has
//   noDownload        the site's settings name a file for a download, and the
//                     store has none for it: nothing is mailed. A download whose
//                     settings name no file is the site's own choice, which the
//                     build notes; the store may have a file for it or none
//   otherDownload     both name a file, and not the same one
//   unaskedDownload   no download by the site's settings, and the store mails a
//                     file to whoever asks for it
export function compareOffers(list, store) {
  const storeOffers = isObject(store) ? store : {};
  const keys = new Set(list.map((offer) => offer.key));
  const diff = { siteOnly: [], storeOnly: [], noDownload: [], otherDownload: [], unaskedDownload: [] };
  for (const offer of list) {
    if (!Object.hasOwn(storeOffers, offer.key)) {
      diff.siteOnly.push(offer.key);
      continue;
    }
    // The store mails whatever its list holds as a file, also an address that
    // its rule of today would not take (a row written before it): such a value
    // counts as a file, as it stands.
    const raw = isObject(storeOffers[offer.key]) ? storeOffers[offer.key].download_url : undefined;
    const theirs = typeof raw === 'string' && raw !== '' ? downloadAddress(raw) || raw : raw ? String(raw) : '';
    if (offer.kind === 'download') {
      if (offer.download && !theirs) diff.noDownload.push(offer.key);
      else if (offer.download && downloadAddress(offer.download) !== theirs) diff.otherDownload.push(offer.key);
    } else if (theirs) {
      diff.unaskedDownload.push(offer.key);
    }
  }
  for (const key of Object.keys(storeOffers)) if (!keys.has(key)) diff.storeOnly.push(key);
  diff.same = Object.values(diff).every((keysOf) => keysOf.length === 0);
  return diff;
}

const quoted = (keys) => keys.map((key) => `"${key}"`).join(', ');
const one = (keys, a, many) => (keys.length === 1 ? a : many);

// What differs, in words, one sentence for each kind of difference.
export function sayOffers(diff) {
  const lines = [];
  if (diff.siteOnly.length) lines.push(`The site names ${one(diff.siteOnly, 'the offer', 'the offers')} ${quoted(diff.siteOnly)} and the lead store has ${one(diff.siteOnly, 'it', 'them')} not: a form that asks for ${one(diff.siteOnly, 'it', 'one')} is kept with the offer as the sender's own word, and no download goes out.`);
  if (diff.storeOnly.length) lines.push(`The lead store has ${one(diff.storeOnly, 'the offer', 'the offers')} ${quoted(diff.storeOnly)} for the site, and the site's settings name ${one(diff.storeOnly, 'it', 'them')} not.`);
  if (diff.noDownload.length) lines.push(`For ${one(diff.noDownload, 'the offer', 'the offers')} ${quoted(diff.noDownload)} the site's settings name a file, and the lead store has none: nothing is mailed to whoever asks.`);
  if (diff.otherDownload.length) lines.push(`For ${one(diff.otherDownload, 'the offer', 'the offers')} ${quoted(diff.otherDownload)} the lead store mails another file than the site's settings name.`);
  if (diff.unaskedDownload.length) lines.push(`${one(diff.unaskedDownload, 'The offer', 'The offers')} ${quoted(diff.unaskedDownload)} ${one(diff.unaskedDownload, 'is no download', 'are no downloads')} by the site's settings, and the lead store mails a file to whoever asks for ${one(diff.unaskedDownload, 'it', 'them')}.`);
  return lines.join(' ');
}

// The keys whose titles differ between the two lists: "live" leaves them
// alone, and "set-offers" puts them right too, since the store's notices
// name an offer by the store's own title.
export function otherTitles(list, store) {
  const storeOffers = isObject(store) ? store : {};
  return list.filter((offer) => isObject(storeOffers[offer.key]) && storeOffers[offer.key].title !== offer.title).map((offer) => offer.key);
}

// The same, as an answer's field: the keys of each kind of difference that has any.
export function offersField(diff) {
  return Object.fromEntries(Object.entries(diff).filter(([name, keys]) => name !== 'same' && keys.length > 0));
}
