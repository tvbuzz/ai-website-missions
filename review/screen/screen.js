// The review screen: a client's people compare the versions of their site, mark what to keep,
// change or drop, score each, and the one person named to decide chooses and approves.
//
// Everything it shows comes from the review store, through the person's own link; it sends
// what they mark back there. Words a person typed are only ever set as text. It loads nothing
// from any other host.
(() => {
  'use strict';
  const app = document.getElementById('app');
  const live = document.getElementById('live');

  // --- the link ---------------------------------------------------------------------------
  // The token comes in the address's fragment, which a browser never sends to a server, and is
  // kept for this tab only. The address bar is cleared of it at once.
  const KEY = 'review-link';
  const fromHash = /(?:^#|&)t=(rv_p_[A-Za-z0-9_-]{40,60})(?:&|$)/.exec(location.hash);
  if (fromHash) { try { sessionStorage.setItem(KEY, fromHash[1]); } catch { /* storage refused: kept in memory */ } history.replaceState(null, '', location.pathname); }
  let token = fromHash?.[1];
  try { token ??= sessionStorage.getItem(KEY); } catch { /* none */ }

  // --- labels -----------------------------------------------------------------------------
  const ASPECTS = {
    words: ['Words', { shorter: 'Shorter', plainer: 'Plainer', other: 'Another way' }],
    layout: ['Layout', { move_up: 'Higher on the page', move_down: 'Lower on the page', words_left: 'Words set to the left', words_centred: 'Words centred', other: 'Another way' }],
    first_screen: ['First screen', { statement: 'One strong sentence', picture: 'A picture beside the words', figures: 'Led by figures', articles: 'Led by articles, like a journal', proof: "Led by a client's result", other: 'Another way' }],
    lists: ['Lists', { cards: 'As cards', ruled: 'In ruled columns', rows: 'One under another', feature: 'The first one large', other: 'Another way' }],
    pictures: ['Pictures', { fewer: 'Fewer pictures', more: 'More pictures', other: 'Another way' }],
    colour: ['Colour', { calmer: 'Calmer colours', stronger: 'Stronger colours', lighter: 'A lighter page', darker: 'A darker page', other: 'Another way' }],
    type: ['Type', { quieter: 'Quieter headings', bolder: 'Bolder headings', larger: 'Larger text', smaller: 'Smaller text', sentence_case: 'Capitals as in a sentence', title_case: 'A capital for each word', capitals: 'All in capitals', other: 'Another way' }],
    typeface: ['Heading typeface', { serif_classic: 'A classic serif', serif_modern: 'A modern serif', slab: 'A slab serif', sans_humanist: 'A warm sans-serif', sans_grotesque: 'A plain sans-serif', sans_geometric: 'A geometric sans-serif', mono: 'A typewriter face', other: 'Another way' }],
    space: ['Space', { more_room: 'More room', tighter: 'Tighter', other: 'Another way' }],
    shape: ['Shape', { rounder: 'Rounder corners', squarer: 'Squarer corners', other: 'Another way' }],
    other: ['Something else', { other: 'Say what, below' }],
  };
  const SETS = { colour: 'Colours', type: 'Type', shape: 'Shapes', voice: 'Voice' };
  const PARTS = {
    header: 'Header and menu', footer: 'Footer', hero: 'First screen', proof_bar: 'Proof bar', problem: 'The problem', offers: 'What we offer',
    method: 'How it works', results: 'Results', case_studies: 'Case studies', insights: 'Articles', about: 'About us', team: 'The team',
    faq: 'Questions', pricing: 'Prices', lead_magnet: 'Free download', cta_band: 'Closing call', contact_form: 'Contact form',
    newsletter: 'Newsletter', body: 'Main text', posts: 'List of articles', figures: 'Figures', cases: 'Case studies', more: 'More to read',
  };
  const KINDS = { home: 'Home page', service: 'A service page', about: 'About us', case_study: 'A case study', case_studies: 'All case studies', article: 'An article', listing: 'All articles', contact: 'Contact', landing: 'A download page', page: 'A plain page' };
  const partLabel = (p) => PARTS[p] || String(p).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const VERDICT = { keep: 'Keep', change: 'Change', drop: 'Drop' };
  // Parts added to the home page are marked from their own box (they are not on the page yet).
  const ADD = { add_high: 'Add under the first screen', add_low: 'Add lower down' };
  const markSays = (m) => (ADD[m.way] ? ADD[m.way] : m.verdict === 'change' ? `Change · ${ASPECTS[m.aspect]?.[0] ?? ''}${m.way && m.way !== 'other' ? `: ${ASPECTS[m.aspect]?.[1][m.way]}` : ''}` : VERDICT[m.verdict]);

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
    const res = await fetch(`/api/review/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({ ok: false, message: 'The store gave no answer that could be read.' }));
    if (!res.ok || data.ok === false) { say(data.message || 'That did not go through.'); throw Object.assign(new Error(data.message || 'refused'), { data }); }
    state = data;
    render();
    return data;
  }

  // --- what is on screen --------------------------------------------------------------------
  const ui = { mode: null, version: null, page: '/', width: 'desktop', picked: null, editing: null, compareWidth: 1280 };
  const phoneScreen = () => window.matchMedia('(max-width: 760px)').matches;
  const v = (id) => state.versions.find((x) => x.id === id);
  const myMark = (version, page, part) => state.mine.marks.find((m) => m.version === version && m.page === page && m.part === part);
  const myScore = (version) => state.mine.scores.find((s) => s.version === version);
  const roleOf = (id) => state.people.find((p) => p.id === id)?.role ?? id;
  // Once handed in, a person's scores, marks and sets taken are kept as they gave them.
  const frozen = () => state.me.handed_in || state.round.state !== 'open';
  const pageOf = (version, path) => v(version)?.pages.find((p) => p.path === path) ?? v(version)?.pages[0];
  const fileOf = (version, path) => `/v/${encodeURIComponent(version)}${path}index.html`;
  // The pages to choose from: those of the first version, by their kind.
  const pagesOf = (version) => v(version).pages;

  function bar() {
    const me = state.me;
    const choosable = state.versions.filter((x) => x.choosable);
    const scored = choosable.filter((x) => myScore(x.id)).length;
    return h('header', { class: 'bar' },
      h('div', { class: 'bar__title' },
        h('strong', {}, state.round.company),
        h('span', { class: 'bar__round' }, ` · Round ${state.round.n} · ${state.versions.length} version${state.versions.length > 1 ? 's' : ''}`)),
      h('div', { class: 'bar__me' }, me.role, me.decider ? h('span', { class: 'pill pill--decide' }, 'You decide') : null),
      h('div', { class: 'bar__progress', 'aria-label': 'Your progress' },
        h('span', {}, `${scored} of ${choosable.length} scored`), ' · ',
        h('span', {}, `${state.mine.marks.length} mark${state.mine.marks.length === 1 ? '' : 's'}`)),
      state.round.state !== 'open' ? h('span', { class: 'pill pill--done' }, state.round.state === 'approved' ? 'Approved' : 'Decided')
        : me.handed_in ? h('span', { class: 'pill pill--done' }, 'Handed in')
          : h('button', { class: 'btn btn--primary', type: 'button', disabled: scored < choosable.length, title: scored < choosable.length ? 'Score every version first' : 'Your scores and marks are then kept as you gave them, and you see everyone else\'s', onclick: () => call('POST', 'hand-in', {}).then(() => say('Handed in. Your scores and marks are kept as you gave them; now you can see everyone else\'s.')).catch(() => {}) }, 'Hand in my marks'));
  }

  function tabs() {
    const modes = [['compare', 'Side by side'], ['one', 'One at a time']];
    if (state.me.decider) modes.push(['decide', 'Decide']);
    return h('nav', { class: 'modes', 'aria-label': 'Views' },
      modes.filter(([m]) => !(m === 'compare' && phoneScreen())).map(([m, label]) => h('button', { type: 'button', class: 'tab', 'aria-pressed': ui.mode === m ? 'true' : 'false', onclick: () => { ui.mode = m; ui.editing = null; render(); } }, label)));
  }

  // A frame that shows a page at `width` CSS pixels, scaled to fit the room it is given.
  function frame(version, path, width, room, label) {
    const scale = Math.min(1, room / width);
    const holder = h('div', { class: 'frame', style: `width:${Math.round(width * scale)}px;height:${Math.round((width >= 1000 ? 820 : 760) * Math.max(scale, 0.42))}px` });
    const f = h('iframe', { src: fileOf(version, path), title: `${v(version).name}: ${pageOf(version, path)?.title ?? path}${label ? ` (${label})` : ''}`, loading: 'lazy',
      style: `width:${width}px;height:${Math.round(parseInt(holder.style.height, 10) / scale)}px;transform:scale(${scale});transform-origin:0 0` });
    f.dataset.version = version;
    holder.append(f);
    return holder;
  }

  function scoreRow(version) {
    const s = myScore(version);
    const set = (patch) => call('PUT', 'score', { version, score: patch.score ?? s?.score, works: patch.works ?? s?.works ?? '', turn_down: patch.turn_down ?? s?.turn_down ?? '' }).catch(() => {});
    const group = h('div', { class: 'score', role: 'radiogroup', 'aria-label': `If ${v(version).name} were our site: a score from 1 to 5` },
      h('span', { class: 'score__label' }, 'If this were our site'),
      [1, 2, 3, 4, 5].map((n) => h('button', { type: 'button', role: 'radio', 'aria-checked': s?.score === n ? 'true' : 'false', class: 'score__n', 'data-key': `score:${version}:${n}`, disabled: frozen(), onclick: () => set({ score: n }) }, String(n))));
    const line = (key, label) => h('label', { class: 'line' }, h('span', {}, label),
      h('input', { type: 'text', maxlength: 200, value: s?.[key] ?? '', disabled: !s || frozen(), 'data-key': `${key}:${version}`, placeholder: s ? 'One line' : 'Score it first', onchange: (e) => set({ [key]: e.target.value }) }));
    return h('div', { class: 'scorebox' }, group, line('works', 'One thing that works'), line('turn_down', 'One thing that would make you turn it down'));
  }

  // Why a round shows one version, where the merge made one alone: said plainly, in the brief's
  // own words for it, so that nobody waits for a second that will not come.
  const onlyOne = (x) => (x.only_one ? h('p', { class: 'only-one', role: 'note' }, h('strong', {}, 'The one version. '), x.only_one) : null);

  // --- side by side -------------------------------------------------------------------------
  function compare() {
    const shown = state.versions.filter((x) => !x.earlier);
    const room = Math.max(260, Math.floor((Math.min(window.innerWidth, 1800) - 48 - (shown.length - 1) * 20) / shown.length));
    const kinds = pagesOf(shown[0].id);
    return h('section', { class: 'compare', 'aria-label': 'The versions side by side', 'data-view': 'compare' },
      h('div', { class: 'toolbar', 'data-slot': 'toolbar' },
        h('label', {}, 'Page ', h('select', { onchange: (e) => { ui.page = e.target.value; render(); } },
          kinds.map((p) => h('option', { value: p.path, selected: p.path === ui.page }, KINDS[p.kind] ?? p.title)))),
        h('p', { class: 'hint' }, 'Click any part of a page to mark it. Score each version below it.')),
      h('div', { class: 'columns', style: `grid-template-columns:repeat(${shown.length}, minmax(0, 1fr))` },
        shown.map((x) => h('article', { class: 'column' },
          h('h2', {}, x.name, x.choosable ? null : h('span', { class: 'pill' }, x.earlier ? 'Shown earlier' : 'Before')),
          x.idea ? h('p', { class: 'idea' }, x.idea) : null,
          onlyOne(x),
          frame(x.id, pageOf(x.id, ui.page)?.path ?? '/', 1280, room, 'scaled down'),
          h('div', { 'data-slot': `score:${x.id}` },
            x.choosable ? scoreRow(x.id) : h('p', { class: 'hint' }, 'Shown to compare: the changes since are in the version beside it.'),
            h('button', { type: 'button', class: 'btn', onclick: () => { ui.mode = 'one'; ui.version = x.id; ui.editing = null; render(); } }, `Look closer at ${x.name}`))))),
      h('div', { 'data-slot': 'editor' }, ui.editing ? editor() : null));
  }

  // --- one at a time ------------------------------------------------------------------------
  function one() {
    ui.version ??= state.versions[0].id;
    const x = v(ui.version);
    const page = pageOf(x.id, ui.page);
    const phone = phoneScreen();
    const room = phone ? window.innerWidth - 16 : Math.min(window.innerWidth - 420, 1280);
    const width = ui.width === 'phone' ? 390 : 1280;
    return h('section', { class: 'one', 'aria-label': `${x.name}, one at a time`, 'data-view': 'one' },
      h('div', { class: 'toolbar', 'data-slot': 'toolbar' },
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Version' }, state.versions.map((y) => h('button', { type: 'button', 'aria-pressed': y.id === x.id ? 'true' : 'false', onclick: () => { ui.version = y.id; ui.editing = null; render(); } }, y.name))),
        h('label', {}, 'Page ', h('select', { onchange: (e) => { ui.page = e.target.value; ui.editing = null; render(); } }, x.pages.map((p) => h('option', { value: p.path, selected: p.path === page.path }, KINDS[p.kind] ?? p.title)))),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Width' }, [['desktop', 'Desktop'], ['phone', 'Phone']].map(([w, label]) => h('button', { type: 'button', 'aria-pressed': ui.width === w ? 'true' : 'false', onclick: () => { ui.width = w; render(); } }, label)))),
      h('div', { class: 'one__body' },
        h('div', { class: 'one__frame' }, frame(x.id, page.path, width, Math.max(300, room), ui.width)),
        h('aside', { class: 'panel', 'aria-label': 'Your marks on this page', 'data-slot': 'panel' }, panel(x, page))));
  }

  function panel(x, page) {
    const others = state.others?.marks.filter((m) => m.version === x.id && m.page === page.path) ?? [];
    return [
      h('h2', {}, x.name, ': ', KINDS[page.kind] ?? page.title),
      onlyOne(x),
      x.choosable ? scoreRow(x.id) : h('p', { class: 'hint' }, x.earlier ? 'Shown in an earlier round: you can take its colours, type, shapes or voice into the version you work on.' : 'Shown to compare only.'),
      h('h3', {}, 'Parts of this page'),
      h('p', { class: 'hint' }, 'Mark what to keep, change or drop. Click a part in the page, or choose it here.'),
      h('ul', { class: 'parts' }, page.parts.map((part) => {
        const mine = myMark(x.id, page.path, part);
        const theirs = others.filter((m) => m.part === part);
        const open = ui.editing && ui.editing.version === x.id && ui.editing.page === page.path && ui.editing.part === part;
        return h('li', { class: `part${open ? ' part--open' : ''}` },
          h('button', { type: 'button', class: 'part__name', 'data-key': `part:${part}`, 'aria-expanded': open ? 'true' : 'false', onclick: () => { ui.editing = open ? null : { version: x.id, page: page.path, part }; render(); } },
            h('span', {}, partLabel(part)), mine ? h('span', { class: `chip chip--${mine.verdict}` }, markSays(mine)) : h('span', { class: 'chip chip--none' }, 'Not marked')),
          theirs.length ? h('p', { class: 'theirs' }, theirs.map((m) => `${roleOf(m.by)}: ${markSays(m)}${m.comment ? ` ("${m.comment}")` : ''}`).join(' · ')) : null,
          open ? editor() : null);
      })),
      x.choosable && page.kind === 'home' && (x.addable || []).length ? addBox(x, page) : null,
      x.choosable && state.versions.length > 1 ? borrowBox(x) : null,
    ];
  }

  // Parts the home page can take that this version does not show yet.
  function addBox(x, page) {
    return h('section', { class: 'borrow' },
      h('h3', {}, 'Add a part to the home page'),
      h('p', { class: 'hint' }, 'Parts your content already has, which this version leaves off its home page.'),
      x.addable.map((part) => {
        const mine = myMark(x.id, page.path, part);
        return h('div', { class: 'choices' },
          h('span', { class: 'choices__label' }, `${partLabel(part)}:`),
          Object.entries(ADD).map(([way, label]) => {
            const on = mine?.way === way;
            return h('button', { type: 'button', class: 'choice', 'aria-pressed': on ? 'true' : 'false', disabled: frozen(),
              onclick: () => (on ? call('DELETE', 'mark', { version: x.id, page: page.path, part }) : call('PUT', 'mark', { version: x.id, page: page.path, part, verdict: 'change', aspect: 'layout', way, comment: '' })).catch(() => {}) }, label);
          }));
      }));
  }

  function editor() {
    const e = ui.editing;
    const mine = myMark(e.version, e.page, e.part);
    if (frozen()) {
      return h('div', { class: 'editor', role: 'group', 'aria-label': `Your mark on ${partLabel(e.part)} of ${v(e.version).name}` },
        h('p', { class: 'editor__what' }, h('strong', {}, partLabel(e.part)), ` · ${v(e.version).name}: `, mine ? `${markSays(mine)}${mine.comment ? ` ("${mine.comment}")` : ''}` : 'not marked'),
        h('p', { class: 'hint' }, state.me.handed_in ? 'You have handed in: your marks are kept as you gave them. What you think now counts in the next round.' : 'This round is decided: what you think now counts in the next round.'),
        h('div', { class: 'editor__actions' }, h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { ui.editing = null; ui.draft = null; render(); } }, 'Close')));
    }
    const draft = ui.draft && ui.draft.key === `${e.version}|${e.page}|${e.part}` ? ui.draft : (ui.draft = { key: `${e.version}|${e.page}|${e.part}`, verdict: mine?.verdict ?? null, aspect: mine?.aspect ?? null, way: mine?.way ?? null, comment: mine?.comment ?? '' });
    const save = () => {
      if (!draft.verdict) return say('Choose keep, change or drop first.');
      if (draft.verdict === 'change' && !draft.aspect) return say('Say what the change is about.');
      call('PUT', 'mark', { version: e.version, page: e.page, part: e.part, verdict: draft.verdict, ...(draft.verdict === 'change' ? { aspect: draft.aspect, way: draft.way ?? 'other' } : {}), comment: draft.comment })
        .then(() => { say(`Marked: ${partLabel(e.part)}, ${draft.verdict}.`); ui.editing = null; ui.draft = null; render(); }).catch(() => {});
    };
    const choice = (label, pressed, onclick, cls = '') => h('button', { type: 'button', class: `choice ${cls}`, 'aria-pressed': pressed ? 'true' : 'false', onclick: () => { onclick(); render(); } }, label);
    return h('div', { class: 'editor', role: 'group', 'aria-label': `Mark ${partLabel(e.part)} of ${v(e.version).name}` },
      ui.mode === 'compare' ? h('p', { class: 'editor__what' }, h('strong', {}, partLabel(e.part)), ` · ${v(e.version).name}`) : null,
      h('div', { class: 'choices' }, Object.entries(VERDICT).map(([k, label]) => choice(label, draft.verdict === k, () => { draft.verdict = k; if (k !== 'change') { draft.aspect = null; draft.way = null; } }, `choice--${k}`))),
      draft.verdict === 'change' ? h('div', { class: 'choices', 'aria-label': 'What about it' }, Object.entries(ASPECTS).map(([k, [label]]) => choice(label, draft.aspect === k, () => { draft.aspect = k; draft.way = null; }))) : null,
      draft.verdict === 'change' && draft.aspect && Object.keys(ASPECTS[draft.aspect][1]).length > 1 ? h('div', { class: 'choices', 'aria-label': 'Which way' }, Object.entries(ASPECTS[draft.aspect][1]).map(([k, label]) => choice(label, (draft.way ?? 'other') === k && (draft.way != null || k === 'other'), () => { draft.way = k; }))) : null,
      h('label', { class: 'comment' }, h('span', {}, 'Why (optional)'), h('textarea', { rows: 2, maxlength: 600, oninput: (ev) => { draft.comment = ev.target.value; } }, draft.comment)),
      h('div', { class: 'editor__actions' },
        h('button', { type: 'button', class: 'btn btn--primary', onclick: save }, 'Save mark'),
        mine ? h('button', { type: 'button', class: 'btn', onclick: () => call('DELETE', 'mark', { version: e.version, page: e.page, part: e.part }).then(() => { ui.editing = null; ui.draft = null; render(); }).catch(() => {}) }, 'Remove my mark') : null,
        h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { ui.editing = null; ui.draft = null; render(); } }, 'Close')));
  }

  function borrowBox(x) {
    const mine = state.mine.borrows.filter((b) => b.into === x.id);
    return h('section', { class: 'borrow' },
      h('h3', {}, 'Take a whole set from another version'),
      h('p', { class: 'hint' }, `${x.name} keeps its own layout as a whole (change its first screen or lists by marking a part). It can take all the colours, all the type, the shapes or the voice of another version, also one shown in an earlier round.`),
      state.versions.filter((y) => y.id !== x.id).map((y) => h('div', { class: 'choices' },
        h('span', { class: 'choices__label' }, `From ${y.name}:`),
        Object.entries(SETS).map(([set, label]) => {
          const on = mine.some((b) => b.from === y.id && b.set === set);
          return h('button', { type: 'button', class: 'choice', 'aria-pressed': on ? 'true' : 'false', disabled: frozen(), onclick: () => call(on ? 'DELETE' : 'PUT', 'borrow', { into: x.id, from: y.id, set }).catch(() => {}) }, label);
        }))));
  }

  // --- deciding -----------------------------------------------------------------------------
  function decide() {
    const d = state.decide;
    if (!state.me.handed_in) return h('section', { class: 'decide' }, h('h2', {}, 'Decide'), h('p', {}, 'Give your own scores and marks first, and hand them in. Then you see everyone else\'s, and decide.'));
    const people = state.people.filter((p) => !p.decider);
    const choosable = state.versions.filter((x) => x.choosable);
    const scoreOf = (by, version) => (by === state.me.id ? myScore(version) : state.others.scores.find((s) => s.by === by && s.version === version));
    // The drawings beside the lines stay where they are while the person answers: only the
    // parts around them are drawn again (render, below).
    return h('section', { class: 'decide', 'data-view': 'decide' },
      h('h2', {}, 'Decide'),
      h('div', { 'data-slot': 'decide:top' },
      h('ul', { class: 'people' }, people.map((p) => h('li', {}, `${p.role}: `, h('strong', {}, { working: 'still looking', handed_in: 'handed in', handed_in_late: 'handed in late', passed_over: 'passed over (silent five working days)' }[p.state])))),
      h('table', { class: 'scores' },
        h('caption', {}, 'Scores, from 1 to 5: "if this were our site"'),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Version'), [{ id: state.me.id, role: `${state.me.role} (you)` }, ...people].map((p) => h('th', { scope: 'col' }, p.role)))),
        h('tbody', {}, choosable.map((x) => h('tr', {}, h('th', { scope: 'row' }, x.name), [state.me, ...people].map((p) => h('td', {}, String(scoreOf(p.id, x.id)?.score ?? '–'))))))),
      choosable.length === 1 ? onlyOne(choosable[0]) : null,
      h('fieldset', { class: 'base' }, h('legend', {}, 'The version to work from'),
        choosable.map((x) => h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'base', value: x.id, checked: state.round.base === x.id, onchange: () => call('PUT', 'base', { version: x.id }).catch(() => {}) }), ` ${x.name}`)))),
      state.round.base ? lines(d) : null,
      h('div', { 'data-slot': 'decide:end' },
      state.round.base ? h('div', { class: 'gate' },
        h('button', { type: 'button', class: 'btn btn--primary', disabled: d.send.length > 0, onclick: () => call('POST', 'send', {}).then(() => say('Sent: the next drafts will be built from your choice and the changes you accepted.')).catch(() => {}) }, `Send the accepted changes for the next drafts`),
        d.send.length ? h('ul', { class: 'why' }, d.send.map((w) => h('li', {}, w))) : null) : null,
      factsBox(d),
      givenBox(d),
      cannotBox(d),
      approveBox(d),
      state.outcome ? h('p', { class: 'done' }, state.outcome.decision.kind === 'approved' ? `Approved: version ${state.outcome.decision.version}.` : `Decided: the next drafts are built from ${v(state.outcome.decision.version)?.name ?? state.outcome.decision.version}, with ${state.outcome.changes.length} change${state.outcome.changes.length === 1 ? '' : 's'}.`) : null));
  }

  // A line that changes the layout, drawn: the version worked from with that one change, as the
  // next build makes it (the round's build drew it with the same core). At a desktop's width
  // scaled down beside the line, or at a phone's width under it on a phone. The drawing scrolls
  // itself to the part that changed, and nothing in it can be followed.
  function drawing(l, p = l.preview, keep = false) {
    const base = v(state.round.base);
    const phone = phoneScreen();
    const width = phone ? 390 : 1280;
    const room = phone ? Math.max(240, Math.min(window.innerWidth, 760) - 72) : 400;
    const scale = Math.min(1, room / width);
    const tall = phone ? 520 : 420;
    const f = h('iframe', { src: p.path, title: keep ? `${base.name} as it is now` : `${base.name}, drawn with this change alone`, loading: 'lazy', tabindex: '-1',
      style: `width:${width}px;height:${Math.round(tall / scale)}px;transform:scale(${scale});transform-origin:0 0` });
    return h('figure', { class: 'drawing' },
      h('div', { class: 'drawing__frame', style: `width:${Math.round(width * scale)}px;height:${tall}px` }, f),
      h('figcaption', {},
        keep ? `Keep: ${base.name} as it is now. ` : l.keep_preview ? `Change: how ${base.name} would look with this change, what choosing it builds. ` : `How ${base.name} would look with this change alone: what Accept would build. `,
        h('a', { href: p.path, target: '_blank', rel: 'noopener' }, 'Open it full size'),
        !keep && p.otherwise ? h('span', { class: 'drawing__otherwise' }, ' The build could not make it quite as asked: this is what it would make.') : null));
  }
  // The other versions on screen that already have what a line asks: a way to go and look.
  function seenOn(l) {
    if (!l.seen_on?.length) return null;
    const names = l.seen_on.map((id) => v(id)?.name ?? id);
    return h('p', { class: 'line-item__seen' }, `${names.join(' and ')} already ${names.length > 1 ? 'have' : 'has'} this. `,
      l.seen_on.map((id) => h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { ui.mode = 'one'; ui.version = id; ui.page = '/'; ui.editing = null; render(); } }, `Look at ${v(id)?.name ?? id}'s home page`)));
  }

  function lines(d) {
    if (!d.lines.length) return h('p', { class: 'hint' }, 'Nobody asked for a change to this version.');
    return h('section', { class: 'lines' }, h('h3', {}, `What was asked of ${v(state.round.base).name}`),
      h('ol', {}, d.lines.map((l) => {
        const a = d.answers[l.key]?.answer;
        const reopen = l.reopens.length || l.breaks.length;
        // A line that puts back what an earlier round settled is a choice between the two, shown
        // side by side: keep what was settled, or change it. The first time, what they choose is
        // built and settles it; a line that puts back their own settlement reopens it with the team.
        const settle = l.undoes?.length ? l.undoes : null;
        const only = settle && !l.breaks.length && l.reopens.length === settle.length;
        const answer = (ans, label) => h('button', { type: 'button', class: `choice choice--${ans}`, 'aria-pressed': a === ans ? 'true' : 'false', onclick: () => call('PUT', 'answer', { line: l.key, answer: ans, ...(ans === 'accept' && reopen ? { reopen: true } : {}) }).catch(() => {}) }, label);
        return h('li', { class: 'line-item' }, h('div', { class: `line-item__body${l.preview && !l.keep_preview ? ' line-item__body--drawn' : ''}` },
          h('div', { class: 'line-item__text', 'data-slot': `line:${l.key}` },
          h('p', { class: 'line-item__what' }, l.what),
          h('p', { class: 'line-item__who' }, `Asked by ${l.askers.join(', ')}${l.late ? ' (late)' : ''}${l.on?.length ? ` · on ${l.on.map((id) => v(id)?.name ?? id).join(', ')}` : ''}${l.kind === 'record' ? ' · made by a person, not by the build' : ''}`),
          l.comments.length ? h('ul', { class: 'line-item__comments' }, l.comments.map((c) => h('li', {}, `${roleOf(c.by)}: `, h('q', {}, c.text)))) : null,
          l.kept_by.length ? h('p', { class: 'warn' }, `${l.kept_by.map(roleOf).join(', ')} marked this part "keep".`) : null,
          settle ? h('div', { class: 'settle', role: 'group', 'aria-label': 'Settled before, asked again' },
            settle.map((u) => h('div', { class: 'settle__side' }, h('p', { class: 'settle__label' }, `Settled in round ${u.round}`), h('p', {}, u.what))),
            h('div', { class: 'settle__side settle__side--now' }, h('p', { class: 'settle__label' }, 'Asked now'), h('p', {}, `${l.what} (asked by ${l.askers.join(', ')})`))) : null,
          only ? h('p', { class: 'warn' }, l.settles
            ? 'You accepted the first of these in an earlier round, and this asks to put it back. Choose one, once: the one you choose is built, and settles it. Asking to put it back after that reopens it with the team.'
            : 'You settled this in an earlier round, choosing between the two. Keep it, or change it, which reopens that point: the team takes it back to the brief with both asks in view.')
            : reopen ? h('p', { class: 'warn' }, `This reopens a settled point: ${[...l.reopens, ...l.breaks.map((b) => `the ${b.list === 'must_have' ? 'must-have' : 'must-not'} "${b.text}"`)].join('; ')}. Only you can agree to reopen it; the team then changes the brief.`) : null,
          l.cannot_draw ? h('p', { class: 'warn' }, `Not drawn. ${l.cannot_draw}`) : null,
          seenOn(l),
          only ? h('div', { class: 'choices' }, answer('decline', settle.map((u) => u.keep).join('; ')), answer('accept', `${settle.map((u) => u.change).join('; ')}${l.settles ? '' : ', and reopen it'}`), answer('later', 'After launch'))
            : h('div', { class: 'choices' }, answer('accept', reopen ? 'Agree to reopen' : 'Accept'), answer('decline', 'Decline'), answer('later', 'After launch'))),
          l.preview ? (l.keep_preview ? h('div', { class: 'drawing-pair' }, drawing(l, l.keep_preview, true), drawing(l)) : drawing(l)) : null));
      })));
  }

  // What the drafts mark "to confirm": the decision-maker confirms, corrects or drops each, and
  // the next build follows. The words are the brief's or the settings', set as text.
  const FILES = { 'llms.txt': 'the file for AI assistants', 'feed.xml': 'the news feed', 'feed.json': 'the news feed' };
  const placeOf = (p) => (p.startsWith('/') ? (KINDS[state.versions[0].pages.find((x) => x.path === p)?.kind] ?? `the page ${p}`) : FILES[p] ?? p);
  const ANSWERED = { confirm: 'Confirmed', correct: 'Corrected', drop: 'Dropped' };
  function factsBox(d) {
    const list = d.facts?.list ?? [];
    const stated = d.facts?.stated ?? [];
    if (!list.length && !stated.length) return null;
    const open = state.round.state === 'open';
    const left = list.filter((f) => !d.facts.answers[f.id]).length;
    return h('section', { class: 'facts', 'aria-labelledby': 'facts-title' },
      h('h3', { id: 'facts-title' }, list.length ? 'Facts to confirm' : 'Facts you have confirmed already'),
      list.length ? [
        h('p', { class: 'hint' }, 'The drafts mark these "to confirm": nobody at the company has said yet that they are right and may be shown. Only you answer them. Confirm what is right, correct what is wrong, drop what should not be on the site. The next build follows your answers: a confirmed fact loses its mark, a corrected one shows your words, a dropped one is gone.'),
        h('p', { class: 'facts__left' }, left ? `${left} of ${list.length} still to answer.` : `All ${list.length} answered.`),
        factsList(d, list, open)] : null,
      stated.length ? statedList(stated, list.length > 0) : null);
  }

  // What the drafts took from elsewhere (the old site) and the company's own words say already,
  // in a line of the brief cleared to show: confirmed by that line, and nothing to answer.
  function statedList(stated, after) {
    return h('div', { class: 'stated' },
      after ? h('h4', {}, 'Confirmed already, by your own words') : null,
      h('p', { class: 'hint' }, stated.length === 1 ? 'We drew this from elsewhere, and your company has said it already, in words you cleared to show. There is nothing to answer.' : 'We drew these from elsewhere, and your company has said each already, in words you cleared to show. There is nothing to answer.'),
      h('ul', {}, stated.map((f) => h('li', { class: 'fact fact--stated', 'data-stated': f.id },
        h('p', { class: 'fact__says' }, f.says),
        f.source ? h('p', { class: 'fact__source' }, 'From your old site: ', h('span', { class: 'fact__address' }, f.source)) : null,
        h('p', { class: 'fact__answer fact__answer--confirm' }, f.by.length === 1 ? 'Confirmed by your own line: ' : 'Confirmed by your own lines: ',
          f.by.flatMap((l, i) => [i ? ' and ' : null, h('q', {}, l.says)]))))));
  }

  function factsList(d, list, open) {
    return h('ol', {}, list.map((f) => {
        const a = d.facts.answers[f.id];
        const editing = ui.correcting === f.id;
        const send = (answer, words) => call('PUT', 'fact', { fact: f.id, answer, ...(words != null ? { words } : {}) })
          .then(() => { ui.correcting = null; say(`${ANSWERED[answer]}: ${f.says.slice(0, 80)}`); render(); }).catch(() => {});
        const choice = (answer, label) => h('button', { type: 'button', class: `choice choice--${answer === 'confirm' ? 'keep' : answer === 'drop' ? 'drop' : 'change'}`, 'aria-pressed': a?.answer === answer || (answer === 'correct' && editing) ? 'true' : 'false', disabled: !open, 'data-key': `fact:${f.id}:${answer}`,
          onclick: () => { if (answer === 'correct') { ui.correcting = editing ? null : f.id; ui.correctDraft = a?.words ?? f.says; render(); document.querySelector('.fact__fix input')?.focus(); } else send(answer); } }, label);
        return h('li', { class: 'fact', 'data-fact': f.id },
          h('p', { class: 'fact__says' }, f.says),
          f.source ? h('p', { class: 'fact__source' }, 'From your old site: ', h('span', { class: 'fact__address' }, f.source)) : null,
          h('p', { class: 'fact__where' }, f.from === 'person' ? 'A person the site names. ' : '', f.on?.length ? `On: ${[...new Set(f.on.map(placeOf))].join(', ')}.` : 'Not on the pages offered here.'),
          a ? h('p', { class: `fact__answer fact__answer--${a.answer}` }, a.answer === 'correct' ? ['Corrected to: ', h('q', {}, a.words)] : ANSWERED[a.answer]) : null,
          h('div', { class: 'choices', role: 'group', 'aria-label': `Answer: ${f.says.slice(0, 80)}` },
            f.may.includes('confirm') ? choice('confirm', 'Confirm') : null,
            f.may.includes('correct') ? choice('correct', 'Correct') : null,
            f.may.includes('drop') ? choice('drop', 'Drop') : null,
            a && open ? h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => call('DELETE', 'fact', { fact: f.id }).catch(() => {}) }, 'Clear my answer') : null),
          editing ? h('div', { class: 'fact__fix' },
            h('label', {}, h('span', {}, 'The words as they should stand'),
              h('input', { type: 'text', maxlength: 300, value: ui.correctDraft ?? f.says, 'data-key': `fix:${f.id}`, oninput: (e) => { ui.correctDraft = e.target.value; } })),
            h('div', { class: 'editor__actions' },
              h('button', { type: 'button', class: 'btn btn--primary', onclick: () => send('correct', ui.correctDraft ?? '') }, 'Save the correction'),
              h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => { ui.correcting = null; render(); } }, 'Cancel'))) : null);
      }));
  }

  // What the site's schema data lacks that only the company can give: its pages elsewhere, a case
  // study's first day or author, who writes the articles. Each says what it is worth on the schema
  // score; the decision-maker gives it, or answers that there is none. Typed words are set as text.
  const GIVE_ASK = {
    profiles: 'The addresses of your company\'s own pages elsewhere, such as its LinkedIn page or its entry in a register. They tell search engines and AI assistants that this site is your company\'s.',
    case_study_date: 'The day this case study was first published, from your records. Never a guess: without it, the site states no day.',
    case_study_author: 'Who wrote this case study: a named person, their job, and a public profile of theirs. Without one, the case study is signed by the business.',
    articles_writer: 'Who writes your articles: a named person, their job, and a public profile of theirs. Without one, the articles are signed by the business.',
  };
  const GIVE_ANSWERED = (f, a) => (a.answer === 'none' ? 'You answered that there is none: the site goes without it.'
    : f.fact === 'profiles' ? `Given: ${a.given.profiles.join(', ')}`
      : f.fact === 'case_study_date' ? `Given: ${a.given.day}`
        : `Given: ${[a.given.name, a.given.job_title].filter(Boolean).join(', ')}${a.given.profiles?.length ? ` (${a.given.profiles.join(', ')})` : ''}`);
  function givenBox(d) {
    const list = d.schema_facts?.list ?? [];
    if (!list.length) return null;
    const open = state.round.state === 'open';
    const answers = d.schema_facts.answers || {};
    const asked = list.filter((f) => !f.not_given);
    const left = asked.filter((f) => !answers[f.id]).length;
    const worth = Math.round(list.reduce((n, f) => n + (answers[f.id]?.answer === 'give' ? 0 : f.cost), 0) * 10) / 10;
    ui.giving = ui.giving || {};
    return h('section', { class: 'facts facts--give', 'aria-labelledby': 'give-title' },
      h('h3', { id: 'give-title' }, 'Facts only you can give'),
      h('p', { class: 'hint' }, 'Search engines and AI assistants read a data layer on each page that says who your company is, when each case study was written and by whom. We never make these up, so they are missing until you give them. Each says what it is worth on the site\'s schema score, out of 100. Give each one, or answer that there is none: the site is built either way.'),
      h('p', { class: 'facts__left' }, `${left ? `${left} of ${asked.length} still to answer.` : `All ${asked.length} answered.`}${worth ? ` Still missing: about ${worth} points.` : ''}`),
      h('ol', {}, list.map((f) => {
        const a = answers[f.id];
        const draft = ui.giving[f.id] = ui.giving[f.id] || { profiles: '', day: '', name: '', job_title: '' };
        const send = (body) => call('PUT', 'schema-fact', { fact: f.id, ...body }).then(() => { delete ui.giving[f.id]; say(`Answered: ${f.says.slice(0, 80)}`); render(); }).catch(() => {});
        const field = (key, label, attrs = {}) => h('label', {}, h('span', {}, label), h('input', { type: 'text', maxlength: 300, value: draft[key], 'data-key': `give:${f.id}:${key}`, disabled: !open, oninput: (e) => { draft[key] = e.target.value; }, ...attrs }));
        const addresses = (text) => text.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
        const give = () => send(f.fact === 'profiles' ? { answer: 'give', profiles: addresses(draft.profiles) }
          : f.fact === 'case_study_date' ? { answer: 'give', day: draft.day }
            : { answer: 'give', name: draft.name, ...(draft.job_title ? { job_title: draft.job_title } : {}), ...(addresses(draft.profiles).length ? { profiles: addresses(draft.profiles) } : {}) });
        return h('li', { class: 'fact', 'data-schema-fact': f.id },
          h('p', { class: 'fact__says' }, f.fact === 'profiles' ? 'Your company\'s pages elsewhere' : f.fact === 'articles_writer' ? `Who writes your articles (${f.says})` : f.says),
          h('p', { class: 'fact__where' }, GIVE_ASK[f.fact], f.has === 'name' ? ' The name is known; a profile of theirs is missing.' : '', ` Worth about ${f.cost} point${f.cost === 1 ? '' : 's'}.`),
          f.not_given && !a ? h('p', { class: 'fact__answer' }, `In round ${f.not_given.round} you answered that there is none. Approval does not wait on it; give it if you have it now.`) : null,
          a ? h('p', { class: `fact__answer fact__answer--${a.answer}` }, GIVE_ANSWERED(f, a)) : null,
          open ? h('div', { class: 'fact__fix' },
            f.fact === 'profiles' ? field('profiles', 'Addresses, starting https://, one per line or separated by spaces')
              : f.fact === 'case_study_date' ? field('day', 'The day it was first published', { type: 'date' })
                : [field('name', 'Their name, as it should be shown'), field('job_title', `Their job${f.fact === 'articles_writer' ? '' : ' (if you want it shown)'}`), field('profiles', 'A public profile of theirs, starting https:// (if they want it linked)')],
            h('div', { class: 'choices', role: 'group', 'aria-label': `Answer: ${f.says.slice(0, 80)}` },
              h('button', { type: 'button', class: 'choice choice--keep', 'aria-pressed': a?.answer === 'give' ? 'true' : 'false', 'data-key': `give:${f.id}:give`, onclick: give }, 'Save'),
              h('button', { type: 'button', class: 'choice', 'aria-pressed': a?.answer === 'none' ? 'true' : 'false', 'data-key': `give:${f.id}:none`, onclick: () => send({ answer: 'none' }) }, 'There is none'),
              a ? h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => call('DELETE', 'schema-fact', { fact: f.id }).catch(() => {}) }, 'Clear my answer') : null)) : null);
      })));
  }

  // Must-haves no site here can have: named, with why in plain words, and what we can do in their
  // place. The decision-maker chooses for each; the must-have stays in the brief either way, and
  // the approval's sentence says what they chose. One list for the round: no version can have them.
  function cannotBox(d) {
    const seen = new Map();
    for (const a of Object.values(d.approve)) for (const r of a.cannot || []) if (!seen.has(r.id)) seen.set(r.id, r);
    const list = [...seen.values()];
    if (!list.length) return null;
    const open = state.round.state === 'open';
    const left = list.filter((r) => !r.choices.some((c) => c.id === d.cannot?.[r.id]?.choice)).length;
    return h('section', { class: 'cannot', 'aria-labelledby': 'cannot-title' },
      h('h3', { id: 'cannot-title' }, 'What we can\'t build'),
      h('p', { class: 'hint' }, 'Your brief asks for these, and no site we build can have them. Nothing is taken out of your brief: choose what the site does in their place, or leave them out. Your approval will say what you chose.'),
      h('p', { class: 'facts__left' }, left ? `${left} of ${list.length} still to choose.` : `All ${list.length} chosen.`),
      h('ol', {}, list.map((r) => {
        const mine = d.cannot?.[r.id]?.choice;
        return h('li', { class: 'cannot__one', 'data-cannot': r.id },
          h('p', { class: 'cannot__asked' }, 'You asked for: ', h('q', {}, r.text)),
          h('p', { class: 'cannot__why' }, h('strong', {}, `${r.what}: we can't build it. `), r.why),
          d.cannot?.[r.id]?.from_round ? h('p', { class: 'cannot__carried' }, `You chose this in round ${d.cannot[r.id].from_round}. It stands until you change it.`) : null,
          h('div', { class: 'choices choices--stack', role: 'group', 'aria-label': `Instead of: ${r.text.slice(0, 80)}` },
            r.choices.map((c) => h('button', { type: 'button', class: `choice choice--${c.id === 'leave_out' ? 'drop' : 'keep'}`, 'aria-pressed': mine === c.id ? 'true' : 'false', disabled: !open, 'data-key': `cannot:${r.id}:${c.id}`,
              onclick: () => call('PUT', 'cannot', { rule: r.id, choice: c.id }).then(() => say(`Chosen for "${r.text.slice(0, 60)}": ${c.text}`)).catch(() => {}) }, c.id === 'leave_out' ? c.text : `Instead: ${c.text}`)),
            mine && open ? h('button', { type: 'button', class: 'btn btn--quiet', onclick: () => call('DELETE', 'cannot', { rule: r.id }).catch(() => {}) }, 'Clear my choice') : null));
      })));
  }

  // A tick on a must-have says it is there; a tick on a must-not says it is absent. The two are
  // asked apart, in those words, so that nobody seems to approve a thing they banned.
  function ticksOf(d, id, a, list, legend, hint, label) {
    const rules = a.human.filter((r) => (r.list === 'must_not') === (list === 'must_not'));
    if (!rules.length) return null;
    return h('fieldset', { class: `ticks ticks--${list}` }, h('legend', {}, legend), h('p', { class: 'hint' }, hint),
      rules.map((r) => {
        const on = d.ticks.some((t) => t.version === id && t.rule === r.id);
        return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => call('PUT', 'tick', { version: id, rule: r.id, ticked: e.target.checked }).catch(() => {}) }), ' ', label(r));
      }));
  }

  function approveBox(d) {
    return h('section', { class: 'approve' }, h('h3', {}, 'Approve a version as it is'),
      h('p', { class: 'hint' }, 'Approving does not freeze the site: after it is built you can still change it by asking. Approving is not accepting terms or signing anything.'),
      Object.entries(d.approve).map(([id, a]) => h('div', { class: 'approve__one' },
        h('h4', {}, v(id).name, ` (version ${id})`),
        ticksOf(d, id, a, 'must_have', 'Must have: tick each once you have seen it', 'Only a person can check these on the pages.', (r) => r.text),
        ticksOf(d, id, a, 'must_not', 'Must never be on the site: confirm each is absent', 'Your brief bans these. Tick each once you have looked and it is not on this version.', (r) => [h('span', { class: 'ban' }, 'Banned'), h('span', {}, h('span', { class: 'ban__what' }, r.text), ': I checked, it is not on this version')]),
        a.why.length ? h('ul', { class: 'why' }, a.why.map((w) => h('li', {}, w))) : null,
        h('p', { class: 'statement' }, a.statement),
        h('button', { type: 'button', class: 'btn btn--primary', disabled: a.why.length > 0, onclick: () => call('POST', 'approve', { version: id, statement: a.statement }).then(() => say(`Approved: version ${id}.`)).catch(() => {}) }, `Approve version ${id}`))));
  }

  // --- the frames speak ---------------------------------------------------------------------
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || e.data.source !== 'review-frame') return;
    const f = [...document.querySelectorAll('iframe')].find((x) => x.contentWindow === e.source);
    if (!f) return;
    const version = f.dataset.version;
    if (e.data.type === 'ready') {
      f.dataset.page = e.data.page;
      // A view counts at the width the page was drawn at, in the one-at-a-time view.
      if (ui.mode === 'one' && state.round.state === 'open' && !state.mine.views.some((x) => x.version === version && x.width === ui.width)) call('POST', 'view', { version, width: ui.width }).catch(() => {});
      paintMarks(f);
      // A link followed inside the frame shows another page: the panel follows it.
      if (ui.mode === 'one' && v(version).pages.some((p) => p.path === e.data.page) && e.data.page !== ui.page) { ui.page = e.data.page; ui.editing = null; render(); }
    }
    if (e.data.type === 'part') {
      if (!v(version).pages.some((p) => p.path === e.data.page)) return say('That page is not one of the pages of this round.');
      ui.editing = { version, page: e.data.page, part: e.data.part };
      ui.page = e.data.page;
      if (ui.mode === 'one') ui.version = version;
      render();
      document.querySelector('.editor button')?.focus();
    }
  });
  function paintMarks(f) {
    const version = f.dataset.version;
    const shown = f.dataset.page ?? ui.page;
    const marks = Object.fromEntries(state.mine.marks.filter((m) => m.version === version && m.page === shown).map((m) => [m.part, VERDICT[m.verdict]]));
    // Once a person has handed in, each part also says how the others who handed in marked it.
    const others = {};
    for (const m of state.others?.marks ?? []) if (m.version === version && m.page === shown) (others[m.part] ??= { keep: 0, change: 0, drop: 0 })[m.verdict] += 1;
    const said = Object.fromEntries(Object.entries(others).map(([part, n]) => [part, `others: ${Object.entries(n).filter(([, c]) => c).map(([k, c]) => `${c} ${k}`).join(', ')}`]));
    f.contentWindow?.postMessage({ source: 'review-screen', type: 'marks', marks, others: said, picked: ui.editing?.version === version ? ui.editing.part : null }, location.origin);
  }

  // --- drawing ------------------------------------------------------------------------------
  let drawnFrames = '';
  function render() {
    if (!state) return;
    if (ui.mode == null) {
      ui.mode = phoneScreen() ? 'one' : 'compare';
      // On a phone, a page is first shown at a phone's width.
      if (phoneScreen()) ui.width = 'phone';
    }
    if (ui.mode === 'compare' && phoneScreen()) ui.mode = 'one';
    const focusKey = document.activeElement?.getAttribute?.('data-key');
    // A frame is never moved or drawn again while it shows the same page: moving it out of the
    // document would load its page again, and lose where the person had scrolled or gone. When
    // only the marks or scores changed, only the parts around the frames are drawn again.
    const frameKey = JSON.stringify([ui.mode, ui.version, ui.page, ui.width, state.versions.map((x) => x.id), window.innerWidth > 760,
      ...(ui.mode === 'decide' ? [state.me.handed_in, state.round.base, (state.decide?.lines ?? []).map((l) => [l.key, l.preview?.path ?? null])] : [])]);
    const view = ui.mode === 'decide' && state.me.decider ? decide() : ui.mode === 'one' ? one() : compare();
    const current = app.querySelector('[data-view]');
    if (frameKey === drawnFrames && current && current.dataset.view === view.dataset.view) {
      for (const slot of view.querySelectorAll('[data-slot]')) current.querySelector(`[data-slot="${CSS.escape(slot.dataset.slot)}"]`)?.replaceWith(slot);
      app.querySelector('.bar')?.replaceWith(bar());
      app.querySelector('.modes')?.replaceWith(tabs());
    } else {
      app.replaceChildren(bar(), tabs(), view);
    }
    drawnFrames = view.dataset.view ? frameKey : '';
    for (const f of app.querySelectorAll('iframe[data-version]')) { try { paintMarks(f); } catch { /* not loaded yet */ } }
    if (focusKey) app.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }
  // Every frame and drawing is sized by the screen's width alone: a phone's bar that comes and goes
  // as one scrolls changes only its height, and loads nothing again.
  let resizing;
  let laidOutAt = window.innerWidth;
  window.addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(() => { if (window.innerWidth === laidOutAt) return; laidOutAt = window.innerWidth; drawnFrames = ''; render(); }, 200); });

  if (!token) {
    app.replaceChildren(h('main', { class: 'empty' }, h('h1', {}, 'Open the review from your own link'), h('p', {}, 'Each person has a link of their own. Ask the person who sent it to you for yours.')));
    return;
  }
  call('GET', 'state').catch((e) => {
    app.replaceChildren(h('main', { class: 'empty' }, h('h1', {}, 'This link does not open a review'), h('p', {}, e.data?.message || 'It may have been replaced by a new one. Ask the person who sent it to you.')));
  });
})();
