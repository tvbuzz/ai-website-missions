// The two mails the store writes. Both are plain text.
//
// A visitor's entry is hostile text until shown otherwise, so:
//   - nothing a visitor typed goes into a header. The subject is ours; the visitor's
//     address is used as Reply-To only after it passed as an address, on one line;
//   - the notice shows the visitor's words as text, under a line that says whose they are;
//   - the mail to the visitor holds nothing that the sender of the form typed. Anyone can
//     type anyone's address into a form, so that mail must not be a way to send a stranger
//     words of one's own choosing.
//
// The wording below is a plain default. A client's own wording, and what a privacy page
// says about these mails, are the owner's and the client's.

const day = (isoTime) => isoTime.slice(0, 10);

export function noticeMessage({ site, lead, to, from }) {
  const offers = lead.offers.map((key) => site.offers[key]?.title || key);
  const campaign = Object.entries(lead.campaign).map(([k, v]) => `${k}=${v}`).join(', ');
  const lines = [
    `A new enquiry came in on ${site.name}.`,
    '',
    `Name:      ${lead.name}`,
    `Email:     ${lead.email}`,
    ...(offers.length ? [`Asked for: ${offers.join('; ')}`] : []),
    `Page:      ${site.origin}${lead.page}`,
    ...(campaign ? [`Campaign:  ${campaign}`] : []),
    ...(lead.returning_visitor ? ['Returning: this browser has sent a form on the site before'] : []),
    `Received:  ${lead.received_at}`,
    '',
    'Message:',
    // Each line of the visitor's words is marked, so that none of them can pass for a line of ours.
    ...(lead.message ? lead.message.split('\n').map((line) => `> ${line}`) : ['(none)']),
    '',
    '--',
    'The name, the address and the message (the lines marked ">") were typed into the form by a visitor and are shown as typed. Take care with any link in them.',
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
