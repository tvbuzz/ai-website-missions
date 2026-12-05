// Response headers, in the _headers format Cloudflare reads for static files.
// The reference site sends no content-security or transport-security header; every site built here does.
// Transport security covers the site's own host. It reaches the client's other subdomains (a shop,
// a mail panel) only when site.json asks for it: for a year, those would then have to be https too.
import { BuildError } from '../util.js';

// A host that goes into the security header is written there as it stands, so it may hold
// nothing the header gives a meaning to. A URL parser accepts "a.example;frame-ancestors" and
// "*" as host names; in the header the first starts a new rule and the second allows every host.
const HOST = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/;
export function sourceFor(address, what) {
  if (address === undefined || address === null || address === '') return null;
  if (typeof address === 'string' && /^\/(?![/\\])/.test(address)) return null; // a path on the site itself: covered by 'self'
  let o;
  try { o = new URL(address).origin; } catch { o = ''; }
  if (!HOST.test(o)) throw new BuildError(`${what} names the host "${String(address).slice(0, 80)}", which is not a plain host name (letters, digits, hyphens and dots). It would be written into the security header, so the build stops`);
  return o;
}

export function headersFile(site, { formAction, tags = [], styleHashes = [], hstsSubdomains = false }) {
  const formOrigin = sourceFor(formAction, 'The form address (site.json, forms.action)');
  const tagOrigins = [...new Set(tags.map((t) => sourceFor(t.src, `The tracking tag "${t.id}" (site.json, analytics.tags)`)).filter(Boolean))];
  for (const h of styleHashes) if (!/^[A-Za-z0-9+/]+=*$/.test(h)) throw new BuildError('A style hash for the security header is not base64');
  const csp = [
    "default-src 'self'",
    `script-src 'self'${tagOrigins.map((o) => ` ${o}`).join('')}`,
    `style-src 'self'${styleHashes.map((h) => ` 'sha256-${h}'`).join('')}`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${[formOrigin, ...tagOrigins].filter(Boolean).map((o) => ` ${o}`).join('')}`,
    `form-action 'self'${formOrigin ? ` ${formOrigin}` : ''}`,
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ');
  return `/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=31536000${hstsSubdomains ? '; includeSubDomains' : ''}
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
}

export function redirectsFile(redirects = []) {
  return redirects.map((r) => `${r.from} ${r.to} ${r.status || 301}`).join('\n') + (redirects.length ? '\n' : '');
}
