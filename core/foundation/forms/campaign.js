// On a page with no form: keeps the campaign tags of the link a visitor came by, for the form they may send later.
(() => {
  try {
    const q = new URLSearchParams(location.search), found = {};
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) { const v = (q.get(k) || '').trim(); if (v) found[k] = v.slice(0, 100); }
    if (Object.keys(found).length && !sessionStorage.getItem('lead-campaign')) sessionStorage.setItem('lead-campaign', JSON.stringify(found));
  } catch { /* storage is off: the form's script looks in the tab's history */ }
})();
