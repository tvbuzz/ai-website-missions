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
// notice say in words what the marked lines are.
const TURNING = /[\u200e\u200f\u061c]/g;
const BLANKS = /\p{Cf}*(?:(?:[^\S\n]|[\u2800\u3164\u115f\u1160\uffa0])\p{Cf}*)+/gu;
const shown = (v) => String(v).replace(TURNING, '').replace(BLANKS, ' ');
const WIDTH = 72;
const LONGEST = 200;
function folded(line, first) {
  const parts = [];
  let width = Math.max(1, first);
  while (line.length > width) {
    let cut = line.lastIndexOf(' ', width);
    if (cut <= 0) {
      // No space to fold at: the word stays whole, up to the longest we let stand.
      const next = line.indexOf(' ', width);
      cut = Math.min(next === -1 ? line.length : next, LONGEST);
      // Never between the two halves of one character.
      if (cut < line.length && /[\ud800-\udbff]/.test(line[cut - 1])) cut -= 1;
      if (cut >= line.length) break;
    }
    parts.push(line.slice(0, cut));
    line = line.slice(cut).trimStart();
    width = WIDTH;
  }
  parts.push(line);
  return parts;
}
// The lines of a visitor's text, each with the mark. A label of ours may stand before the
// first of them, inside the mark: the line is the visitor's all the same.
function marked(text, label = '') {
  const out = [];
  shown(text).split('\n').forEach((line, i) => {
    const lead = i === 0 ? label : '';
    folded(line, WIDTH - lead.length).forEach((part, j) => out.push(`> ${j === 0 ? lead : ''}${part}`));
  });
  return out;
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
    ...marked(lead.name, 'Name:      '),
    `Email:     ${lead.email}`,
    ...(offers.length ? [`Asked for: ${offers.join('; ')}`] : []),
    ...(lead.returning_visitor ? ['Returning: this browser has sent a form on the site before'] : []),
    `Received:  ${lead.received_at}`,
    '',
    'Sent along by the visitor\'s browser:',
    // Each of these is marked like the message: a form can be posted with any of them made up.
    ...marked(`${site.origin}${lead.page}`, 'Page:      '),
    ...(campaign ? marked(campaign, 'Campaign:  ') : []),
    ...(unlisted.length ? marked(unlisted.join(', '), 'Named as an offer, and not one of this site\'s: ') : []),
    '',
    'Message:',
    // Each line of the visitor's words is marked, so that none of them can pass for a line of ours.
    ...(lead.message ? marked(lead.message) : ['(none)']),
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
