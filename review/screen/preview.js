// Inside a drawing of one layout change, shown beside its line on the review screen, or opened
// on its own. It marks the part that changed and brings it into view (inside the drawing only:
// the screen around it stays where it is), says in one line what the page is when it is opened
// on its own, and keeps its links from leading anywhere: a drawing is to look at, not to use.
// It sends nothing, and reads nothing of the page but the part's name.
(() => {
  const root = document.documentElement;
  // The part to mark: the page's own, or, for the version as it is now, the one its address names.
  const asked = /(?:^#|&)focus=([^&]*)/.exec(location.hash);
  const focus = asked ? decodeURIComponent(asked[1]) : String(root.getAttribute('data-preview-focus') || '');
  const says = root.getAttribute('data-preview-says');
  const framed = window.parent !== window;
  // Its look comes from a file of the review's own: the page's policy allows no style written in it.
  const look = document.createElement('link');
  look.rel = 'stylesheet';
  look.href = '/_review/preview.css';
  document.head.append(look);
  const show = () => {
    if (says && !framed) {
      const note = document.createElement('p');
      note.className = 'review-preview-note';
      note.setAttribute('role', 'note');
      note.textContent = says;
      document.body.prepend(note);
    }
    // The part that changed (two, for two parts that swap places), the higher one first.
    const parts = focus.split(' ').filter(Boolean).map((name) => document.querySelector(`[data-section="${CSS.escape(name)}"]`)).filter(Boolean);
    if (!parts.length) return;
    for (const part of parts) part.setAttribute('data-preview-changed', '');
    // The first screen stands at the top already; any other part is brought up to it.
    if (parts[0].getAttribute('data-section') !== 'hero') window.scrollTo({ top: Math.max(0, parts[0].getBoundingClientRect().top + window.scrollY - 8), behavior: 'instant' });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
  // Nothing in a drawing leads anywhere or sends anything.
  document.addEventListener('click', (e) => { if (e.target.closest('a, button, summary, input, select, textarea, label')) e.preventDefault(); }, true);
  document.addEventListener('submit', (e) => e.preventDefault(), true);
})();
