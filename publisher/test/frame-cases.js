// Pages that hold a page of their own in a frame, and what Chromium 158 builds
// from each. Read by draft-frames.test.js here, which holds the check to the
// answer each case names, and by test/framed-pages.test.js at the top of the
// repository, which opens each case in the installed Chromium and holds the
// browser to the column "builds". Every name and text here is made up.
//
// [what, body, content type, the check's answer, builds]
//   the check's answer  "strip": the reading finds the strip. "why": it names
//                       a reason it cannot vouch for the file. "none": it
//                       finds nothing and has nothing to say.
//   builds              whether Chromium 158 builds an element with
//                       data-draft in any frame of the page. A "why" with
//                       false is a refusal on the careful side.

const STRIP = '<aside data-draft>Draft</aside>';
const PERCENT = encodeURIComponent(STRIP);
const BASE64 = Buffer.from(STRIP).toString('base64');
const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="99" height="99"><div xmlns="http://www.w3.org/1999/xhtml" data-draft="1">Draft</div></foreignObject></svg>';
const XHTML = '<html xmlns="http://www.w3.org/1999/xhtml"><body><div data-draft="1">Draft</div></body></html>';
const RUN = "javascript:'<aside data-draft>Draft</aside>'";
const HTML = 'text/html';
const SVG = 'image/svg+xml';
const inDrawing = (inner, prefix = '') => `<svg xmlns="http://www.w3.org/2000/svg"${prefix}><foreignObject width="99" height="99">${inner}</foreignObject></svg>`;
const XNS = 'xmlns="http://www.w3.org/1999/xhtml"';

export const FRAME_CASES = [
  // Written into the frame.
  ['srcdoc, escaped', '<iframe srcdoc="&lt;aside data-draft&gt;Draft&lt;/aside&gt;"></iframe>', HTML, 'why', true],
  ['srcdoc, written as it stands in single quotes', `<iframe srcdoc='${STRIP}'></iframe>`, HTML, 'why', true],
  ['srcdoc beside a web address, which it wins over', '<iframe src="https://example.invalid/" srcdoc="&lt;aside data-draft&gt;Draft"></iframe>', HTML, 'why', true],
  ['srcdoc inside srcdoc', "<iframe srcdoc=\"&lt;iframe srcdoc='&amp;lt;aside data-draft&amp;gt;Draft'&gt;&lt;/iframe&gt;\"></iframe>", HTML, 'why', true],
  ['srcdoc in an <svg> of a page', '<svg><foreignObject width=99 height=99><iframe srcdoc="&lt;aside data-draft&gt;Draft"></iframe></foreignObject></svg>', HTML, 'why', true],
  ['srcdoc in capitals', '<IFRAME SRCDOC="&lt;aside data-draft&gt;Draft"></IFRAME>', HTML, 'why', true],
  ['srcdoc on an element that is no frame', '<div srcdoc="&lt;aside data-draft&gt;Draft"></div>', HTML, 'why', false],
  // Built from the frame's address.
  ['a data: address, percent-encoded', `<iframe src="data:text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address in base64', `<iframe src="data:text/html;base64,${BASE64}"></iframe>`, HTML, 'why', true],
  ['a data: address as it stands', `<iframe src='data:text/html,${STRIP}'></iframe>`, HTML, 'why', true],
  ['a data: address in capitals', `<iframe src="DATA:text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address after blanks', `<iframe src="  data:text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address with a tab inside its scheme', `<iframe src="da\tta:text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address spelled with a number reference', `<iframe src="&#100;ata:text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address spelled with &colon;', `<iframe src="data&colon;text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address with &Tab; inside its scheme', `<iframe src="da&Tab;ta:text/html,${PERCENT}"></iframe>`, HTML, 'why', true],
  ['a data: address of a drawing', `<iframe src="data:image/svg+xml,${encodeURIComponent(DRAWING)}"></iframe>`, HTML, 'why', true],
  ['a data: address of XHTML', `<iframe src="data:application/xhtml+xml,${encodeURIComponent(XHTML)}"></iframe>`, HTML, 'why', true],
  ['a data: address of plain text', `<iframe src="data:text/plain,${PERCENT}"></iframe>`, HTML, 'why', false],
  ['a javascript: address', `<iframe src="${RUN}"></iframe>`, HTML, 'why', true],
  ['a javascript: address, percent-encoded', `<iframe src="javascript:%27${PERCENT}%27"></iframe>`, HTML, 'why', true],
  ['an <object> with a data: address', `<object data="data:text/html,${PERCENT}"></object>`, HTML, 'why', true],
  ['an <object> with a data: address of a drawing', `<object data="data:image/svg+xml,${encodeURIComponent(DRAWING)}"></object>`, HTML, 'why', true],
  ['an <object> with a javascript: address', `<object data="${RUN}"></object>`, HTML, 'why', false],
  ['an <object> with a data: address in a <param>', `<object type="text/html"><param name="src" value="data:text/html,${PERCENT}"></object>`, HTML, 'why', false],
  ['an <embed> with a data: address', `<embed src="data:text/html,${PERCENT}">`, HTML, 'why', true],
  ['an <embed> with a data: address of a drawing', `<embed src="data:image/svg+xml,${encodeURIComponent(DRAWING)}">`, HTML, 'why', true],
  ['a <frame> with a data: address', `<frameset><frame src="data:text/html,${PERCENT}"></frameset>`, HTML, 'why', true],
  ['a <frame> with a javascript: address', `<frameset><frame src="${RUN}"></frameset>`, HTML, 'why', true],
  ['an about: address', '<iframe src="about:blank"></iframe>', HTML, 'why', false],
  // Inside a drawing, read as XML.
  ['a drawing: srcdoc with a reference for "<"', inDrawing(`<iframe ${XNS} srcdoc="&#60;aside data-draft>Draft"/>`), SVG, 'why', true],
  ['a drawing: a data: address', inDrawing(`<iframe ${XNS} src="data:text/html,${PERCENT}"/>`), SVG, 'why', true],
  ['a drawing: a frame with a namespace prefix', inDrawing('<h:iframe srcdoc="&lt;aside data-draft>Draft"/>', ' xmlns:h="http://www.w3.org/1999/xhtml"'), SVG, 'why', true],
  ['a drawing: a data: address spelled with an entity', `<!DOCTYPE svg [<!ENTITY d "data">]>${inDrawing(`<iframe ${XNS} src="&d;:text/html,${PERCENT}"/>`)}`, SVG, 'why', true],
  ['a drawing: an <object> with a data: address', inDrawing(`<object ${XNS} data="data:text/html,${PERCENT}"/>`), SVG, 'why', true],
  ['a drawing: an <embed> with a data: address', inDrawing(`<embed ${XNS} src="data:text/html,${PERCENT}"/>`), SVG, 'why', true],
  ['a drawing: a frame named in capitals, which XML takes for another element', inDrawing(`<IFRAME ${XNS} srcdoc="&lt;aside data-draft>Draft"/>`), SVG, 'why', false],
  ['an XHTML page with srcdoc', `<html ${XNS}><body><iframe srcdoc="&lt;aside data-draft>Draft"/></body></html>`, 'application/xhtml+xml', 'why', true],
  // Let through: no page that the check does not read.
  ['a frame of a web address', '<iframe src="https://example.invalid/"></iframe>', HTML, 'none', false],
  ['a frame of a page of the site', '<iframe src="/inner/"></iframe>', HTML, 'none', false],
  ['a frame of a page of the site, by a relative address with a query', '<iframe src="inner/?a=1&amp;b=2"></iframe>', HTML, 'none', false],
  ['a frame with no address', '<iframe title="Empty"></iframe>', HTML, 'none', false],
  ['a picture with a data: address of a drawing', `<img alt="" src="data:image/svg+xml,${encodeURIComponent(DRAWING)}">`, HTML, 'none', false],
  ['a link to a data: address', `<a href="data:text/html,${PERCENT}">x</a>`, HTML, 'none', false],
  ['a frame written in text', '<p>&lt;iframe srcdoc="&lt;aside data-draft&gt;"&gt;</p>', HTML, 'none', false],
  ['a frame in a comment', `<!-- <iframe src="data:text/html,${PERCENT}"></iframe> -->`, HTML, 'none', false],
  ['a drawing: a frame of a web address', inDrawing(`<iframe ${XNS} src="https://example.invalid/"/>`), SVG, 'none', false],
  // The strip itself still counts first.
  ['the strip, and a frame after it', `${STRIP}<iframe srcdoc="x"></iframe>`, HTML, 'strip', true],
];

// The page of the site that the frames of "/inner/" show: one with no strip.
export const INNER_PAGE = '<!doctype html><p>A page of the site.</p>';
