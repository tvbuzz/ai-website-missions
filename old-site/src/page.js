// The prospect report as one designed page: the same run, the same figures as report.md, laid out
// for a prospect to read on a phone or a desktop. It opens with the clearest gain, sets the four
// scores side by side, shows the answers an assistant finds up front on the rebuild and not on the
// old site (and, as plainly, any that go the other way), and ends with what happens next.
//
// Every figure on the page is read from the run's own files (run.json, answers.json, facts.json),
// and every number shown also appears in report.md: the page computes no figure of its own, it
// only chooses which to put first. One file, no script, no outside font or picture, closed to
// search engines: it is a private page until someone decides to show it.

const SCORES = [['speed', 'Speed', 'How fast pages show on a phone.'], ['schema', 'Schema', 'The data that tells search engines and assistants who you are and what each page is.'], ['feeds', 'Feeds', 'Let readers and other sites pick up your articles.'], ['links', 'Links', 'Whether pages link up, can be found and are open to search engines.']];
const ALL = [...SCORES.map(([k, n]) => [k, n]), ['basics', 'Page basics']];
const PLACE = { front: 'Home page or assistant file', deeper: 'Deeper page only', none: 'Not found', unknown: 'Nothing to look for' };

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n_ = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The old addresses that get no rule, in words: those dead on the old site, then those still
// answered there that no rule can hold. And the rules, permanent or kept temporary as the old site
// had them. Shared with the written report. Addresses the reading stopped before asking for are
// neither: the caller says them apart.
export function noRuleWords(m) {
  const dead = m.gone - (m.unruled || 0) - (m.unasked || 0);
  const parts = [];
  if (dead) parts.push(`${dead} that ${dead === 1 ? 'was' : 'were'} already dead ${dead === 1 ? 'gets' : 'get'} the "not found" page`);
  if (m.unruled) parts.push(`${m.unruled} that no redirect rule can hold (an address with "*" or ":" in it, or with characters the redirect file cannot take) ${m.unruled === 1 ? 'gets' : 'get'} ${dead ? 'it too' : 'the "not found" page'}`);
  return parts.join(', and ');
}
export function rulesWords(m) {
  const t = m.temporary || 0;
  return t ? `${n_(m.rules - t, 'permanent redirect', 'permanent redirects')} and ${n_(t, 'temporary one', 'temporary ones')}, kept temporary as your site had ${t === 1 ? 'it' : 'them'}` : n_(m.rules, 'permanent redirect', 'permanent redirects');
}
const day = (iso) => String(iso || '').slice(0, 10);
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const kbRange = (r) => (!r ? '' : r[0] === r[1] ? `${r[0]} KB` : `${r[0]}–${r[1]} KB`);
const hostOf = (u) => new URL(u).hostname.replace(/^www\./, '');
const listOf = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const arrow = '<span class="to" aria-label="to">→</span>';

// What a reading left out, in words for the prospect: a first redirect it would not follow, and a
// stop before every address it knew of was asked for (its time limit, or its cap on pages). Both
// reports say it in their first screen, since the figures after it cover only what was read.
// Empty for a whole reading, and for a run saved before readings recorded their limits.
export function readingNote(run) {
  const lim = run.reading?.limits;
  if (!lim || (!lim.refused && !lim.cut && !lim.homeUnread)) return '';
  const pages = (n) => `${n} ${n === 1 ? 'page' : 'pages'}`;
  const S = [];
  if (lim.refused) {
    const { from, to, status, why } = lim.refused;
    S.push(`Your address ${from} sends visitors on to ${to} (a ${status} redirect). We did not follow it, as ${why}, so we read only what answers on ${new URL(from).origin} itself: ${pages(lim.pagesRead)}.`);
  } else if (lim.homeUnread) {
    S.push(`Your home page, ${lim.homeUnread.url}, ${lim.homeUnread.what}, so we could not read it; we read ${pages(lim.pagesRead)} besides it.`);
  }
  if (lim.cut) S.push(`The reading of your site stopped at ${limitWords(lim.cut)}, after reading ${pages(lim.pagesRead)}, with ${lim.cut.unread} more ${lim.cut.unread === 1 ? 'address' : 'addresses'} it knew of not yet asked for.`);
  S.push(`So the facts drawn from your site, the draft built from them, your old addresses and where each answer sits cover only the pages read, and are not complete${run.scores?.old && !run.scores.old.error ? '; your site\'s scores come from a separate scoring of it' : ''}.`);
  return S.join(' ');
}

// A reading's limit, as the reports name it.
export function limitWords(cut) {
  return cut.by === 'time' ? `its time limit${cut.limitMs ? ` of ${mins(cut.limitMs)}` : ''}` : `its cap of ${cut.maxPages} addresses asked for`;
}

export function renderPage({ run, answers, facts }) {
  const o = run.scores.old;
  const d = run.scores.draft;
  const m = run.map;
  const a = run.answers;
  const host = hostOf(run.address);
  const shownHost = /^https:/.test(run.address) ? host : null;
  const name = facts?.draft?.company?.name || host;
  const scored = !o.error && !d.error;
  const partial = readingNote(run);

  // The gains, largest first: the first is the page's headline figure.
  const gains = scored ? ALL.filter(([k]) => d[k] > o[k]).sort((x, y) => (d[y[0]] - o[y[0]]) - (d[x[0]] - o[x[0]])) : [];
  const lighter = scored && o.weightKb && d.weightKb && d.weightKb[1] < o.weightKb[0];
  // Not a gain to show when the old home page could not be read: its answers were never counted.
  const answersUp = a.draft.front > a.old.front && !run.reading?.limits?.homeUnread;

  // What scores lower is said as plainly, in the first screen, with the draft lock's share of it.
  const losses = scored ? ALL.filter(([k]) => d[k] < o[k]) : [];
  let headline;
  if (!scored || (!gains.length && losses.length)) headline = `${esc(name)}: your site beside the rebuild we would draft from it`;
  else if (gains.length) headline = `${esc(name)}: the rebuild we would draft from your site scores higher on <em>${esc(listOf(gains.map(([, n]) => n.toLowerCase())))}</em>`;
  else headline = `${esc(name)}: the rebuild we would draft from your site scores the same as it does today`;
  let lower = '';
  if (losses.length) {
    const lockOnly = losses.length === 1 && losses[0][0] === 'links' && d.draftLock && d.lockPoints != null && d.lockPoints >= 100 - d.links;
    lower = lockOnly
      ? ` It scores lower only on links, ${o.links} to ${d.links}, and only because a draft is locked against search engines, which a published site is not.`
      : ` It scores lower on ${listOf(losses.map(([k, n]) => `${n.toLowerCase()}, ${o[k]} to ${d[k]}`))}${d.draftLock && losses.some(([k]) => k === 'links') ? `, partly because a draft is locked against search engines (${d.lockPoints} links points)` : ''}.`;
  }

  const stats = [];
  if (gains.length) { const [k, n] = gains[0]; stats.push(stat(n, `${o[k]} ${arrow} ${d[k]}`, 'out of 100, your site today and the rebuild')); }
  if (lighter) stats.push(stat('Page weight', `${esc(kbRange(o.weightKb))} ${arrow} ${esc(kbRange(d.weightKb))}`, 'the pages whose speed was measured'));
  if (answersUp) stats.push(stat('Answers up front', `${a.old.front} ${arrow} ${a.draft.front}`, `of ${answers.asked} buyer questions, answered on the home page or in the file written for assistants`));
  if (!stats.length) stats.push(stat('Old addresses kept', `${m.same + m.page} of ${m.addresses}`, 'keep a page of their own'));

  // The four scores, side by side.
  const notes = {};
  if (scored && /^https:/.test(o.home || '')) notes.speed = 'Your site was measured over the internet, the draft on the machine that tested it, so the draft\'s figures leave out network distance.';
  if (d.articleAuthorsPart && d.articleAuthorsPart.points < d.articleAuthorsPart.max) notes.schema = `${d.articleAuthorsPart.max - d.articleAuthorsPart.points} points lost because articles are carried under the company, not the person who wrote them.`;
  if (d.draftLock && !d.error) {
    const lost = 100 - d.links;
    notes.links = d.lockPoints >= lost
      ? `All ${lost} points lost are the draft's lock against search engines; a published site has none${run.draft.unlinked ? `, but its ${run.draft.unlinked} pages that no link reaches yet would cost some` : ''}.`
      : `${d.lockPoints} of the ${lost} points lost are the draft's lock against search engines; the rest: ${d.linksOther.map((x) => `${x.name.toLowerCase()} (${x.found})`).join('; ')}.`;
  }
  const cards = SCORES.map(([k, n, what]) => scoreCard(n, what, o.error ? null : o[k], d.error ? null : d[k], notes[k])).join('\n');
  const also = scored ? `
      <table class="also">
        <caption>Also measured</caption>
        <thead><tr><th scope="col"></th><th scope="col">Your site today</th><th scope="col">Draft rebuild</th></tr></thead>
        <tbody>
          <tr><th scope="row">Page basics <span class="sub">titles, descriptions, headings, picture text, share cards</span></th><td>${o.basics}</td><td>${d.basics}</td></tr>
          <tr><th scope="row">Largest paint, middle page <span class="sub">on a phone's throttled network; lower is faster</span></th><td>${o.lcpMs} ms</td><td>${d.lcpMs} ms</td></tr>
          <tr><th scope="row">Page weight <span class="sub">the pages whose speed was measured</span></th><td>${esc(kbRange(o.weightKb))}</td><td>${esc(kbRange(d.weightKb))}</td></tr>
        </tbody>
      </table>` : `
      <p class="lede">${o.error ? `Your site could not be scored this time (${esc(o.error)}).` : ''} ${d.error ? `The draft could not be scored this time (${esc(d.error)}).` : ''}</p>`;

  // The answers: up front on the rebuild and not today; and the other way.
  const shown = (r) => r.facts.map((f) => cut(f.value, 90)).slice(0, 2).join(' · ') + (r.facts.length > 2 ? ` · and ${r.facts.length - 2} more` : '');
  const gained = answers.rows.filter((r) => r.draft.place === 'front' && r.old.place !== 'front');
  const lostRows = answers.rows.filter((r) => r.old.place === 'front' && r.draft.place !== 'front');
  const answerCard = (r) => `
        <li class="answer">
          <p class="q">${esc(r.question)}</p>
          <p class="a">${esc(shown(r))} <span class="tag">${r.facts.some((f) => f.unconfirmed !== false) ? 'from your site, to confirm' : 'read from your site'}</span></p>
          <p class="where"><span class="chip chip--${r.old.place}">Today: ${PLACE[r.old.place]}</span> <span class="chip chip--${r.draft.place}">Rebuild: ${PLACE[r.draft.place]}</span></p>
        </li>`;
  const proofGap = run.draft.proofDrafted - run.draft.proofShown;
  const tableRows = answers.rows.map((r) => `
            <tr><th scope="row">${esc(r.question)}</th><td>${PLACE[r.old.place]}</td><td>${PLACE[r.draft.place]}</td></tr>`).join('');

  // What happens next.
  const next = [
    `<strong>You confirm or correct the ${run.facts.drafted} facts we drew from your site.</strong> Each is marked to confirm; until you do, the rebuild can only be a draft.`,
    ...(run.facts.missing.length ? [`<strong>You tell us what your site doesn't say:</strong> ${esc(listOf(run.facts.missing.map(partName)))}.`] : []),
    '<strong>You tell us your taste, your audience and your goals.</strong> We drew none of them from your site: you tell us what you like and dislike.',
    '<strong>We show you versions to choose from,</strong> and you pick the one you want.',
    ...(run.draft.unlinked ? [`<strong>Menus or an index reach the ${run.draft.unlinked} carried pages</strong> that keep your old words at their old addresses but that no page of the rebuild links to yet.`] : []),
    `<strong>At go-live, both forms of your address</strong> (with and without "www") point at the new site, so all ${m.rules} redirects work.`,
  ];

  const readLine = run.reading.reused
    ? `Reading your site took ${mins(run.reading.ms)} (${run.reading.requests} requests, one a second) on ${day(run.reading.endedAt)}; from that reading to this report took ${mins(run.ms)}.`
    : `From your address to this report took ${mins(run.ms)}, of which reading your site took ${mins(run.reading.ms)} (${run.reading.requests} requests, one a second).`;
  const scoreLine = `Your site's scores ${o.error ? 'are missing' : !run.options.oldScores ? `were read live on ${day(o.readAt)}` : `are from a scoring of ${day(o.readAt)}, not repeated for this report`}; the draft's on ${day(d.readAt)}. Both use the same scorecard: speed on up to ${run.options.speedPages} pages loaded as a phone, ${run.options.runs === 1 ? 'once' : `${run.options.runs} times`} each; the rest from every page a link reaches (${o.pages ?? '-'} on your site, ${d.pages ?? '-'} on the draft).`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(name)}: your site beside the rebuild we would draft from it</title>
<style>${CSS}</style>
</head>
<body>
<p class="bar">Prepared ${day(run.endedAt)} · A draft made only for this comparison, not published</p>
<main>
  <header class="hero band">
    <div class="wrap">
      <p class="label">${shownHost ? `${esc(shownHost)} · ` : ''}Site report</p>
      <h1>${headline}</h1>
      <p class="lede">From a reading of ${esc(run.address)} made ${day(run.reading.endedAt)}. The rebuild is a draft made only for this comparison: it is not published, and every fact in it was drawn from your site and is waiting for you to confirm it.${esc(lower)}</p>
${partial ? `      <p class="caveat" role="note"><strong>Read this first.</strong> ${esc(partial)}</p>
` : ''}      <div class="stats">${stats.join('')}
      </div>
    </div>
  </header>

  <section class="band band--surface" aria-labelledby="scores">
    <div class="wrap">
      <p class="label">The four scores</p>
      <h2 id="scores">Your site today, beside the rebuild, out of 100</h2>
      <div class="legend" aria-hidden="true"><span class="key key--old"></span>Your site today <span class="key key--new"></span>Draft rebuild</div>
      <div class="cards">
${cards}
      </div>${also}
    </div>
  </section>

  <section class="band" aria-labelledby="answers">
    <div class="wrap">
      <p class="label">What an assistant could answer</p>
      <h2 id="answers">${answersUp ? `On the rebuild, ${a.draft.front} of ${answers.asked} buyer questions are answered up front; on your site today, ${a.old.front}` : `Of ${answers.asked} buyer questions, ${a.draft.front} are answered up front on the rebuild and ${a.old.front} on your site today`}</h2>
      <p class="lede">Up front means on the home page or in the file a site writes for assistants: what an assistant reads first. We read both sites the way an assistant's web reader would; no assistant was asked. The answers looked for are facts drawn from your site, none confirmed by you yet.</p>
${gained.length ? `      <h3>Up front on the rebuild, not on your site today</h3>
      <ul class="answers">${gained.map(answerCard).join('')}
      </ul>` : ''}
${lostRows.length ? `      <h3>Up front on your site today, not on the rebuild</h3>
      <ul class="answers answers--lost">${lostRows.map(answerCard).join('')}
      </ul>` : ''}
${proofGap > 0 ? `      <p class="note">${proofGap} of the ${run.draft.proofDrafted} lines of evidence drawn from your site (figures, client names, customers' words) ${proofGap === 1 ? 'is' : 'are'} on no page of the draft yet; a published site shows each line only once you confirm it.</p>` : ''}
${run.oldLlms.state === 'none' ? '      <p class="note">Your site has no file written for assistants (/llms.txt); the rebuild writes one.</p>' : ''}
      <details>
        <summary>All ${answers.asked} questions</summary>
        <table class="qs">
          <thead><tr><th scope="col">Question</th><th scope="col">Your site today</th><th scope="col">Draft rebuild</th></tr></thead>
          <tbody>${tableRows}
          </tbody>
        </table>
      </details>
    </div>
  </section>

  <section class="band band--surface" aria-labelledby="addresses">
    <div class="wrap split">
      <div>
        <p class="label">Your old addresses</p>
        <h2 id="addresses">${m.same + m.page} of your ${m.addresses} old addresses keep a page of their own</h2>
      </div>
      <p class="lede">${m.same} stay as they are and ${m.page} more go to their own new page; ${m.section} go to the nearest section${m.home ? `, ${m.home} to the home page` : ''}${m.gone - (m.unasked || 0) > 0 ? `, and ${esc(noRuleWords(m))}` : ''}${m.unasked ? esc(`; ${m.unasked} that the reading stopped before asking for ${m.unasked === 1 ? 'gets' : 'get'} the "not found" page for now, until a full reading looks at ${m.unasked === 1 ? 'it' : 'them'}`) : ''}. That is ${esc(rulesWords(m))}. Each old address was asked of the draft: ${m.asPlanned} of ${m.checked} answered as planned.</p>
    </div>
  </section>

  <section class="band" aria-labelledby="next">
    <div class="wrap">
      <p class="label">What happens next</p>
      <h2 id="next">From this draft to your new site</h2>
      <ol class="steps">${next.map((s) => `
        <li><p>${s}</p></li>`).join('')}
      </ol>
    </div>
  </section>
</main>
<footer class="band band--surface foot">
  <div class="wrap">
    <h2>How this was made</h2>
    <p>${readLine} ${scoreLine}</p>${partial ? `
    <p>${esc(partial)}</p>` : ''}
    <p>Every figure here is in the run's files: run.json (times, counts and where each comes from), scorecard.md, map.md, answers.json and facts.md. The same figures are in report.md.</p>
  </div>
</footer>
</body>
</html>
`;
}

function stat(label, value, sub) {
  return `
        <div class="stat"><p class="stat__label">${esc(label)}</p><p class="stat__value">${value}</p><p class="stat__sub">${esc(sub)}</p></div>`;
}

function scoreCard(name, what, old, draft, note) {
  const bar = (cls, who, v) => `<div class="row"><span class="who">${who}</span><span class="track"><span class="fill ${cls}" style="width:${v == null ? 0 : Math.max(1, v)}%"></span></span><span class="val">${v == null ? 'not scored' : v}</span></div>`;
  return `        <article class="card">
          <h3>${esc(name)}</h3>
          <p class="what">${esc(what)}</p>
          ${bar('fill--old', 'Today', old)}
          ${bar('fill--new', 'Rebuild', draft)}
          ${note ? `<p class="cardnote">${esc(note)}</p>` : ''}
        </article>`;
}

function mins(ms) { return ms >= 90000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 1000)} s`; }

function partName(pointer) {
  return ({ '/buying/first_steps': 'how a new client starts, step by step, and how long each step takes', '/buying/pricing': 'what it costs', '/buying/contact': 'how to reach you', '/company/based_in': 'where you are based', '/proof': 'evidence you can show' })[pointer] || pointer.replace(/^\//, '').replace(/\//g, ' ').replace(/_/g, ' ');
}

// The product's own look: its colours, type and spacing, from the product site's draft.
const CSS = `
:root{--ink:#16181d;--muted:#68696c;--line:#dedfdf;--surface:#f6f6f6;--bg:#fff;--accent:#875a3a;--old:#b4b5b8;
--font-head:Inter,Roboto,"Helvetica Neue","Arial Nova",Arial,sans-serif;--font-body:Seravek,"Gill Sans Nova",Ubuntu,Calibri,"DejaVu Sans",sans-serif;--font-mono:ui-monospace,"JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace;
--gutter:clamp(1.25rem,4vw,2.5rem);--pad:clamp(2.75rem,8vw,5.5rem);--r:4px;color-scheme:light}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:1rem/1.65 var(--font-body)}
h1,h2,h3{font-family:var(--font-head);font-weight:700;letter-spacing:-.01em;line-height:1.2;margin:0}
h1{font-size:clamp(1.9rem,5.2vw,3.05rem);max-width:22ch;margin-top:.5rem}
h1 em{font-style:normal;color:var(--accent)}
h2{font-size:clamp(1.4rem,3.4vw,1.95rem);max-width:30ch;margin-top:.4rem}
h3{font-size:1.1rem}
p{margin:0}
.wrap{max-width:70rem;margin:0 auto;padding:0 var(--gutter)}
.band{padding:var(--pad) 0}
.band--surface{background:var(--surface);border-block:1px solid var(--line)}
.bar{margin:0;background:var(--ink);color:#fff;font:.75rem/1.4 var(--font-mono);text-align:center;padding:.5rem var(--gutter)}
.label{font:.78rem/1.4 var(--font-mono);color:var(--accent);letter-spacing:.03em}
.lede{color:var(--muted);max-width:60ch;margin-top:1rem;font-size:1.05rem}
.hero .lede{font-size:1.1rem}
.stats{display:grid;gap:1rem;margin-top:2.25rem;grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))}
.stat{border-top:3px solid var(--accent);padding-top:.9rem}
.stat__label{font-family:var(--font-head);font-weight:700}
.stat__value{font-family:var(--font-head);font-weight:700;font-size:clamp(1.8rem,4.6vw,2.45rem);line-height:1.15;margin-top:.2rem;font-variant-numeric:tabular-nums}
.stat__sub{color:var(--muted);font-size:.9rem;margin-top:.25rem}
.to{color:var(--accent);font-weight:400;padding:0 .15em}
.legend{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem 1rem;margin-top:1.5rem;font-size:.9rem;color:var(--muted)}
.key{display:inline-block;width:1.4rem;height:.6rem;border-radius:2px;margin-right:-.6rem;vertical-align:middle}
.key--old{background:var(--old)}.key--new{background:var(--accent)}
.cards{display:grid;gap:1rem;margin-top:1.25rem;grid-template-columns:1fr}
@media (min-width:40rem){.cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (min-width:64rem){.cards{grid-template-columns:repeat(4,minmax(0,1fr))}}
.card{background:var(--bg);border:1px solid var(--line);border-radius:var(--r);padding:1.25rem}
.what{color:var(--muted);font-size:.9rem;margin:.35rem 0 1rem;min-height:3em}
.row{display:grid;grid-template-columns:4.2rem 1fr 2.6rem;align-items:center;gap:.6rem;margin-top:.5rem;font-size:.9rem}
.who{color:var(--muted)}
.track{height:.7rem;background:var(--surface);border-radius:2px;overflow:hidden}
.fill{display:block;height:100%;border-radius:2px}
.fill--old{background:var(--old)}.fill--new{background:var(--accent)}
.val{font-family:var(--font-head);font-weight:700;text-align:right;font-variant-numeric:tabular-nums}
.cardnote{font-size:.82rem;color:var(--muted);border-top:1px solid var(--line);margin-top:1rem;padding-top:.75rem}
.also{width:100%;border-collapse:collapse;margin-top:2rem;font-size:.95rem;background:var(--bg);border:1px solid var(--line)}
.also caption{text-align:left;font:700 1rem var(--font-head);padding-bottom:.6rem}
.also th,.also td{text-align:left;padding:.7rem .9rem;border-top:1px solid var(--line);vertical-align:top}
.also thead th{font-size:.8rem;color:var(--muted);font-weight:400;border-top:0}
.also td{font-family:var(--font-head);font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}
.also .sub{display:block;font-weight:400;font-size:.82rem;color:var(--muted)}
.also tbody th{font-weight:700}
h3{margin-top:2.25rem}
.card h3{margin-top:0}
.answers{list-style:none;padding:0;margin:1rem 0 0;display:grid;gap:1rem}
@media (min-width:52rem){.answers{grid-template-columns:repeat(2,minmax(0,1fr))}}
.answer{border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:var(--r);padding:1.1rem 1.25rem}
.answers--lost .answer{border-left-color:var(--old)}
.q{font-family:var(--font-head);font-weight:700}
.a{margin-top:.4rem;overflow-wrap:anywhere}
.tag{display:inline-block;font:.7rem/1.3 var(--font-mono);color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:.05rem .5rem;white-space:nowrap}
.where{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.75rem}
.chip{font-size:.8rem;border-radius:999px;padding:.15rem .6rem;background:var(--surface);color:var(--muted)}
.chip--front{background:#f3ebe5;color:#6d462b}
.caveat{margin-top:1.25rem;max-width:60ch;border-left:3px solid var(--accent);background:var(--surface);padding:.8rem 1rem;font-size:1rem}
.note{margin-top:1.25rem;font-size:.95rem;color:var(--muted);max-width:65ch}
details{margin-top:2rem;border-top:1px solid var(--line);padding-top:1rem}
summary{cursor:pointer;font-family:var(--font-head);font-weight:700;color:var(--accent)}
.qs{width:100%;border-collapse:collapse;margin-top:1rem;font-size:.9rem}
.qs th,.qs td{text-align:left;padding:.55rem .6rem;border-top:1px solid var(--line);vertical-align:top}
.qs thead th{color:var(--muted);font-weight:400;font-size:.8rem;border-top:0}
.qs tbody th{font-weight:400}
@media (max-width:36rem){.qs thead{display:none}.qs tr{display:block;border-top:1px solid var(--line);padding:.5rem 0}.qs th,.qs td{display:block;border:0;padding:.1rem 0}.qs td::before{color:var(--muted)}.qs td:nth-child(2)::before{content:"Today: "}.qs td:nth-child(3)::before{content:"Rebuild: "}}
.split{display:grid;gap:1rem}
@media (min-width:52rem){.split{grid-template-columns:1fr 1fr;align-items:end}.split .lede{margin-top:0}}
.steps{counter-reset:s;list-style:none;padding:0;margin:1.75rem 0 0;display:grid;gap:0}
.steps li{counter-increment:s;display:grid;grid-template-columns:3rem 1fr;gap:.5rem;padding:1.1rem 0;border-top:1px solid var(--line);max-width:52rem}
.steps li::before{content:counter(s,decimal-leading-zero);font:700 1.1rem var(--font-head);color:var(--accent)}
.foot{font-size:.9rem;color:var(--muted)}
.foot h2{font-size:1.05rem;color:var(--ink)}
.foot p{margin-top:.6rem;max-width:75ch}
@media print{.bar{background:none;color:var(--ink);border-bottom:1px solid var(--line)}.band{padding:1.5rem 0}details{display:block}}
`;
