// Markdown to HTML, with the rules every site keeps: no raw HTML or script from
// a content file, outside links marked as such, images through the image helper,
// and headings that never compete with the page's one h1.
import { Marked } from 'marked';
import { esc, slugify, BuildError } from './util.js';
import { isExternal } from './urls.js';

// A guess at how much Markdown fills the first screen of a wide window.
const FIRST_SCREEN = 1500;
const SCHEME = /^(https?:|mailto:|tel:|\/|#)/i;
// A link is kept only if a browser reads it as it is written. A backslash is read as a slash
// ("/\host/" leaves the site), and tabs and line breaks are dropped, so neither may be in one.
const SAFE = { test: (href) => typeof href === 'string' && SCHEME.test(href) && !/[\\\u0000-\u001f\u007f]/.test(href) && !/^\/\//.test(href) };

// A number in a short line of the copy can name the line of the brief's proof it states, written
// as a link: [38%](proof:p8). Only line() in blocks/figures.js reads that (inlineMarkdown with
// `proofs`): it shows the number as a figure with that line's source, and the words "proof:p8"
// never reach the page. Anywhere else such a link would lose its meaning without a word, so it
// stops the build and says where it may stand.
export const PROOF_LINK = /^proof:/i;
const proofLinkHere = (href, where) => {
  const e = new BuildError(`${where} names a line of the brief's proof as a link ("${String(href).slice(0, 40)}"), which only a headline, a lead, a section's heading or lead, a card's, a step's or an offer's line and the closing band's line can do: there the number is shown with that line's source. Write the number alone here`);
  e.unplaced = true; // the build adds which page it was
  return e;
};

// Plain words between marks are always escaped here. The library leaves text alone after a
// literal <kbd>, <code>, <pre> or <script> tag (it takes what follows for raw HTML), which let
// "<a/href=...>" and "<svg/onload=...>" through as real tags. Entities an author typed stay as typed.
const TEXT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escText = (s) => String(s ?? '').replace(/[<>"']|&(?!(#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g, (c) => TEXT[c]);
function text(token) { return token.tokens ? this.parser.parseInline(token.tokens) : escText(token.text); }

// Ids the page's own frame uses. A heading with the same words gets a number, so the skip link and the offer link keep their targets.
const RESERVED = ['main', 'offer'];

export function renderMarkdown(md, { img, reserved = RESERVED } = {}) {
  const used = new Map(reserved.map((id) => [id, 1]));
  const headings = [];
  const marked = new Marked({
    gfm: true,
    renderer: {
      html({ text }) { return esc(text); },
      text,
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
        if (PROOF_LINK.test(href)) throw proofLinkHere(href, 'a text of Markdown');
        const inner = this.parser.parseInline(tokens);
        if (!SAFE.test(href)) return inner;
        const t = title ? ` title="${esc(title)}"` : '';
        const ext = isExternal(href) && !/^(mailto|tel):/i.test(href) ? ' rel="noopener noreferrer" target="_blank"' : '';
        return `<a href="${esc(href)}"${t}${ext}>${inner}</a>`;
      },
      // A picture is a figure, and a figure cannot sit inside a paragraph: a browser closes the
      // paragraph before it and opens an empty one after it. So a paragraph that holds a picture
      // gives the figure a line of its own, and keeps its words in paragraphs around it.
      paragraph({ tokens }) {
        const inner = this.parser.parseInline(tokens);
        if (!inner.includes('<figure')) return `<p>${inner}</p>\n`;
        if (/<(a|em|strong|del|code)\b[^>]*>(?:(?!<\/\1>)[\s\S])*<figure/.test(inner)) return `<div class="figure-row">${inner}</div>\n`; // a linked or emphasised picture stays whole
        return `${inner.split(/(<figure\b[\s\S]*?<\/figure>)/).map((part) => (part.startsWith('<figure') ? part : part.trim() && `<p>${part.trim()}</p>`)).filter(Boolean).join('\n')}\n`;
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
  try {
    return { html: marked.parse(md || '').trim(), headings };
  } catch (e) {
    // The Markdown library adds "Please report this to ..." to any error raised while it works,
    // also to this build's own, such as a missing image. That would send a writer to the wrong place.
    if (typeof e?.message === 'string') e.message = e.message.replace(/\s*Please report this to https:\/\/github\.com\/markedjs\/marked\.?\s*$/, '');
    throw e;
  }
}

// One line of text: emphasis, code and links, never a list, a heading or a second paragraph.
// With `proofs`, a link that names a proof line is kept as <x-proof ref="p8">38%</x-proof>, for
// line() to read and take out; without, it stops the build.
let proofsHere = false;
const inlineOnly = new Marked({
  gfm: true,
  renderer: {
    html({ text }) { return esc(text); },
    text,
    image({ text }) { return esc(text); },
    br() { return ' '; },
    link({ href, tokens }) {
      if (PROOF_LINK.test(href)) {
        if (!proofsHere) throw proofLinkHere(href, 'this field');
        return `<x-proof ref="${esc(href.slice(6).trim())}">${this.parser.parseInline(tokens)}</x-proof>`;
      }
      const inner = this.parser.parseInline(tokens);
      if (!SAFE.test(href)) return inner;
      const ext = isExternal(href) && !/^(mailto|tel):/i.test(href) ? ' rel="noopener noreferrer" target="_blank"' : '';
      return `<a href="${esc(href)}"${ext}>${inner}</a>`;
    },
  },
});
export const inlineMarkdown = (md, { proofs = false } = {}) => {
  proofsHere = proofs;
  try { return inlineOnly.parseInline(String(md ?? '').replace(/\s*\n\s*/g, ' ').trim()); } catch (e) {
    if (typeof e?.message === 'string') e.message = e.message.replace(/\s*Please report this to https:\/\/github\.com\/markedjs\/marked\.?\s*$/, '');
    throw e;
  } finally { proofsHere = false; }
};
