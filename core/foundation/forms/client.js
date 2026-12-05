// Runs in the visitor's browser, only on pages that have a lead form. Without
// it the form still posts and the visitor lands on the thank-you page.
(() => {
  // The campaign tags of the first address of this visit that carried any. A page with no form
  // keeps them with campaign.js (same key, same names). Where nothing was kept, they are looked
  // for in the tab's list of this site's addresses, in the page that led here, and in this page.
  const KEY = 'lead-campaign';
  const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  const pick = (get) => {
    const found = {};
    for (const k of TAGS) { const v = get(k); if (typeof v === 'string' && v.trim()) found[k] = v.trim().slice(0, 100); }
    return found;
  };
  const tagsOf = (address) => { try { const q = new URL(address).searchParams; return pick((k) => q.get(k)); } catch { return {}; } };
  const any = (tags) => Object.keys(tags).length > 0;
  const campaign = () => {
    let tags = {};
    try {
      const kept = JSON.parse(sessionStorage.getItem(KEY)) || {};
      tags = pick((k) => kept[k]);
    } catch { /* storage is off, or holds something that is not ours */ }
    if (any(tags)) return tags;
    const seen = [];
    try { for (const entry of navigation.entries()) seen.push(entry.url); } catch { /* a browser with no such list: an older Safari or Firefox */ }
    try { if (new URL(document.referrer).origin === location.origin) seen.push(document.referrer); } catch { /* no page led here */ }
    seen.push(location.href);
    for (const address of seen) { tags = tagsOf(address); if (any(tags)) break; }
    try { if (any(tags)) sessionStorage.setItem(KEY, JSON.stringify(tags)); } catch { /* storage is off: the next page with a form looks again */ }
    return tags;
  };
  // Read now, while this page's address may carry them, and again when a form is sent: a page
  // that the Back button brings back as it was does not run this script a second time.
  campaign();

  for (const form of document.querySelectorAll('form[data-lead-form]')) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const status = form.querySelector('[data-form-status]');
      const button = form.querySelector('button[type="submit"]');
      const data = Object.fromEntries(new FormData(form));
      data.offers = data.offers ? data.offers.split(',') : [];
      data.campaign = campaign();
      data.elapsed_ms = Math.round(performance.now());
      button.disabled = true;
      let response;
      try {
        response = await fetch(form.action, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(data),
        });
      } catch {
        form.submit(); // the address would not take a script's request: post the plain form
        return;
      }
      const result = await response.json().catch(() => ({}));
      status.hidden = false;
      if (response.ok && result.ok) {
        form.querySelector('[data-form-fields]').hidden = true;
        status.textContent = form.dataset.success;
        status.focus();
        (window.dataLayer = window.dataLayer || []).push({ event: 'lead_submitted', offers: data.offers });
        form.dispatchEvent(new CustomEvent('lead:submitted', { bubbles: true, detail: { offers: data.offers } }));
      } else {
        status.textContent = result.message || form.dataset.error;
        button.disabled = false;
      }
    });
  }
})();
