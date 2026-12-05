// Keeps the key out of everything a person or a file can see.
//
// The key lives in one environment variable and is read at the moment of a
// call. These helpers are the second line: whatever text leaves the module (a
// log line, an error, a dry-run print) passes through scrub(), which blanks
// the key and anything that looks like a bearer token, and whatever Cloudflare
// answers passes through scrubDeep() before the module looks at it, so that a
// key echoed back in an answer never reaches an error object or the record.
//
// Blanking changes a value, and some values of an answer must go on to the
// next call exactly as they came: a token, an id, a file hash. So only the
// key is blanked from an answer that succeeds; the short-lived tokens of an
// upload are blanked from the text of a failure and from nothing else (two
// tokens of one kind begin alike, and blanking one would cut the next). And a
// value that has to go on is looked at with cutByBlanking() first: if the
// blanking did cut into it, the run stops there and says so.

export const TOKEN_VARIABLE = 'CLOUDFLARE_API_TOKEN';
export const HIDDEN = '[hidden]';

// A key shorter than this is not a key (Cloudflare's are 40 characters), and
// a short string cannot be blanked from text without blanking half the text.
export const MIN_KEY_LENGTH = 16;

// Reads the key from an environment. A space or a line break at either end,
// as a paste leaves it, is cut off: the header and every later search for the
// key then use the same string. Answers null when the variable is unset or
// empty, and refuses a value that cannot be a key.
export function readKey(env) {
  const raw = env?.[TOKEN_VARIABLE];
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  if (key === '') return null;
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error(`The value of ${TOKEN_VARIABLE} has a space, a line break or another character inside it that no key has, so nothing was sent`);
  }
  if (key.length < MIN_KEY_LENGTH) {
    throw new Error(`The value of ${TOKEN_VARIABLE} is shorter than ${MIN_KEY_LENGTH} characters, which no key is, so nothing was sent`);
  }
  return key;
}

// The forms a secret may be echoed in: as it is, and in the usual encodings.
function formsOf(secret) {
  const forms = new Set([secret, secret.trim()]);
  for (const text of [...forms]) {
    if (text.length < 6) continue;
    const bytes = Buffer.from(text, 'utf8');
    forms.add(bytes.toString('base64'));
    forms.add(bytes.toString('base64').replace(/=+$/, ''));
    forms.add(bytes.toString('base64url'));
    forms.add(bytes.toString('hex'));
    forms.add(encodeURIComponent(text));
  }
  // Longest first, so that a form that contains another is blanked whole.
  return [...forms].filter((form) => form.length >= 6).sort((a, b) => b.length - a.length);
}

// The variable's value as it stands and as it is used, for blanking. Nothing
// is checked here: a value that readKey() refuses is blanked all the same.
export function secretsOf(env) {
  const raw = env?.[TOKEN_VARIABLE];
  return typeof raw === 'string' && raw.trim() !== '' ? [raw, raw.trim()] : [];
}

// Letters A to Z only, so that a text keeps its length and its places.
const lowered = (text) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

// Every place where the piece stands in the text, in either letter case. By
// plain search: a pattern built from a long token is refused as too large.
function blank(text, piece) {
  const low = lowered(text);
  const lowPiece = lowered(piece);
  let at = low.indexOf(lowPiece);
  if (at === -1) return text;
  let out = '';
  let kept = 0;
  for (; at !== -1; at = low.indexOf(lowPiece, kept)) {
    out += text.slice(kept, at) + HIDDEN;
    kept = at + lowPiece.length;
  }
  return out + text.slice(kept);
}

// A key that comes back cut short: any run of PIECE or more of its
// characters, in a row, is blanked too.
//
// One pass over the text. Every run of PIECE characters of the key is
// indexed by where it starts in the key; at each place of the text where such
// a run begins, the longest stretch that the text and the key share from
// there is blanked, and the pass goes on behind it. What is left of a longer
// shared stretch is a piece of the key itself, so it is found in its turn if
// it is PIECE long. The time grows with the length of the text, not with the
// cube of the key's: a token of some thousand characters, half repeated in a
// refusal, is blanked at once.
const PIECE = 16;
function blankPieces(text, key) {
  if (key.length <= PIECE || text.length < PIECE) return text;
  const lowKey = lowered(key);
  const startsOf = new Map();
  for (let start = 0; start + PIECE <= lowKey.length; start += 1) {
    const run = lowKey.slice(start, start + PIECE);
    if (startsOf.has(run)) startsOf.get(run).push(start);
    else startsOf.set(run, [start]);
  }
  const low = lowered(text);
  let out = '';
  let kept = 0;
  let at = 0;
  while (at + PIECE <= low.length) {
    const starts = startsOf.get(low.slice(at, at + PIECE));
    if (!starts) {
      at += 1;
      continue;
    }
    let longest = PIECE;
    for (const start of starts) {
      let length = PIECE;
      while (at + length < low.length && start + length < lowKey.length && low[at + length] === lowKey[start + length]) length += 1;
      if (length > longest) longest = length;
    }
    out += text.slice(kept, at) + HIDDEN;
    at += longest;
    kept = at;
  }
  return out + text.slice(kept);
}

// Upper and lower case count as the same: an echo in capitals, or with
// lower-case hexadecimal, is still the key.
export function scrub(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret !== 'string') continue;
    for (const form of formsOf(secret)) out = blank(out, form);
    out = blankPieces(out, secret.trim());
  }
  return out.replace(/(Bearer\s+)(?!\$)[A-Za-z0-9._~+/=-]{6,}/g, `$1${HIDDEN}`);
}

// Whether blanking took a piece out of a value.
export const cutByBlanking = (value) => typeof value === 'string' && value.includes(HIDDEN);

// The same for every string inside a parsed answer, names of fields included.
export function scrubDeep(value, secrets = []) {
  if (typeof value === 'string') return scrub(value, secrets);
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, secrets));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, inner]) => [scrub(name, secrets), scrubDeep(inner, secrets)]));
  }
  return value;
}

// A settings file must never carry a key. This refuses the usual field names,
// so that a key pasted into one by mistake stops the run before it is copied
// into the record.
const KEY_LIKE = /(token|secret|password|passwd|api[-_]?key|authorization|credential)/i;

export function assertNoKeys(value, where = 'settings') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoKeys(item, `${where}[${index}]`));
  } else if (value && typeof value === 'object') {
    for (const [name, inner] of Object.entries(value)) {
      if (KEY_LIKE.test(name)) {
        throw new Error(
          `${where}.${name}: a settings file must hold no key. The key is read from the environment variable ${TOKEN_VARIABLE} only.`,
        );
      }
      assertNoKeys(inner, `${where}.${name}`);
    }
  }
}
