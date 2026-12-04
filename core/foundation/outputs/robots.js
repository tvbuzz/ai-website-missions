// Open to every crawler, AI crawlers included; names the sitemap.
// A draft build is for the client's eyes: it asks every crawler to stay out.
export function robots(site, formAction, { draft = false } = {}) {
  if (draft) return 'User-agent: *\nDisallow: /\n';
  const lines = ['User-agent: *', 'Allow: /'];
  if (formAction.startsWith('/')) lines.push(`Disallow: ${formAction}`);
  return `${lines.join('\n')}\n\nSitemap: ${site.urls.sitemap}\n`;
}
