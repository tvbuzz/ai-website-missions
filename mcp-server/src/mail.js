// How a sign-in code reaches a client: a mailer is anything with
//
//   send({ to, subject, text }) -> a promise that holds when the mail is handed on
//
// Two stand-ins are here, and one way to a real mail service:
//   - memoryMailer(): keeps every mail in a list (the tests read the code there);
//   - folderMailer(dir): writes each mail as a text file into a folder, for a
//     run on one machine, where the studio reads the code and passes it on;
//   - httpMailer({ url, key, from }): sends each mail as one JSON request to a
//     mail service's sending address, with the service's key as a bearer token.
//     Which service, and the address mail comes from, are the owner's to choose:
//     sending mail costs money and goes to people. Its body is
//     { from, to, subject, text }, a shape several services take as it is; a
//     service that takes another needs a few lines here. None was tried.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function memoryMailer() {
  const sent = [];
  return {
    sent,
    async send(mail) { sent.push({ ...mail, at: new Date().toISOString() }); },
    // The eight digits of the newest mail to an address, as the client would read them.
    lastCode(to) { const m = [...sent].reverse().find((x) => x.to === to); return m ? /(\d{4}) (\d{4})/.exec(m.text)?.slice(1).join('') ?? null : null; },
  };
}

export function folderMailer(dir) {
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    dir: root,
    async send({ to, subject, text }) {
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.txt`;
      fs.writeFileSync(path.join(root, name), `To: ${to}\nSubject: ${subject}\n\n${text}\n`, { mode: 0o600 });
    },
  };
}

export function httpMailer({ url, key, from, fetch = globalThis.fetch, timeoutMs = 10000 }) {
  if (!/^https:\/\//.test(url || '') || !key || !from) throw new Error('httpMailer needs the service\'s https address, its key and the address mail comes from');
  return {
    async send({ to, subject, text }) {
      const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ from, to, subject, text }) });
      if (!res.ok) throw new Error(`The mail service answered ${res.status}`);
      await res.arrayBuffer().catch(() => {});
    },
  };
}
