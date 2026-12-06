// The screen of a round of sample first screens: each of a client's people marks every sample
// liked or disliked, with a reason if they have one, and hands in. Then they see what everyone
// else who has handed in thought, and where people disagree.
//
// Everything it shows comes from the sample store, through the person's own link; it sends what
// they mark back there. Words a person typed are only ever set as text. A sample is shown in a
// frame that runs nothing and cannot be clicked into. It loads nothing from any other host.
(() => {
  'use strict';
  const app = document.getElementById('app');
  const live = document.getElementById('live');

  // --- the link ---------------------------------------------------------------------------
  // The token comes in the address's fragment, which a browser never sends to a server, and is
  // kept for this tab only. The address bar is cleared of it at once.
  const KEY = 'samples-link';
  const fromHash = /(?:^#|&)t=(fs_p_[A-Za-z0-9_-]{40,60})(?:&|$)/.exec(location.hash);
  if (fromHash) { try { sessionStorage.setItem(KEY, fromHash[1]); } catch { /* storage refused: kept in memory */ } history.replaceState(null, '', location.pathname); }
  let token = fromHash?.[1];
  try { token ??= sessionStorage.getItem(KEY); } catch { /* none */ }

  // --- a small element builder: text is always text ------------------------------------------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      // Through the style object: the screen's policy allows no style attribute written as text.
      else if (k === 'style') el.style.cssText = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const say = (text) => { live.textContent = ''; setTimeout(() => { live.textContent = text; }, 30); };

  // --- talking to the store -----------------------------------------------------------------
  let state = null;
  async function call(method, path, body) {
    const res = await fetch(`/api/samples/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({ ok: false, message: 'The store gave no answer that could be read.' }));
    if (!res.ok || data.ok === false) { say(data.message || 'That did not go through.'); showError(data.message); throw Object.assign(new Error(data.message || 'refused'), { data }); }
    state = data;
    render();
    return data;
  }
  let error = '';
  const showError = (message) => { error = message || 'That did not go through.'; render(); };

  // --- what is on screen --------------------------------------------------------------------
  const mine = (sample) => state.mine.find((r) => r.sample === sample);
  const roleOf = (id) => state.people.find((p) => p.id === id)?.role ?? id;
  const frozen = () => state.me.handed_in || state.round.state !== 'open';
  const STATE = { working: 'still looking', handed_in: 'handed in', handed_in_late: 'handed in late', passed_over: 'passed over' };
  const VERDICT = { like: 'likes it', dislike: 'does not like it' };

  function bar() {
    const marked = state.samples.length - state.me.to_mark.length;
    const all = state.samples.length;
    return h('header', { class: 'bar' },
      h('div', { class: 'bar__title' }, h('strong', {}, state.round.company), h('span', { class: 'bar__round' }, ' · First screens')),
      h('div', { class: 'bar__me' }, state.me.role),
      h('div', { class: 'bar__progress', 'aria-label': 'Your progress' }, `${marked} of ${all} marked`),
      state.round.state !== 'open' ? h('span', { class: 'pill pill--done' }, 'Closed')
        : state.me.handed_in ? h('span', { class: 'pill pill--done' }, 'Handed in')
          : h('button', { class: 'btn btn--primary', type: 'button', 'data-key': 'hand-in', disabled: marked < all, title: marked < all ? 'Mark every sample first' : 'Your reactions are then kept as you gave them, and you see everyone else\'s', onclick: () => call('POST', 'hand-in', {}).then(() => say('Handed in. Your reactions are kept as you gave them; below each sample you now see what the others who have handed in thought.')).catch(() => {}) }, 'Hand in my reactions'));
  }

  function intro() {
    const until = state.round.passed_over_at.slice(0, 10);
    const others = state.people.filter((p) => p.id !== state.me.id);
    return h('section', { class: 'intro', 'aria-label': 'What this is' },
      h('h1', {}, `Sample first screens for ${state.round.company}`),
      h('p', {}, 'Each sample is the top of a home page, drawn as a draft from what your team told us; words marked "to confirm" still wait on your team. Which could be yours? Mark each one "Like" or "Not for us", and say why in a few words if you can: the why helps most.'),
      h('p', { class: 'hint' }, state.me.handed_in
        ? 'You have handed in. Below each sample you see what everyone else who has handed in thought.'
        : `Nobody sees your reactions until you hand them in, and you see nobody else's until then. ${others.length ? `${others.length === 1 ? 'One other person reacts' : `${others.length} other people react`} too. ` : ''}Anyone who has not handed in by ${until} is passed over, and the team goes on without them.`),
      others.length ? h('ul', { class: 'people', 'aria-label': 'Who reacts' }, state.people.map((p) => h('li', {}, `${p.id === state.me.id ? 'You' : p.role}: ${STATE[p.state]}`))) : null,
      error ? h('p', { class: 'error', role: 'alert' }, error) : null);
  }

  // A sample, drawn at a desktop's width and scaled to the room it is given. It runs no script,
  // and a person cannot click into it: they react to how it looks.
  const WIDTH = 1280, HEIGHT = 860;
  function frame(s, room) {
    const scale = Math.min(1, room / WIDTH);
    const holder = h('div', { class: 'frame', style: `width:${Math.round(WIDTH * scale)}px;height:${Math.round(HEIGHT * scale)}px` });
    const f = h('iframe', { src: s.path, title: `${s.label}${s.describe ? `: ${s.describe}` : ''}`, loading: 'lazy', sandbox: '', tabindex: '-1', scrolling: 'no',
      style: `width:${WIDTH}px;height:${HEIGHT}px;transform:scale(${scale});transform-origin:0 0` });
    holder.append(f);
    return holder;
  }

  function card(s, room) {
    const r = mine(s.id);
    const set = (verdict, reason) => call('PUT', 'reaction', { sample: s.id, verdict, reason: reason ?? r?.reason ?? '' }).catch(() => {});
    const theirs = state.others?.filter((o) => o.sample === s.id) ?? [];
    const split = state.disagreements?.find((d) => d.sample === s.id);
    return h('article', { class: `card${r ? ` card--${r.verdict}` : ''}`, 'aria-labelledby': `t-${s.id}`, 'data-sample': s.id },
      h('h2', { id: `t-${s.id}` }, s.label, split ? h('span', { class: 'pill pill--split' }, 'People disagree') : null),
      h('div', { 'data-slot': `frame:${s.id}` }),
      h('div', { class: 'react', 'data-slot': `react:${s.id}` },
        h('div', { class: 'choices', role: 'group', 'aria-label': `Your reaction to ${s.label}` },
          h('button', { type: 'button', class: 'choice choice--like', 'aria-pressed': r?.verdict === 'like' ? 'true' : 'false', 'data-key': `like:${s.id}`, disabled: frozen(), onclick: () => set('like') }, 'Like'),
          h('button', { type: 'button', class: 'choice choice--dislike', 'aria-pressed': r?.verdict === 'dislike' ? 'true' : 'false', 'data-key': `dislike:${s.id}`, disabled: frozen(), onclick: () => set('dislike') }, 'Not for us')),
        h('label', { class: 'line' }, h('span', {}, 'Why? (optional)'),
          h('input', { type: 'text', maxlength: 200, value: r?.reason ?? '', disabled: !r || frozen(), 'data-key': `why:${s.id}`, placeholder: r ? 'A few words' : 'Like it or not first', onchange: (e) => set(r.verdict, e.target.value) })),
        h('a', { class: 'open', href: s.path, target: '_blank', rel: 'noopener noreferrer' }, `Open ${s.label} full size`, h('span', { class: 'sr' }, ' (in a new tab)')),
        theirs.length ? h('ul', { class: 'theirs', 'aria-label': `What the others thought of ${s.label}` }, theirs.map((o) => h('li', { class: `theirs--${o.verdict}` }, `${roleOf(o.by)} ${VERDICT[o.verdict]}`, o.reason ? `: "${o.reason}"` : ''))) : null));
  }

  // Frames are drawn once and kept while the layout holds: drawing them again would load each
  // sample again on every press.
  let drawn = '';
  function render() {
    if (!state) return;
    const focusKey = document.activeElement?.getAttribute?.('data-key');
    const cols = window.innerWidth >= 1500 ? 3 : window.innerWidth >= 900 ? 2 : 1;
    const room = Math.floor((Math.min(window.innerWidth, 1800) - 40 - (cols - 1) * 24) / cols) - 34;
    const layout = JSON.stringify([cols, room, state.samples.map((s) => s.id)]);
    const view = h('main', { class: 'round', 'data-view': 'round' }, intro(), h('div', { class: 'cards', style: `grid-template-columns:repeat(${cols}, minmax(0, 1fr))` }, state.samples.map((s) => card(s, room))));
    const current = app.querySelector('[data-view="round"]');
    if (layout === drawn && current) {
      // Only what is around the frames is drawn again: moving a frame would load its sample again.
      app.querySelector('.bar')?.replaceWith(bar());
      current.querySelector('.intro')?.replaceWith(view.querySelector('.intro'));
      for (const s of state.samples) {
        const sel = `[data-sample="${CSS.escape(s.id)}"]`;
        const was = current.querySelector(sel), now = view.querySelector(sel);
        was.className = now.className;
        was.querySelector('h2').replaceWith(now.querySelector('h2'));
        was.querySelector('[data-slot^="react:"]').replaceWith(now.querySelector('[data-slot^="react:"]'));
      }
    } else {
      for (const s of state.samples) view.querySelector(`[data-slot="frame:${CSS.escape(s.id)}"]`).append(frame(s, room));
      app.replaceChildren(bar(), view);
    }
    drawn = layout;
    if (focusKey) app.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }
  let resizing;
  window.addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(() => { drawn = ''; render(); }, 200); });

  if (!token) {
    app.replaceChildren(h('main', { class: 'empty' }, h('h1', {}, 'Open the samples from your own link'), h('p', {}, 'Each person has a link of their own. Ask the person who sent it to you for yours.')));
    return;
  }
  call('GET', 'state').then(() => { error = ''; }).catch((e) => {
    app.replaceChildren(h('main', { class: 'empty' }, h('h1', {}, 'This link does not open the samples'), h('p', {}, e.data?.message || 'Ask the person who sent it to you.')));
  });
})();
