// Step 6: the two conversations, drawn as a chat so a person can follow them.
//
// The brief interview and site control have no chat screen of their own: the client talks to
// their own assistant, and the assistant calls the server's tools. These pages show that
// conversation from the record steps 2 and 5 kept: every tool call, and every answer the
// server gave, as it was. What each person typed and the assistant's side are scripted (step 2
// takes them from the brief interview's own test data, step 5 from its script): no model was
// called. One-time invitations and links are hidden.
import path from 'node:path';
import { openBrowser, shot, readJson, WORK } from './lib.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hide = (s) => String(s)
  .replace(/bc_[A-Za-z0-9_-]{8,}/g, 'bc_•••• (one-time invitation, hidden)')
  .replace(/\/logo\/lg_[A-Za-z0-9_-]+/g, '/logo/•••• (one-time link, hidden)')
  .replace(/\/upload\/[A-Za-z0-9_-]{10,}/g, '/upload/•••• (one-time link, hidden)')
  .replace(/https:\/\/[a-z0-9-]+\.fake-team\.workers\.dev\/?/g, '[preview address]');
const short = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
const val = (v, n = 220) => short(typeof v === 'string' ? v : JSON.stringify(v), n);

const CSS = `body{margin:0;background:#eef0f2;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1d232a}
main{max-width:900px;margin:0 auto;padding:26px 24px 40px}
.label{background:#fff8e1;border:1px solid #e8d48a;border-radius:8px;padding:10px 14px;font-size:13.5px;color:#5a4a12;margin:0 0 20px}
h1{font-size:20px;margin:0 0 6px}.who{font-size:12px;color:#6b7580;margin:14px 0 3px}
.msg{max-width:78%;padding:10px 14px;border-radius:14px;white-space:pre-wrap}
.owner{margin-left:auto;background:#2f5d8a;color:#fff;border-bottom-right-radius:4px}.owner-row .who{text-align:right}
.assistant{background:#fff;border:1px solid #d9dde2;border-bottom-left-radius:4px}
.tool{margin:8px 0 8px 22px;border-left:3px solid #9aa5b1;background:#f8f9fa;border-radius:0 8px 8px 0;padding:8px 12px;font-size:13px}
.tool b{font-family:ui-monospace,Menlo,monospace;font-size:12.5px}.tool .args{font-family:ui-monospace,Menlo,monospace;font-size:12px;color:#4a5560;white-space:pre-wrap;margin:3px 0}
.tool .reply{margin-top:4px;border-top:1px dashed #cdd3da;padding-top:4px}.tool .reply div{font-size:12.5px}.tool .reply .k{color:#5b6672}
.paste{white-space:pre-wrap;font-size:13px}
.board{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0 8px 22px}.card{background:#fff;border:1px solid #d9dde2;border-radius:8px;padding:9px 12px;font-size:13px}
.card .q{font-weight:600;margin-bottom:4px}.card .st{font-size:12px;color:#5b6672;margin-top:4px}.side{margin:2px 0}.side em{color:#5b6672;font-style:normal}`;

const doc = (title, label, inner) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style><main><h1>${esc(title)}</h1><p class="label">${label}</p>${inner}</main>`;
const bubble = (who, text, side) => `<div class="${side}-row"><div class="who">${esc(who)}</div><div class="msg ${side}">${esc(hide(text))}</div></div>`;
const toolCard = (name, args, lines) => `<div class="tool"><b>${esc(name)}</b>${args ? `<div class="args">${esc(hide(args))}</div>` : ''}${lines.length ? `<div class="reply">${lines.map(([k, v]) => `<div><span class="k">${esc(k)}:</span> ${esc(hide(v))}</div>`).join('')}</div>` : ''}</div>`;

// ---- the brief by chat ----------------------------------------------------------------------
const brief = readJson(path.join(WORK, 'brief-transcript.json'));
const T = brief.transcript;
const ROLE = { owner: 'Owner and head chef', host: 'Front-of-house manager', baker: 'Head baker', marketing: 'Marketing lead' };
const first = (who, tool, n = 0) => T.filter((e) => e.who === who && e.tool === tool)[n];

const intro = [];
const st = first('owner', 'start_interview').result;
intro.push(bubble('Owner and head chef', 'I want to start the brief for our new website. Three of my team will give theirs too.', 'owner'));
intro.push(toolCard('start_interview', '', [['you are', `${st.you_are.role_invited_as}; approves the design: ${st.you_are.approves_the_design ? 'yes' : 'no'}`], ['first rule for the assistant', st.how_to_run_it[0]], ['question 1 of 13', st.question.ask]]));
for (const e of T.filter((x) => x.who === 'owner' && x.tool === 'invite_stakeholder')) intro.push(toolCard('invite_stakeholder', JSON.stringify(e.args), [['invited', `${e.result.invited.role} (${e.result.invited.as})`], ['invitation', e.result.invitation], ['how', short(e.result.how, 200)]]));
intro.push(bubble('Your assistant', 'Done: here are three one-time invitations, one for each of them. Give each person theirs yourself; they answer on their own, and nobody sees the answers until everyone has handed in. You can answer the thirteen questions here, or paste a brief you already have.', 'assistant'));
const paste = first('owner', 'paste_my_brief', 1);
intro.push(bubble('Owner and head chef', `${paste.args.text.split('\n').slice(0, 16).join('\n')}\n…`, 'owner'));
intro.push(toolCard('paste_my_brief', 'text: the owner\'s brief as pasted, with the assistant\'s reading of it, each value quoted from the text', [
  ['stored', String(paste.result.stored)],
  ...paste.result.read_from_the_paste.slice(0, 7).map((r) => [`question ${r.question}, their words`, r.their_words.join(' · ')]),
  ['still to ask', (paste.result.still_to_ask || []).map((q) => `question ${q.question}`).join(', ') || 'nothing'],
]));

const mk = [];
const mp = first('marketing', 'paste_my_brief', 1);
mk.push(bubble('Marketing lead', `${mp.args.text.split('\n').slice(0, 12).join('\n')}\n…`, 'owner'));
mk.push(toolCard('paste_my_brief', 'text: the marketing lead\'s brief as pasted, with the reading', [['stored', String(mp.result.stored)], ...mp.result.read_from_the_paste.slice(0, 5).map((r) => [`question ${r.question}, their words`, r.their_words.join(' · ')]), ['still to ask', mp.result.still_to_ask.map((q) => `question ${q.question}`).join(', ')]]));
const mq = T.filter((e) => e.who === 'marketing' && e.tool === 'answer');
let asked = mp.result.still_to_ask[0].ask;
for (const a of mq) {
  mk.push(bubble('Your assistant', asked, 'assistant'));
  mk.push(bubble('Marketing lead', a.args.said, 'owner'));
  mk.push(toolCard('answer', `question ${a.args.question}${a.args.reading ? `, reading: ${val(a.args.reading, 180)}` : a.args.skipped ? ', skipped' : ''}`, [['recorded', String(a.result.recorded)], ...(a.result.follow_up ? [['follow-up', a.result.follow_up.ask]] : a.result.question ? [[`next: question ${a.result.question.number}`, short(a.result.question.ask, 160)]] : [])]));
  asked = a.result.follow_up?.ask || a.result.question?.ask || '';
}

const bd = [];
const status = T.filter((e) => e.who === 'owner' && e.tool === 'intake_status');
const board = status[0].result;
bd.push(bubble('Owner and head chef', 'Has everyone handed in? Where do we disagree?', 'owner'));
bd.push(toolCard('intake_status', '', [['people', board.people.map((p) => `${p.invited_as || p.who}: ${p.state}`).join(' · ')], ['state', board.state]]));
bd.push(`<div class="board">${board.board.map((c) => `<div class="card"><div class="q">${esc(c.question)}</div>${(c.sides || []).map((s) => `<div class="side">${esc(val(s.value, 60))} <em>— ${esc(s.who.map((w) => w.replace(/^Runs our Instagram and the marketing.*$/, 'Marketing lead')).join(', '))}${s.how_strongly ? `, ${s.how_strongly}` : ''}</em></div>`).join('')}<div class="st">${esc(c.state === 'carried_into_directions' ? 'Taste: each design direction takes one side, so the people see both' : c.state === 'open' ? `Open: ${c.who_settles}` : c.state)}</div></div>`).join('')}</div>`);
bd.push(bubble('Your assistant', 'Taste questions go into the designs: you will see both sides and react. Three points need your word: the main button, who the site is for first, and online bread orders.', 'assistant'));
for (const s of T.filter((e) => e.who === 'owner' && e.tool === 'settle_disagreement')) bd.push(toolCard('settle_disagreement', `card ${s.args.card}: ${s.args.value}${s.args.reason ? `; reason: ${s.args.reason}` : ''}`, [['settled', `${s.result.settled}, by the ${s.result.how === 'decider' ? 'person who decides' : 'person whose area it is'}`], ['state', s.result.state]]));
bd.push(toolCard('intake_status', '', [['state', status[status.length - 1].result.state]]));

const LABEL_BRIEF = 'The brief interview has no chat screen of its own: the client talks to their own assistant, which calls the interview\'s tools. No real assistant has run the brief chat yet. This page draws the conversation from the record of a run on this machine. Every tool call and every reply below is the server\'s own, shortened; what each person typed, and the assistant\'s readings, come from the interview\'s own test data. No model was called. One-time invitations are hidden.';

// ---- site control ---------------------------------------------------------------------------
const sc = readJson(path.join(WORK, 'site-control-transcript.json'));
const KEYS = ['what', 'name', 'title', 'upload_address', 'takes', 'version', 'check', 'compared_with_live', 'published', 'live_version', 'address', 'image', 'used_on', 'versions', 'next'];
const scLines = (e) => {
  const d = e.data || {};
  const out = [];
  for (const k of KEYS) {
    if (!(k in d) || out.length >= 5) continue;
    let v = d[k];
    if (k === 'check') v = v.summary;
    if (k === 'compared_with_live') v = `changed: ${[...(v.pages_added || []).map((p) => `${p} (new)`), ...(v.pages_changed || [])].join(', ') || 'nothing'}`;
    if (k === 'versions') v = v.map((x) => `${x.version}: ${x.what}`).join(' · ');
    if (k === 'name' && d.pages) v = `${v}; ${d.pages.length} pages`;
    out.push([k.replace(/_/g, ' '), val(v, k === 'versions' ? 600 : 240)]);
  }
  return out;
};
const scHtml = (from, to) => sc.slice(from, to).map((e) => (e.who === 'tool'
  ? toolCard(e.tool, Object.keys(e.args).length ? val(Object.fromEntries(Object.entries(e.args).map(([k, v]) => [k, short(v, 140)])), 400) : '', scLines(e))
  : bubble(e.who === 'owner' ? 'Owner and head chef' : 'Your assistant', e.text, e.who === 'owner' ? 'owner' : 'assistant'))).join('');
const cut = sc.findIndex((e) => e.who === 'owner' && /blog idea/.test(e.text));
const LABEL_SC = 'Site control has no screen of its own either: the owner talks to their own assistant, connected to the site. So far one real assistant has run site control, on one machine; other assistants are untried, and site control is not hosted yet. This page draws the conversation from a run on this machine. Every tool call and every reply below is site control\'s own, shortened; the owner\'s and the assistant\'s words are a script. No model was called. The photo is a picture drawn on this machine, standing in for the owner\'s own, and the preview and live addresses are those of the stand-in for Cloudflare.';

const { browser, page } = await openBrowser({ width: 1100, height: 800 });
try {
  const views = [
    ['11a-brief-chat-owner.png', 'The brief, by chat: the owner starts', LABEL_BRIEF, intro.join(''), 'brief'],
    ['11b-brief-chat-marketing.png', 'The brief, by chat: one colleague pastes theirs, and the assistant asks what it left open', LABEL_BRIEF, mk.join(''), 'brief'],
    ['11c-brief-board.png', 'The brief, by chat: where the four disagree, and what the owner settles', LABEL_BRIEF, bd.join(''), 'brief'],
    ['45-conversation-photo.png', 'Running the site by conversation: "swap that photo"', LABEL_SC, scHtml(0, cut), 'site-control'],
    ['46-conversation-post.png', 'Running the site by conversation: "write up this blog idea and post it today"', LABEL_SC, scHtml(cut), 'site-control'],
  ];
  for (const [file, title, label, inner, step] of views) {
    await page.setContent(doc(title, label, inner));
    await shot(page, file, { full: true, maxHeight: 4200, step, how: 'Drawn by the showcase from the record of real tool calls on this machine; the people\'s words and the assistant\'s are scripted.' });
  }
} finally { await browser.close(); }
