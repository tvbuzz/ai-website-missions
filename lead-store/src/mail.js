// Sending email goes through ONE small interface, and nothing else in the store knows how
// mail leaves:
//
//   mailer.send(message) -> Promise<{ id }>
//
//   message = {
//     from:     the sender's address, one we may send from
//     fromName: optional: the name shown beside it
//     to:       one recipient's address
//     replyTo:  optional: where an answer goes
//     subject:  one line
//     text:     the body, plain text. There is no HTML body: a visitor's words are never markup
//     key:      a name for this one mail that stays the same when it is tried again, for a
//               provider that can refuse a second copy
//   }
//
// A mailer throws a MailError when it could not send. `temporary: true` means that trying
// again later may work (the provider is down, a limit was hit); false means it never will
// (the address is refused, the sender is not allowed).
//
// No provider is built here. Choosing one and signing up are the owner's. An adapter for a
// provider is one function of this shape, about twenty lines; see the read-me.
import { isEmail } from './util.js';

export class MailError extends Error {
  constructor(message, { temporary = true, code = '' } = {}) {
    super(message);
    this.name = 'MailError';
    this.temporary = temporary;
    this.code = code;
  }
}

const oneLineOnly = (v) => typeof v === 'string' && v.length > 0 && !/[\r\n\u0000]/.test(v);

// Refuses a message that could not be a mail, or that could smuggle a second header in.
// A fault here is ours, not the provider's, and trying again would not mend it.
export function checkMessage(m) {
  const bad = (why) => { throw new MailError(`not a mail: ${why}`, { temporary: false, code: 'bad_message' }); };
  if (!m || typeof m !== 'object') bad('no message');
  if (!isEmail(m.from)) bad('the sender is not an address');
  if (!isEmail(m.to)) bad('the recipient is not an address');
  if (m.replyTo !== undefined && m.replyTo !== '' && !isEmail(m.replyTo)) bad('the reply address is not an address');
  if (m.fromName !== undefined && m.fromName !== '' && (!oneLineOnly(m.fromName) || /[<>"]/.test(m.fromName) || m.fromName.length > 100)) bad('the sender\'s name is not one plain line');
  if (!oneLineOnly(m.subject) || m.subject.length > 200) bad('the subject is not one line of at most 200 characters');
  if (typeof m.text !== 'string' || !m.text || m.text.length > 20000) bad('the text is missing or too long');
  return m;
}

// The stand-in that the tests read: it keeps each mail in a list and sends nothing anywhere.
export function memoryMailer() {
  const sent = [];
  const failures = [];
  let count = 0;
  return {
    sent,
    // The next n sends fail, as a provider that is down (temporary) or that refuses (not).
    failNext(n = 1, { temporary = true, message = 'the stand-in was told to fail' } = {}) {
      for (let i = 0; i < n; i += 1) failures.push({ temporary, message });
    },
    async send(message) {
      checkMessage(message);
      const failure = failures.shift();
      if (failure) throw new MailError(failure.message, { temporary: failure.temporary, code: 'stand_in' });
      count += 1;
      sent.push({ ...message });
      return { id: `stand-in-${count}` };
    },
  };
}

// The same stand-in, reached from inside Cloudflare's local runtime: the store's Worker has
// a service binding MAIL_STANDIN, and the test on the other side of it keeps what arrives.
// It exists for the trials only. A deployed store has no such binding, and then no mailer.
export function standInMailer(binding) {
  return {
    async send(message) {
      checkMessage(message);
      let res;
      try {
        res = await binding.fetch('https://mail-standin/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
      } catch (e) {
        throw new MailError(`the stand-in could not be reached: ${e?.message || e}`, { temporary: true, code: 'unreachable' });
      }
      if (!res.ok) throw new MailError(`the stand-in answered ${res.status}`, { temporary: res.status >= 500 || res.status === 429, code: `http_${res.status}` });
      const body = await res.json().catch(() => ({}));
      return { id: String(body.id || '') };
    },
  };
}

// Which mailer a deployed store has. Today: the stand-in where its binding exists, else none.
// With none, each mail waits in the store and is tried again, so that nothing is lost
// between going live and choosing a provider. An adapter for the chosen provider goes here.
export function mailerFromEnv(env) {
  if (env?.MAIL_STANDIN && typeof env.MAIL_STANDIN.fetch === 'function') return standInMailer(env.MAIL_STANDIN);
  return null;
}
