// Response headers, in the _headers format Cloudflare reads for static files.
// The reference site sends no content-security or transport-security header; every site built here does.
const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };

export function headersFile(site, { formAction, tags = [], styleHashes = [] }) {
  const formOrigin = origin(formAction);
  const tagOrigins = [...new Set(tags.map((t) => origin(t.src)).filter(Boolean))];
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
  Strict-Transport-Security: max-age=31536000; includeSubDomains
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
