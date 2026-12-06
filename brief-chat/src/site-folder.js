// A site folder for a merged brief, so the generator can build it: the brief as the chat made
// it, untouched, beside a site.json and the home page's words. The words are the team's part,
// written by hand for each invented company (SITE in its script); the icons, logo and social
// image are the generator's own test fixture's.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'test/fixtures/minimal-site');

const page = (front, body) => `---\n${Object.entries(front).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n\n${body}\n`;

export function writeSite(dir, brief, SITE) {
  fs.mkdirSync(path.join(dir, 'content/pages'), { recursive: true });
  fs.cpSync(path.join(FIXTURE, 'assets'), path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);
  const name = brief.company.name;
  const settings = {
    schema_version: '0.1',
    origin: SITE.origin,
    language: 'en-GB',
    // The studio's settings may say more about the business (its kind, address, telephone,
    // opening hours) and its legal pages (a complaints procedure): they join the ones here, not
    // replace them.
    organization: { logo: 'logo.svg', email: SITE.email, ...(SITE.settings?.organization || {}) },
    // The articles' listing is in the menu: nothing else leads to it, nor to the articles.
    navigation: [...SITE.pages.filter((p) => p.nav).map((p) => ({ label: p.nav, href: p.path })), { label: SITE.article.sectionTitle, href: SITE.article.section }, { label: 'About', href: '/about/' }, { label: 'Contact', href: '/contact/' }],
    forms: { action: '/api/lead', thanks: '/thanks/', privacy_note: 'We use your details to reply to you, and for nothing else.' },
    legal: { privacy: '/privacy/', licence: '/content-licence/', editorial_standards: '/editorial-standards/', ...(SITE.settings?.legal || {}) },
    articles: { path: SITE.article.section, title: SITE.article.sectionTitle, description: SITE.article.sectionDescription, per_page: 10, feed_items: 10, updated: SITE.updated },
    topics: [SITE.article.topic],
    social_image: { src: 'social/default.jpg', alt: name },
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
