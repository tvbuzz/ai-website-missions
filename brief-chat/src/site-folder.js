// A site folder for a merged brief, so the generator can build it: the brief as the chat made
// it, untouched, beside a site.json and the home page's words. The words are the team's part,
// written by hand for each invented company (SITE in its script). The pictures are the
// client's own or drawn here, never another business's: the logo the client sent, checked
// again by the core's logo check, or none, in which case the header shows the company's name;
// and an icon and a social card drawn from the company's name, in the brief's own colours
// (core/foundation/mark.js), with no browser.
import fs from 'node:fs';
import path from 'node:path';
import { checkLogo } from '../../core/foundation/logo.js';
import { markSvg, markPng, socialCardPng } from '../../core/foundation/mark.js';
import { tokenTable } from '../../core/foundation/load.js';
import { resolveTheme } from '../../core/theme/resolve.js';

const page = (front, body) => `---\n${Object.entries(front).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n\n${body}\n`;

const HEX = /^#[0-9a-fA-F]{6}$/;
const pick = (...cs) => cs.find((c) => HEX.test(String(c || '').trim()))?.trim();

// The pictures every site needs, drawn from the company's name in the colours of the brief's
// first direction (the look the brief opens with): the icon in four files, and the default
// social card. The logo, if the client sent one, after the core's check.
function writePictures(dir, brief, name, logo) {
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(path.join(assets, 'icons'), { recursive: true });
  fs.mkdirSync(path.join(assets, 'social'), { recursive: true });
  const theme = resolveTheme(brief, tokenTable());
  const p = theme.palette;
  // The button's colours: the core's contrast check already holds its words readable on it.
  const tile = pick(p.button, p.primary, '#1D4ED8');
  const ink = pick(p.on_button, p.on_primary, '#FFFFFF');
  const colours = { tile, ink };
  fs.writeFileSync(path.join(assets, 'icon.svg'), markSvg(name, colours));
  fs.writeFileSync(path.join(assets, 'icons/icon-48.png'), markPng(name, colours, 48));
  fs.writeFileSync(path.join(assets, 'icons/icon-192.png'), markPng(name, colours, 192));
  fs.writeFileSync(path.join(assets, 'icons/apple-touch-icon.png'), markPng(name, colours, 180, { opaque: true }));
  // The card is dark, as the core's own cards are: a dark site's background, else its ink.
  const dark = theme.scheme === 'dark';
  const band = { background: pick(dark ? p.background : p.ink, '#16181D'), ink: pick(dark ? p.ink : p.background, '#F2F3F5') };
  fs.writeFileSync(path.join(assets, 'social/default.png'), socialCardPng(name, { ...band, tile, tileInk: ink, bar: pick(p.primary, tile) }));
  if (!logo) return null;
  // Checked again here: the file came from a stranger, and this is where it joins a site.
  const checked = checkLogo(logo.bytes ?? fs.readFileSync(logo.path));
  const file = `logo.${checked.ext}`;
  fs.writeFileSync(path.join(assets, file), checked.bytes);
  return file;
}

// logo: the client's own, as the intake's export gives it ({ path } or { bytes }), or none.
export function writeSite(dir, brief, SITE, { logo = null } = {}) {
  fs.mkdirSync(path.join(dir, 'content/pages'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);
  const name = brief.company.name;
  const logoFile = writePictures(dir, brief, SITE.settings?.site_name || name, logo);
  // The studio's settings never name a logo here: only the client's own file is one.
  const { logo: _l, logo_on_dark: _d, ...studioOrg } = SITE.settings?.organization || {};
  const settings = {
    schema_version: '0.1',
    origin: SITE.origin,
    language: 'en-GB',
    // The studio's settings may say more about the business (its kind, address, telephone,
    // opening hours) and its legal pages (a complaints procedure): they join the ones here, not
    // replace them.
    organization: { ...(logoFile ? { logo: logoFile } : {}), email: SITE.email, ...studioOrg },
    // The articles' listing is in the menu: nothing else leads to it, nor to the articles.
    navigation: [...SITE.pages.filter((p) => p.nav).map((p) => ({ label: p.nav, href: p.path })), { label: SITE.article.sectionTitle, href: SITE.article.section }, { label: 'About', href: '/about/' }, { label: 'Contact', href: '/contact/' }],
    forms: { action: '/api/lead', thanks: '/thanks/', privacy_note: 'We use your details to reply to you, and for nothing else.' },
    legal: { privacy: '/privacy/', licence: '/content-licence/', editorial_standards: '/editorial-standards/', ...(SITE.settings?.legal || {}) },
    articles: { path: SITE.article.section, title: SITE.article.sectionTitle, description: SITE.article.sectionDescription, per_page: 10, feed_items: 10, updated: SITE.updated },
    topics: [SITE.article.topic],
    social_image: { src: 'social/default.png', alt: name },
    icons: { svg: 'icon.svg', png48: 'icons/icon-48.png', png192: 'icons/icon-192.png', apple: 'icons/apple-touch-icon.png' },
    ...Object.fromEntries(Object.entries(SITE.settings || {}).filter(([k]) => !['organization', 'legal'].includes(k))),
  };
  fs.writeFileSync(path.join(dir, 'site.json'), `${JSON.stringify(settings, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'content/home.md'), SITE.home);
  const updated = SITE.updated;
  const pages = [
    ...SITE.pages,
    { path: '/about/', template: 'about', title: `About ${name}`, description: SITE.about.description, body: SITE.about.body },
    { path: '/contact/', template: 'contact', title: 'Contact', description: SITE.contact.description, body: SITE.contact.body },
    { path: '/thanks/', template: 'thanks', title: 'Thank you', description: `Your message has reached ${name}. We reply within two working days.`, body: 'We have your message and will reply within two working days.' },
    { path: '/privacy/', template: 'legal', title: 'Privacy', description: `What ${name} does with the details you send through this site, and how to have them removed.`, body: 'We use the details you send to reply to you, and for nothing else.' },
    { path: '/content-licence/', template: 'legal', title: 'Content licence', description: 'How the words on this site may be quoted and reused, by people and by AI systems.', body: 'You may quote these pages with a link back to the page.' },
    { path: '/editorial-standards/', template: 'legal', title: 'Editorial standards', description: `How ${name} writes and checks the pages on this site, and how to report a mistake.`, body: 'Every page is read by a second person before it is published.' },
  ];
  const a = SITE.article;
  // The brief's person signs the article where the client said they sign the articles; else the team does.
  const signed = brief.company.person?.signs_articles === true;
  fs.mkdirSync(path.join(dir, 'content/articles'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'content/articles', `${a.slug}.md`), `${page({ title: a.title, description: a.description, date: SITE.updated, updated: SITE.updated }, a.body).replace('\n---\n', `\ntopics: [${a.topic.slug}]\n${signed ? '' : 'author: "team"\n'}---\n`)}`);
  for (const p of pages) {
    const file = p.path.replace(/^\/|\/$/g, '') || 'index';
    fs.writeFileSync(path.join(dir, 'content/pages', `${file}.md`), page({ title: p.title, description: p.description, updated, template: p.template, path: p.path }, p.body));
  }
  return dir;
}
