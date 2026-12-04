// Keeps the key out of everything a person or a file can see.
//
// The key lives in one environment variable and is read at the moment of a
// call. These helpers are the second line: whatever text leaves the module (a
// log line, an error, a dry-run print) passes through scrub(), which blanks
// the key and anything that looks like a bearer token.

export const TOKEN_VARIABLE = 'CLOUDFLARE_API_TOKEN';
export const HIDDEN = '[hidden]';

export function scrub(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) out = out.split(secret).join(HIDDEN);
  }
  return out.replace(/(Bearer\s+)(?!\$)[A-Za-z0-9._~+/=-]{6,}/g, `$1${HIDDEN}`);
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
