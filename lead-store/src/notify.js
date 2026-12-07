// The two mails the store writes. Both are plain text.
//
// A visitor's entry is hostile text until shown otherwise, so:
//   - nothing a visitor typed goes into a header. The subject is ours; the visitor's
//     address is used as Reply-To only after it passed as an address, on one line;
//   - the notice shows the visitor's words as text, under a line that says whose they are;
//   - what the visitor's browser sent along is theirs too, though nobody typed it: the page,
//     the campaign tags, and an offer's key. A form can be posted with any of them made up.
//     Each stands on a marked line, under a line that says so, and never among our own;
//   - an offer is named in our words only if the site has it, and then by the site's own
//     title for it. A key the site does not have is shown as the sender's, marked;
//   - the mail to the visitor holds nothing that the sender of the form typed. Anyone can
//     type anyone's address into a form, so that mail must not be a way to send a stranger
//     words of one's own choosing.
//
// The wording below is a plain default. A client's own wording, and what a privacy page
// says about these mails, are the owner's and the client's.

const day = (isoTime) => isoTime.slice(0, 10);

// A visitor's text as the notice shows it. It is the visitor's, so it stands on lines that
// carry the mark, and three things are done to it so that as little of it as we can help
// comes to stand at the start of a line without one:
//   - a run of blanks is drawn together to one plain space, and every blank is shown as a
//     plain space: the spaces of other widths, tabs, the letters that show as nothing (the
//     braille blank, the Hangul fillers), and the unseen marks that stand among them. Eighty
//     of them in a name or a tag would push what follows onto a new line of the screen, where
//     it could read "Asked for: …". The list is of the blanks we know, not of all there are;
//   - the marks that turn the direction of a line around are taken out (the store's own
//     cleaning takes the others), since a line that begins with one can show its ">" at the
//     far end;
//   - a line is folded by us at a space, each part with the mark, before a mail program
//     folds it without one. A word with no space in it, such as a link, stays whole up to
//     LONGEST letters, so that it can still be followed.
// What this cannot do: a screen narrower than WIDTH folds our lines once more, and the part
// it carries over has no mark. Plain text has no way to stop that, so the last lines of the
// notice say in words what the marked lines are. The same holds for letters twice as wide
// (Chinese, Japanese or Korean writing, full-width forms): WIDTH counts letters, not the
// room they take, and such writing has no spaces to fold at.
//
// The text is any visitor's, so the time all this takes must grow with its length and no
// faster, whatever it holds: a timed run sends forty notices and has little time for them
// (see the read-me). Two rules keep it so:
//   - a pattern never reads the same letters again from the letter after. Each one below
//     either is one set of letters, repeated, with nothing after it, so that it cannot fail
//     once it has begun; or it may begin in one place only, the first letter of its run or
//     of its line, which the look behind it says. One pattern for "unseen marks, then a
//     blank, then more of both" broke this: on a text of unseen marks with no blank among
//     them it read the rest of the text again from every letter;
//   - the folding looks for a space only within the part it is cutting, never on to the end
//     of the text or back to its start.
// And the work is left to the patterns, with no step of our own for each letter or each
// line: only a line longer than WIDTH is folded by hand.
const TURNING = /[\u200e\u200f\u061c]+/g;
// Every blank we know but the plain space and the line break, and any run of them.
const ODD_BLANKS = /(?:[^\S\n ]|[\u2800\u3164\u115f\u1160\uffa0])+/g;
// A space, and the spaces and unseen marks after it: one gap, shown as one space.
const GAP = / [ \p{Cf}]+/gu;
// The unseen marks before a space belong to the gap too. A run of them is looked at once,
// from its first mark; unseen marks with no blank beside them take no room and stay.
const BEFORE_GAP = /(?<!\p{Cf})\p{Cf}+ /gu;
const shown = (v) => String(v).replace(TURNING, '').replace(ODD_BLANKS, ' ').replace(GAP, ' ').replace(BEFORE_GAP, ' ');
const WIDTH = 72;
const LONGEST = 200;
const SPACE = 32;
const firstHalf = (code) => code >= 0xd800 && code <= 0xdbff;
// One line, folded: its parts with a line break between them.
function folded(line, room = WIDTH, later = WIDTH) {
  const end = line.length;
  let parts = '';
  let at = 0;
  while (end - at > room) {
    // The last space the part has room for, but not one the part would begin with.
    let cut = line.slice(at + 1, at + room + 1).lastIndexOf(' ');
    if (cut !== -1) cut += at + 1;
    else {
      // No space to fold at: the word stays whole, up to the longest we let stand.
      const far = Math.min(end, at + LONGEST);
      const next = line.slice(at + room + 1, far).indexOf(' ');
      cut = next === -1 ? far : at + room + 1 + next;
      // Never between the two halves of one character.
      if (cut < end && firstHalf(line.charCodeAt(cut - 1))) cut -= 1;
      if (cut >= end) break;
    }
    parts += `${line.slice(at, cut)}\n`;
    at = cut;
    while (at < end && line.charCodeAt(at) === SPACE) at += 1;
    room = later;
  }
  return parts + line.slice(at);
}
// A whole line that is longer than WIDTH: it begins at the start of the text or after a
// line break, and nowhere else.
const LONG_LINE = new RegExp(`(?<![^\\n])[^\\n]{${WIDTH + 1},}`, 'g');
const foldedLine = (line) => folded(line);
const BREAK = /\n/g;
const MARK = '\n> ';
// The lines of a visitor's text, each with the mark. A label of ours may stand before the
// first of them, inside the mark: the line is the visitor's all the same. Under a label, every
// further line stands in, under the label's words, so that no line of the visitor's can
// begin where a label of ours begins: a long name folded at "Email: someone else's address"
// would otherwise read as the line that gives the address. A label longer than the column the
// short ones share has its further lines stand in by that column only.
const COLUMN = 'Campaign:  '.length;
function marked(text, label = '') {
  const s = shown(text);
  if (label) {
    const pad = Math.min(label.length, COLUMN);
    const under = `\n> ${' '.repeat(pad)}`;
    const lines = s.split('\n').map((line, i) => folded(line, Math.max(1, WIDTH - (i ? pad : label.length)), WIDTH - pad));
    return `> ${label}${lines.join('\n').replace(BREAK, under)}`;
  }
  const firstBreak = s.indexOf('\n');
  const first = folded(firstBreak === -1 ? s : s.slice(0, firstBreak), Math.max(1, WIDTH - label.length));
  const rest = firstBreak === -1 ? '' : s.slice(firstBreak).replace(LONG_LINE, foldedLine);
  return `> ${label}${first.replace(BREAK, MARK)}${rest.replace(BREAK, MARK)}`;
}

export function noticeMessage({ site, lead, to, from }) {
  const own = (key) => Object.hasOwn(site.offers, key);
  const offers = lead.offers.filter(own).map((key) => site.offers[key]?.title || key);
  // Not the site's: what the store set apart when the lead came in, and what the site has
  // dropped from its offers since.
  const unlisted = [...new Set([...(lead.offers_unlisted || []), ...lead.offers.filter((key) => !own(key))])];
  const campaign = Object.entries(lead.campaign).map(([k, v]) => `${k}=${v}`).join(', ');
  const lines = [
    `A new enquiry came in on ${site.name}.`,
    '',
    // The name is the visitor's own text among our lines, so it carries the mark too.
    marked(lead.name, 'Name:      '),
    // So is the address. It passed as an address, and can still hold letters that show as
    // nothing and words that read as ours: it is marked and shown like the rest.
    marked(lead.email, 'Email:     '),
    ...(offers.length ? [`Asked for: ${offers.join('; ')}`] : []),
    ...(lead.returning_visitor ? ['Returning: this browser has sent a form on the site before'] : []),
    `Received:  ${lead.received_at}`,
    '',
    'Sent along by the visitor\'s browser:',
    // Each of these is marked like the message: a form can be posted with any of them made up.
    marked(`${site.origin}${lead.page}`, 'Page:      '),
    ...(campaign ? [marked(campaign, 'Campaign:  ')] : []),
    // Where the visit began, and the site whose link led there: kept only where the site's rules
    // let the browser send them (sources.js).
    ...(lead.landing ? [marked(`${site.origin}${lead.landing}`, 'Landed on: ')] : []),
    ...(lead.referrer ? [marked(lead.referrer, 'Came from: ')] : []),
    // Our words for the form function's own: no visitor's text.
    ...(lead.source_basis === 'withheld' ? ['Source:    not recorded: the visitor did not agree to it, or their browser asks sites not to'] : []),
    ...(unlisted.length ? [marked(unlisted.join(', '), 'Named as an offer, and not one of this site\'s: ')] : []),
    '',
    'Message:',
    // Each line of the visitor's words is marked, so that none of them can pass for a line of ours.
    lead.message ? marked(lead.message) : '(none)',
    '',
    '--',
    'The name, the address and the message were typed into the form by a visitor. Every line marked ">" came from the visitor or the visitor\'s browser and is shown as it came, but for blanks drawn together and long lines folded: we did not write it and have not checked it. Take care with any link in them. On a narrow screen a long marked line can run on into a line without a mark: that line is the visitor\'s too.',
    'Reply to this mail to answer the visitor.',
    `This enquiry is kept until ${day(lead.expires_at)} and is then deleted. Reference: ${lead.id}`,
  ];
  return {
    from,
    fromName: site.name,
    to,
    replyTo: lead.email,
    subject: `New enquiry from your website: ${site.name}`,
    text: lines.join('\n'),
    key: `notice/${site.id}/${lead.id}/${to}`,
  };
}

export function downloadMessage({ site, lead, offerKey, from }) {
  const offer = site.offers[offerKey];
  const lines = [
    `You asked for "${offer.title}" on ${site.origin}.`,
    '',
    'Here it is:',
    offer.download_url,
    '',
    '--',
    `This mail was sent once, because this address was entered in the form on ${site.origin}. If that was not you, you can ignore it.`,
  ];
  return {
    from,
    fromName: site.name,
    to: lead.email,
    subject: `Your download from ${site.name}`,
    text: lines.join('\n'),
    key: `download/${site.id}/${lead.id}/${offerKey}`,
  };
}
