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
    `Name:      ${lead.name}`,
    `Email:     ${lead.email}`,
    ...(offers.length ? [`Asked for: ${offers.join('; ')}`] : []),
    ...(lead.returning_visitor ? ['Returning: this browser has sent a form on the site before'] : []),
    `Received:  ${lead.received_at}`,
    '',
    'Sent along by the visitor\'s browser:',
    // Each of these is marked like the message: a form can be posted with any of them made up.
    `> Page:      ${site.origin}${lead.page}`,
    ...(campaign ? [`> Campaign:  ${campaign}`] : []),
    ...(unlisted.length ? [`> Named as an offer, and not one of this site's: ${unlisted.join(', ')}`] : []),
    '',
    'Message:',
    // Each line of the visitor's words is marked, so that none of them can pass for a line of ours.
    ...(lead.message ? lead.message.split('\n').map((line) => `> ${line}`) : ['(none)']),
    '',
    '--',
    'The name, the address and the message were typed into the form by a visitor. Every line marked ">" came from the visitor or the visitor\'s browser and is shown as it came: we did not write it and have not checked it. Take care with any link in them.',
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
