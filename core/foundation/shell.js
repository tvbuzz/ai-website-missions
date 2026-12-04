// The page shell. Whatever a theme or a block does, every page has a language,
// a skip link, one main landmark, and its header and footer in the same places.
import { html } from './util.js';

export function shell({ lang, head, header, main, footer, bodyClass, after = '' }) {
  return `<!doctype html>\n${html`<html lang="${lang}">
<head>
${head}
</head>
<body class="${bodyClass}">
<a class="skip" href="#main">Skip to content</a>
${header}
<main id="main" tabindex="-1">
${main}
</main>
${footer}
${after}
</body>
</html>`}\n`.split(/(<pre[\s\S]*?<\/pre>)/).map((part, i) => (i % 2 ? part : part.replace(/\n{2,}/g, '\n'))).join('');
}
