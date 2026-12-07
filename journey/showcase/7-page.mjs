// Step 7: the click-through page. One HTML file with its pictures beside it in shots/, opened
// from a folder with no network: no font, script or picture from anywhere else.
import fs from 'node:fs';
import path from 'node:path';
import { OUT, SHOTS, readJson, cleanUrl } from './lib.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const GOAL = {
  signup: 'Sign up, enter a card, pay a setup fee plus ongoing subscription.',
  brief: 'Submit a brief from one person or 3-4 stakeholders ... Or build the brief by chatting in the app.',
  versions: 'System synthesizes the input into several HTML versions; client iterates on screen until they approve one.',
  mcp: 'Client connects via MCP and manages the site by talking to Claude, ChatGPT or Gemini ("swap that photo," "write up this blog idea and post it today").',
  lesson: 'Lesson learned: clients often reject a site that\'s objectively right for them, so the process must capture their taste up front.',
};

// Each chapter: its title, the goal's own line where there is one, a sentence or two, and its
// screens in order, each with one plain sentence.
const CHAPTERS = [
  { id: 'sign-up', title: 'Sign up and pay', goal: GOAL.signup,
    text: 'The client chooses a plan, enters a card and pays the setup fee. The monthly fee starts the day the site goes live, or after 45 days at the latest.',
    screens: [
      ['01-plans.png', 'The client picks a plan; Fennick & Rye takes the Team plan for four people. The prices are working figures, not final, and "Most firms choose this" is the page\'s own wording: no firm has signed up yet.'],
      ['02-sign-up-form.png', 'They give the business\'s name and email address.'],
      ['03-payment-stand-in.png', 'They enter a card on the payment page, here the sign-up\'s own test stand-in for Stripe, so no real card is used and nothing is charged.'],
      ['04-paid.png', 'The setup fee is paid, on the test stand-in, and the account is open.'],
      ['05-welcome-mail.png', 'The welcome email with a one-time sign-in link (blurred here), read from the stand-in mailbox: nothing was mailed.'],
      ['06-account-not-started.png', 'The client\'s account page says where things stand: the work has not started yet.'],
      ['07-account-in-progress.png', 'Once the brief is open, the same page says the site is being made.'],
    ] },
  { id: 'brief', title: 'The brief: four people, pasted or by chat', goal: GOAL.brief,
    text: 'Each person answers alone, through their own assistant: they paste a brief they already have, or answer thirteen short questions in chat, or both. Nobody sees the others\' answers until all have handed in, so the loudest voice does not set the taste. No real assistant has run this chat yet: here the people\'s words and the assistant\'s are scripted, and every reply of the brief\'s server is real.',
    screens: [
      ['08-brief-sign-in.png', 'The owner connects their own assistant to the brief with the code the brief\'s mail gave them (blurred here).'],
      ['09-brief-consent.png', 'They allow it to take their part of the brief; the code of their own that the page shows is blurred here.'],
      ['11a-brief-chat-owner.png', 'In chat, the owner invites three colleagues and pastes the brief they had; the server keeps each value with the words it came from.'],
      ['11b-brief-chat-marketing.png', 'A colleague pastes their own brief, and the assistant goes through the open questions one at a time. It asks again about some the paste touched, such as who the site must win over, and the colleague answers in the paste\'s words; one they skip.'],
      ['10-logo-upload.png', 'For the logo, the owner gets a one-time upload page of their own.'],
      ['11-logo-received.png', 'The logo passes its check and goes into every design.'],
      ['11c-brief-board.png', 'When all four have handed in, matters of taste become rival design directions, and the owner settles the three points that need one answer.'],
    ] },
  { id: 'taste', title: 'Taste first: sample first screens', goal: null,
    text: 'Before any full site is built, everyone reacts to the same few first screens. Their likes and dislikes change the designs before they are made, which is where a site that is right on paper usually goes wrong.',
    screens: [
      ['12-samples-arrive.png', 'Each person gets the same four sample first screens, in two directions and with small changes of type and colour.'],
      ['13-samples-marked.png', 'The owner likes or dislikes each one and says why in a line.'],
      ['14-samples-everyone.png', 'With all four in, the round shows what they agree on: all liked the serif headings that echo the printed menu, so the light direction takes them.'],
    ] },
  { id: 'versions', title: 'Several versions, rounds of review, approval', goal: GOAL.versions,
    text: 'The brief and the reactions are built into whole sites, one for each direction. Everyone scores them on screen and marks what to change; the owner decides, and the next round is built from that. The Team plan lists four design directions; this brief\'s disagreements on taste made two, so two were built.',
    screens: [
      ['14a-version-d1.png', 'Version one: the light, calm direction the owner leaned to.'],
      ['14b-version-d2.png', 'Version two: the dark, bold direction the marketing lead asked for, from the same brief.'],
      ['15-r1-arrive.png', 'Round one: each person opens both versions on their own review screen.'],
      ['16-r1-mark-a-part.png', 'Anyone can mark a part of a page and say what to change: here the owner asks for the booking band higher up.'],
      ['17-r1-scored.png', 'Each person scores each version and says what works and what does not.'],
      ['18-r1-look-closer-desktop.png', 'They can look closer at a desktop\'s width…'],
      ['19-r1-look-closer-phone.png', '…and at a phone\'s.'],
      ['20-r1-facts-to-confirm.png', 'A claim the owner said to check first, the Restaurant of the Year award, waits for their word before it can appear.'],
      ['21-r1-decide.png', 'The owner sees everyone\'s scores and requests, keeps the light version, and accepts or declines each request. Below, the screen already names the marketing lead\'s Instagram feed as something no site we build can have; the choice for it waits until approval.'],
      ['26-r2-arrive.png', 'Round two: the new version, with the old one beside it to compare. Two accepted changes are built in: room for more pictures, and the booking band one place higher. The request for a booking form that asks the day and time was noted, not built.'],
      ['27-r2-look-closer-phone.png', 'The new version at a phone\'s width. Its top is as in round one: the booking band moved up one place, lower down the page, and still comes after the list of what they offer, not before it as the owner asked.'],
      ['28-r2-approve.png', 'Before approving, the owner chooses what the site does in place of the Instagram feed, which no site we build can have: a link to their Instagram page in the footer of every page. Then they tick each must-have once seen on the pages, and confirm that each thing the brief bans, marked "Banned", is absent: online ordering and pop-ups. The approval\'s words say what they chose.'],
      ['29-r2-approved.png', 'Approved: this version goes live. The choice goes to the team as work to do: add the Instagram link.'],
    ] },
  { id: 'live', title: 'Going live', goal: null,
    text: 'The approved version is built and put live. In this run the build is real and the host is a stand-in for Cloudflare that runs on this machine, so nothing was deployed.',
    screens: [
      ['50-account-live.png', 'The account page now says the site is running, and when the next payment is due.'],
      ['30-live-home.png', 'The live home page, as the stand-in serves it.'],
      ['31-live-menu.png', 'The live menu page, with the allergen notes.'],
      ['32-live-phone.png', 'The home page on a phone.'],
      ['33-build-output.png', 'What the build made, read back from the live address, and its scores beside provalytics.com, read live on 7 December 2026, every page.'],
    ] },
  { id: 'articles', title: 'An expert article arrives', goal: null,
    text: 'Articles written for the business\'s own experts are to arrive from Yomli. Nothing on Yomli\'s side sends them yet: here a script on this machine handed one in, in the form Yomli is to use. From there the site took it on its own: built, checked and published with nobody running a command, the same way as any change.',
    screens: [
      ['34-article-live.png', 'An invented article for the head baker, handed in by the script, is live on the site with its questions and answers.'],
      ['35-journal.png', 'It joins the journal under a new Bread topic.'],
      ['36-receipt.png', 'The site tells the sender, here the script, that the article went live.'],
    ] },
  { id: 'conversation', title: 'Running the site by conversation', goal: GOAL.mcp,
    text: 'The owner adds the site to their own assistant once. After that a change is a sentence: the assistant works in a draft, shows a preview, and publishes only on the owner\'s word. So far one real assistant, Claude Code, has run site control, on one machine; ChatGPT and Gemini are untried, and site control is not hosted yet. The conversation here is scripted, and every reply of site control is real.',
    screens: [
      ['37-connect-email.png', 'To connect, the owner signs in with their email address…'],
      ['38-connect-code.png', '…types the code mailed to them (blurred here)…'],
      ['39-connect-allow.png', '…and chooses what the assistant may do on their one site.'],
      ['45-conversation-photo.png', '"Swap that photo": the owner asks in chat for a new photo on the bakery page, and the assistant sends a one-time link for it. The page had no photo, so here one is added rather than swapped.'],
      ['40-upload-page.png', 'The link opens an upload page on the owner\'s phone.'],
      ['41-upload-received.png', 'The photo arrives; a drawn picture stands in for the owner\'s own here.'],
      ['42-preview-photo.png', 'The assistant shows the preview before anything goes live.'],
      ['43-live-photo.png', 'On the owner\'s yes, the bakery page is live with the photo.'],
      ['46-conversation-post.png', '"Write up this blog idea and post it today": the assistant writes the post from what the owner said, previews it and posts it on the owner\'s word.'],
      ['44-post-live.png', 'The post, live on the journal the same day.'],
    ] },
];

const NOTES = [
  'Everything here is invented: Fennick & Rye, its town, its people and every word on the site. No real customer\'s material is used.',
  'Most screens are screenshots of the real pieces running on one machine, in Chromium. Nothing was published, deployed, charged or sent. Seven screens are pages I drew to make real output readable, and each says so at its top: the three views of the brief by chat, the two conversations with site control, the build\'s files and the article receipt. Every word of server output in them is copied from the run.',
  'Payment: the sign-up\'s own stand-in for Stripe\'s test mode took the place of Stripe; there are no Stripe keys here and no card was used. The real Stripe page is not shown for that reason.',
  'Cloudflare\'s local runtime was not used. The sign-up, the brief and the review ran in Node with the same stand-ins their tests use (a local database in place of Cloudflare\'s), and going live used the publisher\'s stand-in for Cloudflare.',
  'The assistants: neither the brief nor site control has a chat screen of its own; the client uses their own assistant. The two conversations shown are drawn from real tool calls and the server\'s real replies, while the people\'s words and the assistant\'s are a script. No model was called. No real assistant has run the brief chat yet; site control has been run by one, Claude Code, on one machine, with ChatGPT and Gemini untried and nothing hosted yet.',
  'The prices on the plans page are working figures, not final.',
  'The expert article was handed in by a script on this machine: nothing on Yomli\'s side sends articles yet.',
  'The marketing lead\'s "our Instagram feed on the home page" is something no site built here can have. It stays in the brief in their words; at approval the owner chose a link to their Instagram page in its place, and that link is handed to the team to add. It is not on the live pages shown here: nothing adds it by itself, and the invented business gave no Instagram address.',
  'The home page\'s large picture space stays empty: the client sent no photos, and an assistant cannot yet put a photo there (it can add one to a page\'s text, as shown on the bakery page).',
  'The expert-article settings, naming the head baker as the site\'s expert, were written into the site by hand; no screen or tool sets them yet.',
  'The dark version shows the logo\'s dark lettering on a dark header, where it is hard to read; the logo has no light version.',
];

const all = readJson(path.join(OUT, 'shots.json'));
// The record beside the page keeps no address that carries a key (lib.js, cleanUrl).
for (const e of Object.values(all)) e.url = cleanUrl(e.url || '');
fs.writeFileSync(path.join(OUT, 'shots.json'), `${JSON.stringify(all, null, 2)}\n`);
const missing = CHAPTERS.flatMap((c) => c.screens.map(([f]) => f)).filter((f) => !fs.existsSync(path.join(SHOTS, f)));
if (missing.length) throw new Error(`missing pictures: ${missing.join(', ')}`);
const unused = Object.keys(all).filter((f) => !CHAPTERS.some((c) => c.screens.some(([s]) => s === f)));
if (unused.length) console.log(`  not on the page: ${unused.join(', ')}`);

let n = 0;
const order = CHAPTERS.flatMap((c) => c.screens.map(([f]) => f));
const body = CHAPTERS.map((c) => `<section class="chapter" id="${c.id}"><h2>${esc(c.title)}</h2>${c.goal ? `<blockquote>${esc(c.goal)}</blockquote>` : ''}<p class="lead">${esc(c.text)}</p>
${c.screens.map(([f, line]) => { n += 1; const next = order[n]; return `<figure class="screen" id="s${n}"><div class="num">${n} of ${order.length}</div><div class="frame"><img src="shots/${f}" alt="${esc(line)}" loading="lazy"></div><figcaption>${esc(line)}</figcaption>${next ? `<a class="next" href="#s${n + 1}">Next screen ↓</a>` : ''}</figure>`; }).join('\n')}</section>`).join('\n');

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>One client's whole journey: Fennick &amp; Rye</title>
<style>
:root{--ink:#1f2328;--muted:#5d6670;--line:#dfe3e8;--accent:#7a4a24;--bg:#f6f4f0}
*{box-sizing:border-box}body{margin:0;font:17px/1.55 Georgia,"Times New Roman",serif;color:var(--ink);background:var(--bg)}
.sans,nav,figcaption,.num,.next,.notes,blockquote{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{background:#2b2420;color:#f6efe6;padding:56px 24px 44px}header .in{max-width:980px;margin:0 auto}
header h1{font-size:40px;line-height:1.15;margin:0 0 14px;font-weight:600}header p{max-width:760px;margin:0 0 12px;color:#e2d6c8}
header .points{display:grid;grid-template-columns:repeat(2,1fr);gap:14px;margin-top:22px}
header .points div{background:#3a312b;border-radius:10px;padding:14px 16px;font-size:16px}header .points b{display:block;color:#fff;margin-bottom:4px;font-family:system-ui,sans-serif}
nav{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid var(--line);font-size:14px}
nav .in{max-width:980px;margin:0 auto;padding:10px 24px;display:flex;flex-wrap:wrap;gap:6px 18px}nav a{color:var(--ink);text-decoration:none}nav a:hover{color:var(--accent)}
main{max-width:980px;margin:0 auto;padding:10px 24px 60px}
.chapter{padding-top:34px}.chapter h2{font-size:30px;margin:0 0 10px}
blockquote{margin:0 0 14px;padding:10px 16px;border-left:4px solid var(--accent);background:#fff;font-size:15.5px;color:#3d3328}
.lead{color:#333;max-width:820px}
.screen{margin:26px 0 34px;padding:0}.num{font-size:12px;color:var(--muted);margin-bottom:6px;letter-spacing:.03em}
.frame{background:#fff;border:1px solid var(--line);border-radius:10px;max-height:78vh;overflow:auto;box-shadow:0 6px 22px rgba(40,30,20,.08)}
.frame img{display:block;width:100%;height:auto}
figcaption{font-size:16px;margin:10px 2px 4px}.next{font-size:13px;color:var(--accent);text-decoration:none}
.notes{background:#fff;border:1px solid var(--line);border-radius:10px;padding:18px 22px;margin-top:40px;font-size:15px}.notes h2{font-size:20px;margin:0 0 8px}.notes li{margin:6px 0}
.keys{font-size:13px;color:var(--muted)}
@media (max-width:700px){header h1{font-size:30px}header .points{grid-template-columns:1fr}}
</style></head><body>
<header><div class="in">
<p class="sans" style="text-transform:uppercase;letter-spacing:.08em;font-size:13px;color:#cdbba5">A walk-through, screen by screen</p>
<h1>One client's whole journey, from sign-up to a site they run by talking to it</h1>
<p>Fennick &amp; Rye is an invented restaurant and bakery with four people who want different things from their website. This page follows them through every step. Most screens are screenshots of the real software running on one machine; seven are pages drawn from its real output, each labelled at its top.</p>
<blockquote style="background:#3a312b;color:#f6efe6;border-color:#d9a35f">${esc(GOAL.lesson)}</blockquote>
<div class="points">
<div><b>Their taste, captured before anything is built</b>Each person gives their brief alone, then reacts to sample first screens. Disagreements become rival designs to choose between, not a compromise nobody likes.</div>
<div><b>Expert articles that go live on their own</b>Once an article for one of the business's experts reaches the site, it goes live with nobody running a command. Yomli's side, which is to send them, is not built yet.</div>
</div>
<p class="keys sans" style="margin-top:18px;color:#cdbba5">Press → or j for the next screen, ← or k for the one before.</p>
</div></header>
<nav><div class="in">${CHAPTERS.map((c) => `<a href="#${c.id}">${esc(c.title)}</a>`).join('')}<a href="#notes">How this was made</a></div></nav>
<main>
${body}
<section class="notes" id="notes"><h2>How this was made, and what it showed</h2><ul>${NOTES.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>
</main>
<script>
// Arrow keys step from screen to screen. Nothing here reaches the network.
(function(){var s=[].slice.call(document.querySelectorAll('.screen'));function at(){var y=window.scrollY+80,i=0;s.forEach(function(e,k){if(e.offsetTop<=y)i=k});return i}
document.addEventListener('keydown',function(e){if(e.target.closest&&e.target.closest('input,textarea'))return;var i=at();
if(e.key==='ArrowRight'||e.key==='j'){if(i+1<s.length)s[i+1].scrollIntoView({block:'start'});e.preventDefault()}
if(e.key==='ArrowLeft'||e.key==='k'){if(i>0)s[i-1].scrollIntoView({block:'start'});e.preventDefault()}});})();
</script>
</body></html>
`;
fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log(`  page: ${order.length} screens in ${CHAPTERS.length} chapters`);
