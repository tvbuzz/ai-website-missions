// Where intakes are kept: one JSON file for each intake, and one file of invite codes. A code
// is kept only as its SHA-256 digest, so the files never hold a code that works.
//
// Writes go to a new file that then takes the old one's name, so a crash leaves the old file or
// the new one, never half of one. Within one process, work on one intake is done in turn.
// An intake's file has a size limit: an intake that would grow past it is refused, and nothing
// of that request is stored.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAX_INTAKE_BYTES = 2 * 1024 * 1024;
export const MAX_PEOPLE = 8;
const ID = /^[a-z0-9][a-z0-9-]{2,60}$/;

export class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export const digest = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');
export const newCode = () => `bc_${crypto.randomBytes(24).toString('base64url')}`;

export function openStore(dir) {
  fs.mkdirSync(path.join(dir, 'intakes'), { recursive: true, mode: 0o700 });
  const codesFile = path.join(dir, 'codes.json');
  const signinFile = path.join(dir, 'signin.json');
  const linksFile = path.join(dir, 'logo-links.json');
  const file = (id) => {
    if (!ID.test(id)) throw new StoreError('bad_id', 'Not an intake id');
    return path.join(dir, 'intakes', `${id}.json`);
  };
  const write = (f, data) => {
    const text = JSON.stringify(data, null, 1);
    if (f !== codesFile && f !== signinFile && f !== linksFile && Buffer.byteLength(text) > MAX_INTAKE_BYTES) throw new StoreError('too_large', 'This intake has grown past what it may hold. Nothing of that request was stored.');
    const tmp = `${f}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, f);
  };
  const readCodes = () => (fs.existsSync(codesFile) ? JSON.parse(fs.readFileSync(codesFile, 'utf8')) : {});
  const readLinks = () => (fs.existsSync(linksFile) ? JSON.parse(fs.readFileSync(linksFile, 'utf8')) : {});
  const queues = new Map();

  return {
    dir,
    exists: (id) => fs.existsSync(file(id)),
    read(id) {
      const f = file(id);
      if (!fs.existsSync(f)) throw new StoreError('no_intake', 'There is no such intake');
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    },
    create(intake) {
      const f = file(intake.id);
      if (fs.existsSync(f)) throw new StoreError('exists', 'An intake with that id exists already');
      write(f, intake);
    },
    // Read, change and write one intake, one change at a time. The change may throw: then
    // nothing is written.
    update(id, change) {
      const prev = queues.get(id) || Promise.resolve();
      const run = prev.catch(() => {}).then(async () => {
        const intake = this.read(id);
        const result = await change(intake);
        write(file(id), intake);
        return result;
      });
      queues.set(id, run.finally(() => { if (queues.get(id) === run) queues.delete(id); }).catch(() => {}));
      return run;
    },
    // Codes: the digest names the intake and the person. An invitation works once, at the
    // sign-in page: there it is spent, and swapped for a code of the person's own (makeCode),
    // which replaces any earlier one of theirs. A spent invitation is remembered as spent, so
    // that the page can say so. No code is ever taken as a token: assistants sign in.
    addCode(code, grant) {
      const codes = readCodes();
      codes[digest(code)] = { intake: grant.intake, person: grant.person, kind: 'invitation' };
      write(codesFile, codes);
    },
    takeCode(code, makeCode) {
      if (typeof code !== 'string' || code.length > 100 || !/^bc_[A-Za-z0-9_-]{20,64}$/.test(code)) return {};
      const codes = readCodes();
      const d = digest(code);
      const hit = codes[d];
      if (!hit) return {};
      if (hit.kind === 'spent') return { spent: true };
      const grant = { intake: hit.intake, person: hit.person };
      if (hit.kind === 'personal') return { grant };
      const own = makeCode();
      for (const [k, g] of Object.entries(codes)) if (g.kind === 'personal' && g.intake === hit.intake && g.person === hit.person) delete codes[k];
      codes[d] = { ...grant, kind: 'spent' };
      codes[digest(own)] = { ...grant, kind: 'personal' };
      write(codesFile, codes);
      return { grant, own };
    },
    withdraw(intakeId, personId) {
      const codes = readCodes();
      for (const [k, g] of Object.entries(codes)) if (g.intake === intakeId && g.person === personId) delete codes[k];
      write(codesFile, codes);
    },
    // A person's logo: one file each, beside the intake, never inside its JSON (a picture
    // would crowd out the answers). A new one replaces theirs. The name is made here, from
    // ids this store checked and an ending the logo check gave, never from what was sent.
    saveLogo(intakeId, personId, ext, bytes) {
      file(intakeId);
      if (!/^s[0-9]{1,2}$/.test(personId) || !['svg', 'png', 'jpg', 'webp'].includes(ext)) throw new StoreError('bad_id', 'Not a logo of this intake');
      const folder = path.join(dir, 'logos', intakeId);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      for (const f of fs.readdirSync(folder)) if (f.startsWith(`${personId}.`)) fs.rmSync(path.join(folder, f));
      const name = `${personId}.${ext}`;
      const tmp = path.join(folder, `${name}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      fs.writeFileSync(tmp, bytes, { mode: 0o600 });
      fs.renameSync(tmp, path.join(folder, name));
      return name;
    },
    logoPath(intakeId, name) {
      file(intakeId);
      if (!/^s[0-9]{1,2}\.(svg|png|jpg|webp)$/.test(String(name))) throw new StoreError('bad_id', 'Not a logo of this intake');
      return path.join(dir, 'logos', intakeId, name);
    },
    // Upload links for a logo: kept as digests, each naming one person of one intake, until it
    // is used or its time is up.
    addLogoLink(code, grant, expires) {
      const links = readLinks();
      const now = Date.now();
      for (const [k, v] of Object.entries(links)) if (v.expires < now) delete links[k];
      links[digest(code)] = { intake: grant.intake, person: grant.person, expires };
      write(linksFile, links);
    },
    logoLink(code, now = Date.now()) {
      if (typeof code !== 'string' || !/^lg_[A-Za-z0-9_-]{20,64}$/.test(code)) return null;
      const hit = readLinks()[digest(code)];
      return hit && hit.expires >= now ? { intake: hit.intake, person: hit.person, expires: hit.expires } : null;
    },
    spendLogoLink(code) {
      const links = readLinks();
      delete links[digest(code)];
      write(linksFile, links);
    },
    // The sign-in records (signin.js): one document, changed in one step with no wait between
    // the read and the write. Tokens and codes in it are digests only.
    signin(change) {
      const state = fs.existsSync(signinFile) ? JSON.parse(fs.readFileSync(signinFile, 'utf8')) : {};
      // Written whatever happens: a refusal may have cut a grant off on its way out.
      try { return change(state); } finally { write(signinFile, state); }
    },
  };
}
