// Markdown to HTML, with the rules every site keeps: no raw HTML or script from
// a content file, outside links marked as such, images through the image helper,
// and headings that never compete with the page's one h1.
import { Marked } from 'marked';
import { esc, slugify } from './util.js';
import { isExternal } from './urls.js';

// A guess at how much Markdown fills the first screen of a wide window.
const FIRST_SCREEN = 1500;
const SAFE = /^(https?:|mailto:|tel:|\/|#)/i;

export function renderMarkdown(md, { img } = {}) {
  const used = new Map();
  const headings = [];
  const marked = new Marked({
    gfm: true,
    renderer: {
      html({ text }) { return esc(text); },
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const level = Math.max(2, depth);
        let id = slugify(inner.replace(/<[^>]+>/g, '')) || 'section';
        const n = (used.get(id) || 0) + 1; used.set(id, n);
        if (n > 1) id = `${id}-${n}`;
        if (level === 2) headings.push({ id, text: inner.replace(/<[^>]+>/g, '') });
        return `<h${level} id="${id}">${inner}</h${level}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        if (!SAFE.test(href)) return inner;
        const t = title ? ` title="${esc(title)}"` : '';
        const ext = isExternal(href) && !/^(mailto|tel):/i.test(href) ? ' rel="noopener noreferrer" target="_blank"' : '';
        return `<a href="${esc(href)}"${t}${ext}>${inner}</a>`;
      },
      image({ href, text, raw: source }) {
        if (!img) return esc(text);
        // An image near the top of the text is probably on the first screen, where
        // it may be the largest thing painted: it must not wait. The helper gives
        // high priority to one image a page at most.
        const early = (md || '').indexOf(source) < FIRST_SCREEN;
        return `<figure class="figure">${img(href, { alt: text || '', priority: early, sizes: '(min-width: 48rem) 42rem, 100vw' })}</figure>`;
      },
    },
  });
  return { html: marked.parse(md || '').trim(), headings };
}

// One line of text: emphasis, code and links, never a list, a heading or a second paragraph.
const inlineOnly = new Marked({
  gfm: true,
  renderer: {
    html({ text }) { return esc(text); },
    image({ text }) { return esc(text); },
    br() { return ' '; },
    link({ href, tokens }) {
      const inner = this.parser.parseInline(tokens);
      if (!SAFE.test(href)) return inner;
      const ext = isExternal(href) && !/^(mailto|tel):/i.test(href) ? ' rel="noopener noreferrer" target="_blank"' : '';
      return `<a href="${esc(href)}"${ext}>${inner}</a>`;
    },
  },
});
export const inlineMarkdown = (md) => inlineOnly.parseInline(String(md ?? '').replace(/\s*\n\s*/g, ' ').trim());
