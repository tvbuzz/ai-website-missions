// Keeps the key out of everything a person or a file can see.
//
// The key lives in one environment variable and is read at the moment of a
// call. These helpers are the second line: whatever text leaves the module (a
// log line, an error, a dry-run print) passes through scrub(), which blanks
// the key and anything that looks like a bearer token, and whatever Cloudflare
// answers passes through scrubDeep() before the module looks at it, so that a
// key echoed back in an answer never reaches an error object or the record.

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

export function scrub(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret !== 'string') continue;
    for (const form of formsOf(secret)) out = out.split(form).join(HIDDEN);
  }
  return out.replace(/(Bearer\s+)(?!\$)[A-Za-z0-9._~+/=-]{6,}/g, `$1${HIDDEN}`);
}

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
