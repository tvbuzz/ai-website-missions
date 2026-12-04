// One address rule for every site: lower case, no file extension, always a
// trailing slash. A page at /about/ is the file about/index.html, which every
// static host serves the same way. (The reference site mixes both forms.)
export function pagePath(p) {
  let s = `/${String(p || '').trim()}/`.replace(/\/+/g, '/');
  if (!/^\/([a-z0-9][a-z0-9-]*\/)*$/.test(s)) throw new Error(`Not a valid page address: "${p}" (lower-case letters, digits and hyphens, in folders)`);
  return s;
}
export const fileFor = (path) => (path === '/' ? 'index.html' : `${path.slice(1)}index.html`);
export const abs = (site, path) => `${site.origin}${path}`;
export const isExternal = (href) => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
