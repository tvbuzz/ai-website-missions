// Words that only a program writes. When a template is handed something that
// is not text, what lands on the page is "[object Object]", "undefined",
// "null", "NaN", "Invalid Date" or a piece of a template itself ("${", "{{").
// A reader sees a broken page; a check that only counts tags sees nothing.
//
// The build looks for these in every page, feed and crawler file, and stops.
// The check looks again in a real browser, at what a visitor can read.
//
// An author may use such a word on purpose ("null and void"). So a word is a
// leak only where none of the texts the page was made from holds it: the
// site's brief and settings, the page's own content file, and the titles and
// descriptions of articles, which other pages quote. Case is ignored for that,
// since templates lower-case some of what they are given.

const WORD = /\[object [A-Za-z]+\]|\$\{|\{\{|(?<![\w-])(?:undefined|null|NaN|Invalid Date)(?![\w-])/g;
const kind = (found) => (found.startsWith('[object ') ? '[object ' : found);

// The program-words that the given texts themselves use, lower-cased.
export function saidIn(...texts) {
  const out = new Set();
  for (const t of texts) {
    if (!t) continue;
    for (const [w] of String(t).matchAll(new RegExp(WORD.source, 'gi'))) out.add(kind(w).toLowerCase());
  }
  return [...out].sort();
}

// The program-words in `text` that `said` does not account for, each once, with the words around it.
export function findLeaks(text, said = []) {
  const allowed = new Set(said);
  const seen = new Map();
  const s = String(text ?? '');
  for (const hit of s.matchAll(WORD)) {
    const w = hit[0];
    if (allowed.has(kind(w).toLowerCase()) || seen.has(w)) continue;
    const from = Math.max(0, hit.index - 30);
    seen.set(w, s.slice(from, hit.index + w.length + 30).replace(/\s+/g, ' ').trim());
  }
  return [...seen].map(([word, around]) => ({ word, around }));
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const unesc = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m, n) => ENT[n]);

// The strings of a parsed JSON value, without its names.
export function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

// Everything in a finished page that is words rather than markup: the text
// between tags, the values of attributes, and the strings of its JSON blocks.
export function pageWords(htmlText) {
  const parts = [];
  const rest = htmlText.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/g, (m, body) => {
    try { parts.push(...strings(JSON.parse(body))); } catch { parts.push(body); }
    return ' ';
  }).replace(/<style\b[\s\S]*?<\/style>/g, ' ');
  for (const tag of rest.match(/<[a-zA-Z][^>]*>/g) || []) for (const [, v] of tag.matchAll(/="([^"]*)"/g)) if (v) parts.push(unesc(v));
  parts.push(unesc(rest.replace(/<[^>]*>/g, ' ')));
  return parts.join('\n');
}

// Markdown that reached a reader as typed: "**bold**", "__bold__" or "[words](address)" in a
// field that takes plain text. Looked for outside code, where such marks are shown on purpose.
const MARKS = /\*\*[^\s*][^*\n]*\*\*|(?<![\w/])__[^\s_][^_\n]*__(?!\w)|\[[^\]\n]{1,200}\]\((?:https?:\/\/|\/|#|mailto:)[^)\s]*\)/;
export const markdownLeft = (text) => MARKS.exec(String(text ?? ''))?.[0] ?? null;
export const proseOf = (htmlText) => unesc(htmlText.replace(/<(script|style|pre|code)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
