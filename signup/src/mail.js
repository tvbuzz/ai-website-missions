// Mail. Only a stand-in exists: it writes each mail to the `outbox` table and sends
// nothing. No email provider is chosen, and no real mail has ever left this module.
//
// A real mailer needs one function, `send({ to, subject, text })`, that throws when the
// provider refuses. Mail is plain text. No line of it comes from a stranger: the only
// values are the product's name, the client's own address and our own link.

export function standInMailer(db, now) {
  return {
    name: 'stand-in',
    async send({ to, subject, text }) {
      await db.prepare('INSERT INTO outbox (to_address, subject, body, created_at) VALUES (?, ?, ?, ?)').bind(to, subject, text, now()).run();
    },
  };
}

export function mailerFor(env, db, now) {
  if (env.MAILER === 'stand-in') return standInMailer(db, now);
  return null; // no real mailer is built
}

function minutes(settings) { return Math.round(settings.sign_in.link_valid_seconds / 60); }

export function welcomeMail(settings, account, link) {
  return {
    to: account.email,
    subject: `Your ${settings.product_name} account is ready`,
    text: [
      'Thank you. Your payment arrived and your account is open.',
      '',
      'Sign in with this link:',
      link,
      '',
      `The link works once, for ${minutes(settings)} minutes. After that, ask for a new one on the sign-in page.`,
      'There is no password. If you did not sign up, you can ignore this mail.',
    ].join('\n'),
  };
}

export function signInMail(settings, account, link) {
  return {
    to: account.email,
    subject: `Your sign-in link for ${settings.product_name}`,
    text: [
      'Sign in with this link:',
      link,
      '',
      `The link works once, for ${minutes(settings)} minutes.`,
      'If you did not ask for it, you can ignore this mail. Nobody can sign in without it.',
    ].join('\n'),
  };
}

// For the person on our side who looks at what the module would not decide alone. It
// names no client: each line is a kind of event and the number it goes by at Stripe or
// here. The full note is in the `attention` table.
export function attentionMail(settings, to, notes) {
  return {
    to,
    subject: `${settings.product_name}: ${notes.length === 1 ? 'one thing waits' : `${notes.length} things wait`} for a person`,
    text: [
      'Sign-up and payment has set these aside for a person. Nothing was refunded, cancelled or shut by itself.',
      '',
      ...notes.flatMap((note) => [`- ${note.what}`, `  ${note.kind}, ${note.ref}`, '']),
      'Each stays open until someone closes it.',
    ].join('\n'),
  };
}
