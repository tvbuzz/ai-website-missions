// Runs in the visitor's browser, only on pages that have a lead form. Without
// it the form still posts and the visitor lands on the thank-you page.
(() => {
  const KEY = 'lead-campaign';
  let campaign = {};
  try {
    const kept = sessionStorage.getItem(KEY);
    if (kept) campaign = JSON.parse(kept);
    else {
      const q = new URLSearchParams(location.search);
      for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
        if (q.get(k)) campaign[k] = q.get(k).slice(0, 100);
      }
      sessionStorage.setItem(KEY, JSON.stringify(campaign));
    }
  } catch { /* storage is off: send without campaign tags */ }

  for (const form of document.querySelectorAll('form[data-lead-form]')) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const status = form.querySelector('[data-form-status]');
      const button = form.querySelector('button[type="submit"]');
      const data = Object.fromEntries(new FormData(form));
      data.offers = data.offers ? data.offers.split(',') : [];
      data.campaign = campaign;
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
