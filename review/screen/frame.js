// Inside one page of a version, shown in a frame of the review screen. It lets a person point
// at a part of the page (a section, the header, the footer) and tells the screen which one.
// It sends nothing anywhere else, reads nothing of the page's words but the part's own name,
// and does nothing in a page that is not inside the review screen.
(() => {
  if (window.parent === window) return;
  const origin = location.origin;
  // The parts a person can mark: the header, each section, an article's own text, the footer.
  const parts = () => [...document.querySelectorAll('header.site-header, [data-section], main > article:first-child, footer.site-footer')];
  const nameOf = (el) => (el.matches('header.site-header') ? 'header' : el.matches('footer.site-footer') ? 'footer' : el.matches('main > article:first-child') ? 'body' : el.getAttribute('data-section'));
  // The page's path within its version: /v/<version>/about/index.html -> /about/
  const page = () => {
    const m = /^\/v\/[^/]+(\/.*)$/.exec(decodeURI(location.pathname));
    return (m ? m[1] : '/').replace(/index\.html$/, '');
  };
  const send = (message) => window.parent.postMessage({ source: 'review-frame', ...message }, origin);

  // Its look comes from a file of the review's own: the page's policy allows no style written in it.
  const look = document.createElement('link');
  look.rel = 'stylesheet';
  look.href = '/_review/frame.css';
  document.head.append(look);

  for (const el of parts()) {
    el.setAttribute('data-review-part', nameOf(el));
    el.setAttribute('tabindex', '-1');
  }
  // A click on a part picks it. A link inside it still goes where it goes, unless the screen
  // asked for picking only.
  let picking = true;
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-review-part]');
    if (!el || !picking) return;
    if (e.target.closest('a, button, input, select, textarea, summary') && !e.altKey) {
      // A link opens its page inside the frame; the screen follows.
      return;
    }
    e.preventDefault();
    send({ type: 'part', page: page(), part: el.getAttribute('data-review-part') });
  }, true);

  window.addEventListener('message', (e) => {
    if (e.origin !== origin || e.source !== window.parent || !e.data || e.data.source !== 'review-screen') return;
    if (e.data.type === 'marks') {
      for (const el of document.querySelectorAll('[data-review-part]')) {
        const mark = e.data.marks?.[el.getAttribute('data-review-part')];
        const others = e.data.others?.[el.getAttribute('data-review-part')];
        if (mark) el.setAttribute('data-review-mark', mark); else el.removeAttribute('data-review-mark');
        const badge = [mark, others].filter((x) => typeof x === 'string' && x).join(' · ');
        if (badge) el.setAttribute('data-review-badge', badge); else el.removeAttribute('data-review-badge');
        if (e.data.picked === el.getAttribute('data-review-part')) el.setAttribute('data-review-picked', ''); else el.removeAttribute('data-review-picked');
      }
    }
    if (e.data.type === 'show') {
      const el = document.querySelector(`[data-review-part="${CSS.escape(String(e.data.part))}"]`);
      if (el) el.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    if (e.data.type === 'picking') picking = Boolean(e.data.on);
  });
  send({ type: 'ready', page: page(), parts: parts().map(nameOf) });
})();
