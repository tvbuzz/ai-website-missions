// Which Worker a site may touch.
//
// The key that a real run needs may be able to change every Worker on the
// account, so this is the fence between one site and all the others:
//
//   - A site's record names the Worker it created, the account, and the id
//     Cloudflare gave the Worker. The publisher works on that Worker and no
//     other. Settings that name another Worker or another account than the
//     record are refused before any call, and each run that calls Cloudflare
//     first looks whether the Worker of that name still has that id.
//   - Before a site's first version the publisher looks whether a Worker of
//     the settings' name is there. If none is, it creates one, with nothing
//     live. If one is, it stops: this site's record did not create it.
//   - The one way past that stop is the settings saying "adoptWorker": true,
//     in so many words. Then the Worker is taken up as the site's own, and an
//     address the settings ask for is switched on. Nothing is ever switched
//     off, and nothing is live until "make live" is run.
//
// Nothing here can tell whose a Worker is. It only refuses to guess.

import { CloudflareError } from './cloudflare-client.js';

const hasId = (worker) => typeof worker?.id === 'string' && worker.id !== '';
const noIdMessage = (name) =>
  `Cloudflare's answer for the Worker "${name}" carries no id. The publisher tells a site's Worker by its id, so it changed nothing.`;

const askedOf = (settings) => ({ previews: settings.previews, workersDev: settings.workersDev });

// The record's Worker against the settings. No call is made.
export function assertSameWorker(recorded, settings) {
  if (recorded.name === settings.workerName && recorded.accountId === settings.accountId) return;
  throw new Error(
    `The record of site "${settings.site}" belongs to the Worker "${recorded.name}" on account ${recorded.accountId ?? '(none recorded)'}, ` +
      `and the settings now name the Worker "${settings.workerName}" on account ${settings.accountId}. ` +
      'The publisher does not move a record to another Worker, so nothing was sent. ' +
      'Put the settings back, or publish the other Worker as a site of its own, with its own "site" id.',
  );
}

function takenMessage(name, earlier) {
  if (earlier) {
    return (
      `A Worker named "${name}" is on this Cloudflare account, and this site's record cannot show that it created it: ` +
      `a run at ${earlier.at} asked Cloudflare to create one and never got the answer. The publisher left it alone, and nothing was changed. ` +
      'Look at it in the Cloudflare dashboard. If it is new and empty, it is that run\'s: say so in the settings with "adoptWorker": true. ' +
      'If it is not, give this site another "workerName".'
    );
  }
  return (
    `A Worker named "${name}" is already on this Cloudflare account, and this site's record did not create it. ` +
    'The publisher left it alone, and nothing was changed. ' +
    'If it belongs to something else, give this site another "workerName". ' +
    'If it is meant for this site, say so in the settings with "adoptWorker": true.'
  );
}

// Before a site's first version. earlier: what the record noted before an
// earlier try to create the Worker, if that try never got its answer.
// beforeCreate runs just before the creating call, so that the record can
// note the try.
export async function firstWorker({ client, settings, earlier = null, beforeCreate = async () => {} }) {
  const name = settings.workerName;
  const asked = askedOf(settings);
  const existing = await client.getWorker(name);
  if (existing) {
    if (settings.adoptWorker !== true) throw new Error(takenMessage(name, earlier));
    if (!hasId(existing)) throw new CloudflareError(noIdMessage(name), { step: 'look up the Worker' });
    const now = await client.switchOnAddresses(name, existing, asked);
    return { created: false, adopted: true, id: existing.id, previews: now.previews, workersDev: now.workersDev, workersDevUrl: now.workersDevUrl };
  }
  if (settings.adoptWorker === true) {
    throw new Error(
      `The settings say to adopt a Worker named "${name}" ("adoptWorker": true), and this Cloudflare account has none of that name. Nothing was created. ` +
        'Create the Worker first, or take "adoptWorker" out of the settings to let the publisher create it.',
    );
  }
  await beforeCreate();
  const made = await client.createWorker(name, asked);
  if (!hasId(made)) {
    throw new CloudflareError(
      `Cloudflare created the Worker "${name}", and its answer carries no id. The publisher tells a site's Worker by its id, so it stopped here: nothing is live, and nothing was sent to the Worker.`,
      { step: 'create the Worker' },
    );
  }
  const now = client.addressesOf(made);
  const workersDev = now.workersDev ?? asked.workersDev;
  return { created: true, adopted: false, id: made.id, previews: now.previews ?? asked.previews, workersDev, workersDevUrl: workersDev ? now.url : null };
}

// What sameWorkerAgain() throws when the Worker of the record's name is gone,
// or is another one. "seen" is what the look found, without what the
// publisher did about it: a caller that had already sent something says so
// itself. "gone" tells the two apart.
export class NotThisSitesWorker extends Error {
  constructor(seen, done, { gone = false } = {}) {
    super(`${seen} ${done}`);
    this.seen = seen;
    this.gone = gone;
  }
}

// Every later run that calls Cloudflare. A name is not enough to know a
// Worker by: one that was deleted and made again under the same name is
// another Worker, and may be somebody else's. So the site's own Worker is
// looked at first, and its id compared with the one in the record. Only when
// the settings ask for another address than the record noted is anything
// sent: the address is switched on.
export async function sameWorkerAgain({ client, settings, recorded, addresses = false }) {
  const name = settings.workerName;
  const existing = await client.getWorker(name);
  if (!existing) {
    throw new NotThisSitesWorker(
      `The Worker "${name}" that this site's record names is no longer on the Cloudflare account.`,
      'The publisher creates a Worker only for a site with no record of one, so nothing was sent. ' +
        'To start again under that name, give the site a new "site" id; its versions are still in this record, and "export" writes one back to a folder.',
      { gone: true },
    );
  }
  // With no id on either side the question cannot be answered, and the
  // answer is not taken for a yes.
  if (!hasId(recorded)) {
    throw new Error(
      `The record of site "${settings.site}" holds no id for its Worker "${name}", so the publisher cannot tell whether the Worker of that name is still the same one. Nothing was sent.`,
    );
  }
  if (!hasId(existing)) throw new CloudflareError(noIdMessage(name), { step: 'look up the Worker' });
  if (recorded.id !== existing.id) {
    throw new NotThisSitesWorker(
      `A Worker named "${name}" is on the Cloudflare account, but it is not the one this site's record names: its id differs, so it was made anew since.`,
      'The publisher left it alone, and nothing was changed.',
    );
  }
  return addresses ? client.switchOnAddresses(name, existing, askedOf(settings)) : null;
}

// Whether a refusal says for certain that Cloudflare did not do what was
// asked. No answer at all, a timeout or a server error leave that open.
export function certainlyNotDone(error) {
  return error instanceof CloudflareError && error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 408;
}
