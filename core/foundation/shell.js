// The page shell. Whatever a theme or a block does, every page has a language,
// a skip link, one main landmark, and its header and footer in the same places.
import { html } from './util.js';

// A draft says so twice: in a strip at the top of the page, in the site's own words, and in
// one line that stays at the lower edge of the window however far the page is scrolled.
export function shell({ lang, head, header, main, footer, bodyClass, after = '', draft = '', draftMark = '' }) {
  return `<!doctype html>\n${html`<html lang="${lang}">
<head>
${head}
</head>
<body class="${bodyClass}">
<a class="skip" href="#main">Skip to content</a>
${draft ? html`<aside class="draft-strip" data-draft aria-label="Draft"><p>${draft}</p>${draftMark ? html`<p class="draft-strip__mark">${draftMark}</p>` : ''}</aside>` : ''}
${header}
<main id="main" tabindex="-1">
${main}
</main>
${footer}
${after}
</body>
</html>`}\n`.split(/(<pre[\s\S]*?<\/pre>)/).map((part, i) => (i % 2 ? part : part.replace(/\n{2,}/g, '\n'))).join('');
}
