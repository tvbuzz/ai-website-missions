// The publisher: four actions on one site, and a list.
//
//   publish(folder)   send a build up as a new numbered version (not live);
//                     a draft only when told so, and then for a look only
//   previewUrl(n)     the address where version n can be seen before it is live
//   makeLive(n)       switch the live site to version n; never to a draft
//   takeBack()        switch the live site back to the version before, or to
//                     one named; never to a draft
//   listVersions()    every version, and which one is live
//
// plus status(), verify() and exportBuild(), which check the record against
// Cloudflare, a served site against a build, and write a build back to disk.
//
// The record (record.js) is ours and comes first: a build is copied into it
// before anything is sent, and every upload reads from that copy. So the way
// back never depends on Cloudflare still holding an old version. If it does,
// one call switches to it. If it does not, the same bytes go up again.
//
// The record also says which Worker is this site's (worker.js): the publisher
// touches no other. And it notes each switch before asking Cloudflare for it,
// so that a switch whose answer was lost is found again and the record never
// stays behind what visitors get.
//
// For a site whose settings name a lead store, every version that can go
// live names the link to it, and Cloudflare carries the store's token over
// from the version before (lead-store-link.js). A first version has none to
// carry: it goes up without, and says so. Once the token is set at Cloudflare
// (by the step in store-token.js, or by hand), "live" (or "publish" again)
// sends the same copy once more, and it carries it. Nothing in this file ever
// holds the token.
//
// A draft goes up without the link: its address is public, and a form on it
// must not reach the real store. It still asks for the token to be carried,
// so that the version published after it finds one to carry on.
//
// No version goes live with a form that keeps nothing, unless somebody said
// so in so many words. That is one rule, in the one place every switch passes
// through (switchTo), and it reads the same for "live" and "back":
//
//   "live n"   stops at a version whose copy has no token, unless it is told
//              to go on ("--form-without-token")
//   "back"     goes back, with no word needed, to a version that was live
//              before: that is the way back, and it shows visitors nothing
//              that somebody did not once put live. It asks for the token on
//              the way, and no failure of that question stops it. To a
//              version that was never live it is no way back, and
//              "back --to n" stops there as "live n" does; it takes no word
//              to go on.
//
// A version can have more than one copy at Cloudflare: the same bytes sent
// again, to pick the token up or because Cloudflare had deleted the first.
// The record keeps each copy's id and how it stands to the token, and which
// copy is live. What is said of a live version's token is said of the copy
// that visitors get, never of a newer copy that is not live yet.
//
// The lead store is looked up before any copy of a version that names it is
// sent, and before a Worker is made for such a version: a version whose store
// is not on the account leaves nothing behind at Cloudflare.
//
// A build that is a draft (draft.js) is not published. Asked for in so many
// words, it goes up as a version to look at, and the record says of that
// version that it is a draft. "live" and "back" refuse such a version, and no
// word changes that: a draft is never what visitors get.

import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { readBuild, buildDigest } from './build.js';
import { openRecord, sha256Hex } from './record.js';
import { sendBuild, shapeOf } from './upload.js';
import { formGate, formOfBuild, formOptionsOf } from './form-options.js';
import { LEAD_STORE_TOKEN_BINDING, TOKEN_CARRIED, TOKEN_NOT_CONFIRMED, TOKEN_NOT_SET, distrustOldCarried } from './lead-store-link.js';
import { MAX_FILES, SPECIAL_FILES } from './cloudflare-rules.js';
import { CloudflareError } from './cloudflare-client.js';
import { scrub } from './redact.js';
import { assertSameWorker, firstWorker, sameWorkerAgain, certainlyNotDone, NotThisSitesWorker } from './worker.js';
import { readStoreOffers } from './lead-store-database.js';
import { offersOfBuild, compareOffers, sayOffers, offersField, OffersRefused, OFFERS_DIFFER_FLAG } from './offers.js';

// What the first look at the store's offers answers when the store has no
// such site yet: the lists are compared once the token is settled.
const WAITS = Symbol('the store has no such site yet');
import { BUILD_JSON, carriesDraftStrip, draftGate, draftWordOf, headersUnread, isPage, readingOf, readPage, readXmlFile, refuseDraftSwitch, unreadWords } from './draft.js';
import { contentTypeOf } from './mime.js';
import { planHosts, redirectRule, refFor, holdsOurRules, withOurRules } from './hosts.js';

const VERIFY_AGENT = 'ai-website-publisher/0.1 (checks that a site serves the files of its build)';

// storeOffers: how "live" reads the lead store's offers of the site, as
// (service) => offers or null; through the store's own database by default,
// with the client's key (lead-store-database.js).
// onRecordWrite: see afterWrite in record.js.
export function createPublisher({ settings, stateDir, client, clock = () => new Date(), log = () => {}, secrets = () => [], storeOffers = null, onRecordWrite = null }) {
  const readOffers = storeOffers ?? ((service) => readStoreOffers({ client, accountId: settings.accountId, storeWorker: service, site: settings.site }));
  const record = openRecord({ stateDir, site: settings.site, clock, afterWrite: onRecordWrite });
  const workerName = settings.workerName;
  // The record, as every command reads it: a copy that an earlier publisher
  // noted as "carried" on Cloudflare's bare yes counts as "not confirmed".
  const readRecord = async () => distrustOldCarried(await record.read());

  const findVersion = (data, number) => {
    const version = data.versions.find((entry) => entry.number === number);
    if (!version) throw new Error(`Site "${settings.site}" has no version ${number}`);
    return version;
  };
  const lastUpload = (version) => version.cloudflare.at(-1) ?? null;
  // A version that is linked to the lead store, and whose newest copy at
  // Cloudflare is not known to carry the store's token: it went up while the
  // Worker had none, Cloudflare's answer did not show one, or it never went
  // up. The newest copy is the one a switch would make live.
  const waitsForToken = (version) => Boolean(version.shape.leadStore) && lastUpload(version)?.leadStoreToken !== TOKEN_CARRIED;
  const howToSetToken = `Set it at Cloudflare as the secret ${LEAD_STORE_TOKEN_BINDING} of the Worker "${workerName}": the command "store-token" does that with no person, and the readme says how to do it by hand. "publish", "live" and "back" never take the token themselves`;
  // A draft's copies name no link to the lead store (lead-store-link.js). A
  // copy that an earlier publisher sent has no word on it, and went up with
  // the link.
  const linkedDraftCopy = (version) => version.cloudflare.some((copy) => copy.leadStoreLink !== false);
  // Whether the record's history shows that a version was live before.
  const wasLive = (data, version) => data.history.some((entry) => entry.to === version.number);
  // The copy of the live version that visitors get, as the record has it;
  // null for a version that is not live.
  const servedCopy = (data, version) =>
    data.live?.number === version.number ? (version.cloudflare.find((entry) => entry.versionId === data.live.cloudflareVersionId) ?? null) : null;
  // A live version whose newest copy at Cloudflare is not the one that is
  // live: it was sent again after the switch, and no switch followed.
  const newerCopyWaits = (data, version) => data.live?.number === version.number && Boolean(lastUpload(version)) && lastUpload(version).versionId !== data.live.cloudflareVersionId;
  // Every copy this record sent up, oldest first.
  const uploadsInOrder = (data) =>
    data.versions
      .flatMap((version) => version.cloudflare.map((upload) => ({ version, upload })))
      .sort((a, b) => String(a.upload.uploadedAt).localeCompare(String(b.upload.uploadedAt)) || (a.upload.order ?? 0) - (b.upload.order ?? 0));

  // Why the newest copy of a version has no token that the publisher can
  // vouch for, as far as the record can tell, in one sentence. Cloudflare
  // carries the token over from the most recently uploaded version, so what
  // went up just before decides: a version that names no lead store carries
  // none on, and breaks the chain for the version after it.
  //
  // refusedNow: Cloudflare was asked a moment ago to carry the token into a
  // new copy and had none. Then what counts is the most recent upload of all,
  // not the one before the copy that the record holds.
  function whyNoToken(data, version, { refusedNow = false } = {}) {
    const store = version.shape.leadStore.service;
    const copy = lastUpload(version);
    const plain = `The Worker "${workerName}" has no token for the lead store "${store}", so Cloudflare had none to carry into the version.`;
    const latest = uploadsInOrder(data).at(-1) ?? null;
    // Only where something went up since the copy: with nothing in between,
    // the reason the copy got none still holds.
    if (refusedNow && latest && latest.upload !== copy) {
      if (!latest.version.shape.leadStore) {
        return (
          `Cloudflare was asked just now and has no token for the lead store "${store}" to carry into the version: the most recent upload is version ${latest.version.number}, which names no lead store, and a version that names none carries no token on. ` +
          'A token that was set before that version went up did not get past it.'
        );
      }
      if (latest.upload.leadStoreToken === TOKEN_CARRIED) {
        return `Cloudflare was asked just now and has no token for the lead store "${store}" to carry into the version, though the most recent upload (version ${latest.version.number}) carried one: the token was taken away at Cloudflare since, or a version that this record does not know went up in between.`;
      }
      return plain;
    }
    if (!copy) return plain;
    if (copy.leadStoreToken === TOKEN_NOT_CONFIRMED) {
      return `Cloudflare took the version with the token for the lead store "${store}" asked for, and its answer does not show whether the version has it: the publisher goes by the bindings that the answer lists for a version, and this answer lists none that settle it.`;
    }
    if (copy.tokenLeftOut === true) {
      return `Cloudflare made the version and left the token for the lead store "${store}" out of it, with no refusal: it was asked to carry the token over, and the bindings that its answer lists for the version do not hold it.`;
    }
    const all = uploadsInOrder(data);
    const at = all.findIndex((entry) => entry.upload === copy);
    const before = at > 0 ? all[at - 1] : null;
    if (before && !before.version.shape.leadStore) {
      return (
        `Cloudflare had no token for the lead store "${store}" to carry into the version: the upload before it was version ${before.version.number}, which names no lead store, and a version that names none carries no token on. ` +
        'A token that was set before that version went up did not get past it.'
      );
    }
    if (before && before.upload.leadStoreToken === TOKEN_CARRIED) {
      return `Cloudflare had no token for the lead store "${store}" to carry into the version, though the upload before it (version ${before.version.number}) carried one: the token was taken away at Cloudflare since, or a version that this record does not know went up in between.`;
    }
    return plain;
  }
  // What to do about it. For a copy that Cloudflare took without showing the
  // token, nobody here can tell whether a token is set at all.
  function tokenRemedy(version) {
    const copy = lastUpload(version);
    if (copy?.leadStoreToken === TOKEN_NOT_CONFIRMED || copy?.tokenLeftOut === true) {
      return `${howToSetToken}, if that has not been done. If it has, the publisher cannot tell more than Cloudflare shows it: send an enquiry through the form on the version's own address ("preview ${version.number}") to see whether it is kept.`;
    }
    return `${howToSetToken}.`;
  }
  // "its form could keep no enquiry", or that nobody can tell.
  const formWords = (version) => (lastUpload(version)?.leadStoreToken === TOKEN_NOT_CONFIRMED ? 'whether its form could keep an enquiry is not known' : 'its form could keep no enquiry');

  // For the commands that only read our record: it is read, and held to its
  // Worker like everywhere else, so that settings which name another Worker
  // or account get no answer from this site's record.
  async function readHeld() {
    const data = await readRecord();
    if (data.worker) assertSameWorker(data.worker, settings);
    return data;
  }

  // What a command answers about a version. For a version that is live and
  // has a newer copy at Cloudflare that is not live, the answer says so, and
  // what it says of the token is said of the copy that visitors get.
  function describe(data, version, extra = {}) {
    const upload = lastUpload(version);
    const live = data.live?.number === version.number;
    const behind = newerCopyWaits(data, version);
    const tokenOf = (copy) => copy?.leadStoreToken ?? null;
    return {
      version: version.number,
      message: version.message,
      createdAt: version.createdAt,
      digest: version.digest,
      fileCount: version.fileCount,
      bytes: version.bytes,
      status: version.status,
      // Only for a version that went up as a draft: it can be looked at, and
      // never made live.
      ...(version.draft === true ? { draft: true } : {}),
      // "live" is the record's word. While a switch that was cut off is not
      // settled, Cloudflare may serve the other version: then the answer
      // names the version that the switch was to, and "status" settles it.
      live,
      ...(data.pending ? { unsettledSwitchTo: data.pending.to } : {}),
      // The newest copy of the version at Cloudflare: the one a switch would
      // make live, and the one its preview address shows.
      cloudflareVersionId: upload?.versionId ?? null,
      previewUrl: upload?.urls?.[0] ?? null,
      // Only for a live version that was sent again since it went live: the
      // copy that visitors get is the older one, until "live" switches.
      ...(behind ? { newerCopyNotLive: true, liveCloudflareVersionId: data.live.cloudflareVersionId } : {}),
      // Only for a site that names a lead store: the store, and how the copy
      // stands to the site's token for it: the copy that visitors get, for
      // the live version, and the newest copy for any other. tokenOfNewestCopy
      // is there only when the two are not the same copy.
      ...(version.shape.leadStore
        ? {
            leadStore: {
              service: version.shape.leadStore.service,
              token: tokenOf(live ? servedCopy(data, version) : upload),
              ...(behind ? { tokenOfNewestCopy: tokenOf(upload) } : {}),
              // Only for a draft: its copy names no link to the store, so its
              // form reaches no store, with or without the token.
              ...(version.draft === true && !linkedDraftCopy(version) ? { linked: false } : {}),
            },
          }
        : {}),
      ...extra,
    };
  }

  // The site's Worker. A record that names one is held to it: other settings
  // are refused before any call. A record that names none looks whether a
  // Worker of that name is there, creates one if not, and stops if one is,
  // unless the settings say to adopt it (worker.js has the rule).
  async function ensureWorker(data) {
    const asked = { previews: settings.previews, workersDev: settings.workersDev };
    if (data.worker) {
      assertSameWorker(data.worker, settings);
      // Is the Worker of that name still the one in the record? And if the
      // settings ask for other addresses than last time, an address that is
      // off is switched on.
      const addresses = !(data.worker.asked?.previews === asked.previews && data.worker.asked?.workersDev === asked.workersDev);
      const now = await sameWorkerAgain({ client, settings, recorded: data.worker, addresses });
      // The word to adopt names no Worker. It has done its work once the
      // record holds one, and from then on it only waits for the day the
      // record is lost. So every run that looks at the Worker says to take
      // it out.
      if (settings.adoptWorker === true) {
        log(
          `The settings still say "adoptWorker": true. This site's record holds its Worker, so the word does nothing now; take it out of the settings. ` +
            'Left in, it would take up whatever Worker has this name if the record were ever lost.',
        );
      }
      if (!now) return;
      data.worker = { ...data.worker, asked, previews: now.previews, workersDev: now.workersDev, workersDevUrl: now.workersDevUrl, at: record.now() };
      await record.write(data);
      return;
    }
    const tried = data.workerTried;
    const earlier = tried && tried.name === workerName && tried.accountId === settings.accountId ? tried : null;
    let made;
    try {
      made = await firstWorker({
        client,
        settings,
        earlier,
        // Noted before the call: if its answer is lost, the next run can say
        // that a Worker of this name may be this site's own.
        beforeCreate: async () => {
          data.workerTried = { name: workerName, accountId: settings.accountId, at: record.now() };
          await record.write(data);
        },
      });
    } catch (error) {
      if (data.workerTried && !earlier && certainlyNotDone(error)) {
        delete data.workerTried;
        await record.write(data);
      }
      throw error;
    }
    data.worker = {
      name: workerName,
      accountId: settings.accountId,
      id: made.id,
      created: made.created,
      adopted: made.adopted,
      asked,
      previews: made.previews,
      workersDev: made.workersDev,
      workersDevUrl: made.workersDevUrl,
      at: record.now(),
    };
    delete data.workerTried;
    await record.write(data);
    log(
      made.created
        ? `Created the Worker "${workerName}", with nothing live`
        : `Took up the Worker "${workerName}", which was there already, as the settings say ("adoptWorker": true)`,
    );
  }

  // Writes a switch into the record: which version is live, and the history.
  async function noteSwitch(data, version, { action, from, cloudflareVersionId, deploymentId, reuploaded, recovered = false }) {
    data.live = {
      number: version.number,
      digest: version.digest,
      cloudflareVersionId,
      deploymentId,
      since: record.now(),
    };
    const entry = { at: data.live.since, action, from, to: version.number, cloudflareVersionId, deploymentId, reuploaded };
    if (recovered) entry.recovered = true;
    data.history.push(entry);
    delete data.pending;
    await record.write(data);
  }

  // The stop before a switch, for "live" and "back" alike: a version that is a
  // draft is never made live. The record says of each version whether it went
  // up as a draft, and that word is read from the record alone, with no file
  // opened.
  //
  // A version with no plain true or false there was saved before the
  // publisher knew of drafts, or its entry was changed. Then our own copy of
  // its pages is read, and a page with the draft strip decides. One case is
  // left as it was: "back" to a version that the history shows live before.
  // Going back to it shows visitors nothing they were not shown already, and
  // a way back must not wait on a read of our copy.
  //
  // A command that names its version comes here before the Worker is looked
  // at, so that a refusal has asked nothing of Cloudflare. Every switch comes
  // here once more in switchTo, which is the only place a plain "back" can:
  // its version is known only after Cloudflare was read. Nothing is written
  // to the record here.
  async function draftStop(data, version, action) {
    if (version.draft === false) return;
    const leadStore = version.shape?.leadStore?.service ?? null;
    const refuse = (how) => refuseDraftSwitch({ site: settings.site, number: version.number, action, how, leadStore, linked: version.draft !== true || linkedDraftCopy(version) });
    if (version.draft === true) refuse(`It went up to be looked at and for nothing else; "list" shows it as a draft.`);
    if (action === 'take-back' && data.history.some((entry) => entry.to === version.number)) return;
    let pages;
    const marked = [];
    const unread = headersUnread(version.special?._headers ?? '').map((why) => ({ path: '/_headers', why }));
    try {
      const files = (await record.readBuild(version.number)).files;
      pages = files.filter((file) => isPage(file.path));
      for (const file of pages) {
        const read = readPage(await record.readBlob(file.sha256));
        if (read.strip) marked.push(file.path);
        else if (read.why) unread.push({ path: file.path, why: read.why });
      }
      // The other files a browser reads as a page, by the type each was sent with.
      for (const file of files) {
        if (isPage(file.path) || readingOf(file.contentType ?? contentTypeOf(file.path)) !== 'xml') continue;
        const read = readXmlFile(await record.readBlob(file.sha256));
        if (read.strip) marked.push(file.path);
        else if (read.why) unread.push({ path: file.path, why: read.why });
      }
    } catch (error) {
      throw new Error(
        `Whether version ${version.number} of site "${settings.site}" is a draft cannot be told, so nothing was switched: the record has no word on it, and our own copy of its pages could not be read (${error.message}). ` +
          'Publish the build again, and make that version live.',
      );
    }
    if (marked.length === 0 && unread.length > 0) {
      throw new Error(
        `Whether version ${version.number} of site "${settings.site}" is a draft cannot be told, so nothing was switched: the record has no word on it, no page of our copy carries the draft strip, and ${unreadWords(unread)}. ` +
          'There a browser could show a strip that the check does not see. Build the site again with the generator, publish that build, and make that version live.',
      );
    }
    if (marked.length > 0) {
      refuse(
        `The record has no word on whether it is one, and ${markedWords(marked, pages.length)} the draft strip (${marked.slice(0, 3).join(', ')}${marked.length > 3 ? ` and ${marked.length - 3} more` : ''}).`,
      );
    }
  }

  // "4 of the 4 pages of our copy carry", and the other files a browser
  // shows as a page beside them.
  function markedWords(marked, pageCount) {
    const markedPages = marked.filter((path) => isPage(path)).length;
    const others = marked.length - markedPages;
    const ofPages = `${markedPages} of the ${pageCount} pages of our copy`;
    if (others === 0) return `${ofPages} carry`;
    const ofOthers = `${others} other ${others === 1 ? 'file' : 'files'} that a browser shows as a page of XML`;
    return markedPages === 0 ? `${ofOthers} ${others === 1 ? 'carries' : 'carry'}` : `${ofPages} and ${ofOthers} carry`;
  }

  // Said by "publish" when it leaves a live version with a newer copy that
  // is not live, so that "sent again, and carries the token" is not read as
  // "visitors get it".
  function sayNewerCopyWaits(data, version) {
    if (!newerCopyWaits(data, version)) return;
    const serving = servedCopy(data, version);
    const newest = lastUpload(version);
    let tokens = '';
    let next = `Run "live ${version.number}" to switch to the newer copy.`;
    if (version.shape.leadStore && serving?.leadStoreToken !== newest.leadStoreToken) {
      const ofServing =
        serving?.leadStoreToken === TOKEN_CARRIED
          ? 'carries the token for the lead store'
          : serving?.leadStoreToken === TOKEN_NOT_SET
            ? 'has no token for the lead store: its form tells each visitor to write to you directly, and keeps nothing'
            : 'is not known to carry the token for the lead store';
      tokens = ` The copy that visitors get ${ofServing}; the newer copy ${newest.leadStoreToken === TOKEN_CARRIED ? 'carries the token' : newest.leadStoreToken === TOKEN_NOT_SET ? 'has none' : 'is not known to carry it'}.`;
      // A newer copy that is no better for the form is not one to switch to.
      if (serving?.leadStoreToken === TOKEN_CARRIED) {
        next = `Nothing needs doing for the token: "live ${version.number}" would ask Cloudflare for it once more, and stop if there is none.`;
      }
    }
    log(`Version ${version.number} is live, and visitors still get the copy that was live before: a newer copy of it is at Cloudflare and is not live: it went up after the switch, and nothing has switched to it.${tokens} ${next}`);
  }

  // Said after every publish of a draft, so that nobody takes its version for
  // one that can go live.
  function sayDraft(version) {
    const address = lastUpload(version)?.urls?.[0] ?? null;
    log(
      `Version ${version.number} is a draft, sent to be looked at and for nothing else: "live" and "back" refuse it. ` +
        (address
          ? `"preview ${version.number}" gives its address, which is public to whoever has it.`
          : 'Cloudflare gave it no address to look at it on: version addresses are off for this Worker, or the account has no workers.dev subdomain.') +
        (version.shape.leadStore
          ? linkedDraftCopy(version)
            ? ` A copy of it went up before drafts were kept off the lead store, and is linked to the lead store "${version.shape.leadStore.service}": once the Worker has the store's token, an enquiry sent from that copy's form is kept in the real store.`
            : ` It is not linked to the lead store "${version.shape.leadStore.service}": a form sent from its address tells the visitor to write to you directly, keeps nothing, and reaches no store.`
          : ''),
    );
  }

  const wholeVersionOf = (deployed) => (deployed?.versions?.length === 1 ? deployed.versions[0].version_id : null);

  // A switch is noted in the record before Cloudflare is asked for it. If the
  // run was cut off after that, the note is still there, and nobody knows
  // whether the switch was made. This reads what Cloudflare says is live and
  // settles it: made (the record follows), not made (the note goes), or
  // neither, when something else is live. Answers which.
  async function settle(data, { deployed, onOther = 'throw' } = {}) {
    const pending = data.pending;
    if (!pending) return 'nothing';
    const seen = deployed === undefined ? await client.currentDeployment(workerName) : deployed;
    const count = seen?.versions?.length ?? 0;
    const whole = wholeVersionOf(seen);
    const version = data.versions.find((entry) => entry.number === pending.to);
    if (version && count === 1 && whole === pending.cloudflareVersionId) {
      await noteSwitch(data, version, {
        action: pending.action,
        from: pending.from,
        cloudflareVersionId: pending.cloudflareVersionId,
        deploymentId: seen.id ?? null,
        reuploaded: pending.reuploaded,
        recovered: true,
      });
      log(`An earlier switch to version ${pending.to} was cut off after Cloudflare had made it; the record now says that version ${pending.to} is live`);
      return 'made';
    }
    if (count <= 1 && whole === (data.live?.cloudflareVersionId ?? null)) {
      delete data.pending;
      await record.write(data);
      log(`An earlier switch to version ${pending.to} was cut off before Cloudflare made it; nothing had changed`);
      return 'not made';
    }
    if (onOther === 'throw') {
      throw new Error(
        `An earlier switch of site "${settings.site}" to version ${pending.to} was cut off, and Cloudflare now serves neither that version nor the one this record has as live. ` +
          'Look with "status", then name the version to make live.',
      );
    }
    if (onOther === 'drop') {
      delete data.pending;
      await record.write(data);
      log(`An earlier switch to version ${pending.to} was cut off, and Cloudflare now serves something this record does not expect; "status" shows it`);
    }
    return 'other';
  }

  // The lead store must be on the account before a version is linked to it.
  // Looked at, never changed: it is not this site's. It is looked at before a
  // build is saved, before a Worker is made for a version that names it, and
  // before any copy of such a version is sent; a store that was found is not
  // looked up again in the same run (seen).
  //
  // version: for a copy of a version that is in the record already. It goes
  // up with the store it was saved with, whatever the settings name by now.
  async function leadStoreMustBeThere(service, seen, { version = null } = {}) {
    if (seen.has(service)) return;
    if (await client.workerIsThere(service)) {
      seen.add(service);
      return;
    }
    if (version) {
      const error = new Error(
        `Version ${version.number} of site "${settings.site}" is linked to the lead store "${service}", and this Cloudflare account has no Worker of that name. ` +
          'A site\'s form reaches the store by that name, so no copy of the version was sent, no Worker was made and no version was made live. ' +
          'Put the lead store there first. If the store has another name now, correct "leadStore.service" in the settings and publish the build again: that makes a new version.',
      );
      // In few words, for a run that goes on all the same (the way back).
      error.inShort = `the account has no Worker named "${service}", which is the lead store that version ${version.number} is linked to`;
      throw error;
    }
    throw new Error(
      `The settings name the lead store "${service}", and this Cloudflare account has no Worker of that name. ` +
        'A site\'s form reaches the store by that name, so nothing was saved, nothing was sent and nothing was created. Put the lead store there first, or correct "leadStore.service" in the settings.',
    );
  }

  // Sends version n from our own copy, and notes Cloudflare's id for it.
  // tokenOrNothing: for a copy that is sent again only so that it carries the
  // lead store's token. If Cloudflare refuses for want of one, nothing goes
  // up, and the answer is null. A Cloudflare that makes the copy all the same
  // and leaves the token out has made a copy: it is noted, as one without.
  //
  // seen: the lead stores this run has looked up already. A copy of a version
  // that names a store is not sent before the store was looked at.
  async function send(data, version, { tokenOrNothing = false, seen = new Set() } = {}) {
    if (version.shape.leadStore) await leadStoreMustBeThere(version.shape.leadStore.service, seen, { version });
    const build = await record.readBuild(version.number);
    // What goes up must be what was saved: the copy is checked against the
    // version's digest here, and each file against its own hash as it is read.
    const digest = buildDigest({ files: build.files, special: version.special, workerSource: build.worker, shape: version.shape, draft: version.draft === true, offers: version.leadOffers ?? null });
    if (digest !== version.digest) {
      throw new Error(`Our copy of version ${version.number} no longer matches its digest; the record is damaged and nothing was sent`);
    }
    const result = await sendBuild({
      client,
      workerName,
      shape: version.shape,
      files: build.files,
      special: version.special,
      workerSource: build.worker,
      readBytes: (file) => record.readBlob(file.sha256),
      message: version.message,
      tag: `build-${version.number}`,
      tokenOrNothing,
      draft: version.draft === true,
    });
    if (result.versionId === null) return null;
    version.cloudflare.push({
      versionId: result.versionId,
      versionNumber: result.versionNumber,
      urls: result.urls,
      uploadedAt: record.now(),
      filesSent: result.sent,
      filesReused: result.reused,
      // The place of this copy among all that the record sent up: two copies
      // can go up within one tick of the clock.
      order: (data.uploads = (data.uploads ?? 0) + 1),
      // How this copy stands to the lead store's token: "carried", "not set"
      // or "not confirmed" (lead-store-link.js). Never the token, which the
      // publisher does not have.
      ...(version.shape.leadStore ? { leadStoreToken: result.leadStoreToken } : {}),
      // Only for a draft of a site with a lead store: this copy names no
      // link to the store.
      ...(version.shape.leadStore && version.draft === true ? { leadStoreLink: false } : {}),
      // Cloudflare made the copy, asked to carry the token, and left it out.
      ...(result.tokenLeftOut ? { tokenLeftOut: true } : {}),
    });
    version.status = 'uploaded';
    await record.write(data);
    log(`Version ${version.number} is on Cloudflare (${result.sent} files sent, ${result.reused} already there)`);
    if (version.shape.leadStore && result.leadStoreToken !== TOKEN_CARRIED) {
      const store = version.shape.leadStore.service;
      const next =
        version.draft === true
          ? 'It is a draft, which is never made live and is not linked to the store: the token matters for the version that is published after it.'
          : `Then run "live ${version.number}": the version goes up once more and carries it.`;
      log(
        result.leadStoreToken === TOKEN_NOT_SET
          ? `Version ${version.number} went up without a token for the lead store "${store}". ${whyNoToken(data, version)} ` +
              `As it stands, its form tells each visitor to write to you directly, and keeps nothing. ${tokenRemedy(version)} ${next}`
          : `Version ${version.number} is on Cloudflare, and whether it has the token for the lead store "${store}" is not known. ${whyNoToken(data, version)} ` +
              `"live" stops at it as at a version without a token. ${tokenRemedy(version)}`,
      );
    }
    return result;
  }

  // draftForPreview: the word that a draft is wanted up, for a look only. A
  // build that is a draft stops here without it, before anything is saved or
  // sent; and the word said for a build that is no draft stops too, so that it
  // is not said out of habit.
  async function publish(buildDir, { message = '', draftForPreview = false } = {}) {
    const limit = MAX_FILES[settings.plan];
    const { files, special, draftPages, pageCount, draftDocuments, unread, posts, origins } = await readBuild(buildDir, {
      maxFiles: limit,
      tooMany: `a ${settings.plan} Cloudflare plan takes ${limit} files a version`,
      htmlHandling: settings.htmlHandling,
    });
    const word = await draftWordOf({ buildDir, draftPages, pageCount, draftDocuments, unread });
    const draft = draftGate(word, {
      site: settings.site,
      asked: draftForPreview === true,
      happened: 'nothing was saved and nothing was sent',
      leadStore: settings.leadStore?.service ?? null,
    });
    // The form's options, as the site's own settings give them where the
    // build records them, and a go-live setting that says otherwise stops
    // here, before anything is saved or sent (form-options.js).
    const buildForm = formOfBuild(word.buildForm);
    const { form, notes: formNotes } = formOptionsOf({ settings, buildForm, site: settings.site });
    for (const note of formNotes) log(note);
    if (word.buildForm === undefined && (word.buildJson === 'final' || word.buildJson === 'draft') && !settings.worker.builtIn) {
      log(`${BUILD_JSON} beside the folder records no form options (a build from before they were recorded), so the form's options are the go-live settings' alone. Build the site again to have them read from the site's own settings.`);
    }
    const withForm = { ...settings, form };
    // A form that the published site would not answer stops here too, before
    // anything is saved or sent (form-options.js).
    formGate({ site: settings.site, posts, origins, files, special, settings: withForm, buildForm, happened: 'nothing was saved and nothing was sent' });
    // The site's offers, as build.json beside the folder lists them, for a
    // site with a lead store: "live" holds the store's list to them
    // (offers.js). null where the build names none.
    const offers = settings.leadStore ? offersOfBuild(word.buildOffers) : null;
    const shape = shapeOf(withForm);
    const digest = buildDigest({ files, special, workerSource: settings.worker.source, shape, draft, offers });

    return record.withLock(async () => {
      const data = await readRecord();
      // Held to its Worker before anything is saved or sent.
      if (data.worker) assertSameWorker(data.worker, settings);
      // The lead stores this run has looked up.
      const seen = new Set();
      const latest = data.versions.at(-1);
      if (latest && latest.digest === digest && latest.status === 'uploaded') {
        // A draft is not sent again to pick the token up. It is never made
        // live, so it has no form that must keep an enquiry, and its copy
        // names no link to the store: a token would change nothing for it.
        if (!waitsForToken(latest) || latest.draft === true) {
          log(
            latest.draft === true && waitsForToken(latest)
              ? `This build is the same as version ${latest.number}; nothing was sent. A draft is not sent again to pick up the lead store's token: it is never made live, and it has no use for one, since its form reaches no store`
              : `This build is the same as version ${latest.number}; nothing was sent`,
          );
          sayNewerCopyWaits(data, latest);
          if (draft) sayDraft(latest);
          // Nothing is asked of Cloudflare here, so a switch that was cut off
          // stays unsettled, and what the record has as live may not be what
          // visitors get.
          if (data.pending) {
            log(`An earlier switch to version ${data.pending.to} was cut off, and this run asked Cloudflare nothing: which version visitors get is not settled. "status" reads it.`);
          }
          return describe(data, latest, { unchanged: true });
        }
        // The same build, and its copy at Cloudflare went up while the Worker
        // had no token for the lead store. Publishing it again asks: is there
        // one now? If so the same copy goes up once more and carries it. If
        // not, nothing goes up.
        //
        // Nothing is made live here. If this version is the live one, what
        // visitors get is still the copy that went live, and every answer
        // says so until "live" switches to the new copy.
        await ensureWorker(data);
        if (data.pending) await settle(data, { onOther: 'drop' });
        const again = await send(data, latest, { tokenOrNothing: true, seen });
        if (!again) {
          log(`This build is the same as version ${latest.number}, and the Worker still has no token for the lead store; nothing was sent. ${howToSetToken}.`);
          sayNewerCopyWaits(data, latest);
          return describe(data, latest, { unchanged: true });
        }
        // Cloudflare took a copy. Only one whose answer lists the token
        // carries it: a copy made without it is one copy more and no gain,
        // and send() has said which it is.
        if (again.leadStoreToken === TOKEN_CARRIED) {
          log(`This build is the same as version ${latest.number}. The Worker has a token for the lead store now, so version ${latest.number} went up once more and carries it`);
        }
        sayNewerCopyWaits(data, latest);
        return describe(data, latest, { unchanged: true, sentAgain: true, filesSent: again.sent, filesReused: again.reused });
      }

      // Before the build is saved, and before the site's own Worker is looked
      // up or created: a publish that stops for a missing lead store has
      // saved nothing, used up no version number and changed nothing at
      // Cloudflare.
      if (settings.leadStore) await leadStoreMustBeThere(settings.leadStore.service, seen);

      let version;
      if (latest && latest.digest === digest) {
        // The same build was saved before but never reached Cloudflare (a run
        // was cut off, or was refused). Take it up where it stopped.
        version = latest;
        log(`Version ${version.number} was saved earlier and not sent; sending it now`);
      } else {
        // Our copy first, so that the record can restore it whatever happens next.
        const number = (latest?.number ?? 0) + 1;
        await record.saveBuild(number, { files, sourceDir: buildDir, workerSource: settings.worker.source });
        version = {
          number,
          createdAt: record.now(),
          // The message is saved and sent, so a key typed into it by mistake
          // is blanked first.
          message: scrub(message, secrets()) || `Build ${number}`,
          digest,
          fileCount: files.length,
          bytes: files.reduce((sum, file) => sum + file.size, 0),
          shape,
          // Whether it went up as a draft, for a look only. Always written,
          // true or false: "live" and "back" read it.
          draft,
          // The site's offers, where the build lists them and the site has a
          // lead store; counted in the digest.
          ...(offers ? { leadOffers: offers } : {}),
          special,
          status: 'saved',
          cloudflare: [],
        };
        data.versions.push(version);
        await record.write(data);
      }

      await ensureWorker(data);
      if (data.pending) await settle(data, { onOther: 'drop' });
      const sent = await send(data, version, { seen });
      if (draft) sayDraft(version);
      return describe(data, version, { unchanged: false, filesSent: sent.sent, filesReused: sent.reused });
    });
  }

  async function previewUrl(number) {
    const data = await readHeld();
    const version = findVersion(data, number);
    const upload = lastUpload(version);
    if (!upload) throw new Error(`Version ${number} was saved but never reached Cloudflare; publish it again`);
    if (!upload.urls?.length) {
      throw new Error(
        `Cloudflare gave no address for version ${number}. Version addresses are off for this Worker, or the account has no workers.dev subdomain.`,
      );
    }
    return upload.urls[0];
  }

  // Points the live site at a version. If Cloudflare no longer holds its copy
  // of that version, or refuses to deploy it (only "the 100 most recent
  // versions" can be), our copy goes up again first: the same bytes, a new id.
  //
  // The switch is noted in the record before Cloudflare is asked, and the
  // note is taken out again only when Cloudflare has answered, either way. A
  // run that is cut off in between leaves the note, and settle() reads what is
  // live at the next run.
  //
  // The token. A version that is linked to the lead store, and whose newest
  // copy is not known to carry the store's token, is sent again first if
  // there is a token now: the only way to learn that is to ask Cloudflare to
  // carry it over. If the copy that would go live still has none:
  //
  //   make-live                        stops, unless it was told to go on
  //                                    (withoutToken)
  //   take-back, to a version that     goes on and says so. This is the way
  //   was live before                  back: it puts nothing before visitors
  //                                    that was not live once. And no
  //                                    failure of the question for the token
  //                                    stops it: if it cannot be put (an
  //                                    upload that fails, a store that cannot
  //                                    be looked up), the switch is made with
  //                                    the copy that Cloudflare holds.
  //   take-back, to a version that     stops, as make-live does, and takes no
  //   was never live                   word to go on: that is "live" by
  //                                    another name, and "live" has the word.
  //
  // Before all of that: a version that is a draft is not switched to.
  //
  // seen: the lead stores this run has looked up already.
  async function switchTo(data, version, action, { message, force, withoutToken = false, offersDiffer = false, seen = new Set(), early = undefined }) {
    await draftStop(data, version, action);
    // Read before anything is switched: after it, every version "was live".
    const wayBack = action === 'take-back' && wasLive(data, version);
    const tokenNeeded = action === 'make-live' ? withoutToken !== true : !wayBack;
    let reuploaded = false;
    // The Worker was looked at when this run began. "No such version" and a
    // refusal of the switch are what a site's own Worker answers for a
    // version that Cloudflare deleted, and also what another Worker of the
    // same name answers for a version it never had. So before a copy is sent
    // again, for either reason, the Worker's id is compared with the record
    // once more; and once more after the copy went, before the switch.
    const sameWorkerStill = () => sameWorkerAgain({ client, settings, recorded: data.worker });
    // tokenOrNothing: the copy goes up only if Cloudflare has the lead
    // store's token to carry over to it. Answers whether a copy went up.
    const sendAgain = async ({ tokenOrNothing = false } = {}) => {
      await sameWorkerStill();
      if (!(await send(data, version, { tokenOrNothing, seen }))) {
        // Nothing went up. The Worker is looked at all the same: if it is
        // another one by now, that is why it had no token, and the run must
        // stop for that and not for the token.
        await sameWorkerStill();
        return false;
      }
      reuploaded = true;
      try {
        await sameWorkerStill();
      } catch (error) {
        if (!(error instanceof NotThisSitesWorker)) throw error;
        // The Worker changed in the moment between the look and the copy, so
        // the copy went to a Worker that is not this site's, or to one that
        // is gone now. The record must not count it as this site's upload,
        // and the error must not say that nothing was sent or changed.
        version.cloudflare.pop();
        if (version.cloudflare.length === 0) version.status = 'saved';
        await record.write(data);
        throw new Error(
          `${error.seen} It was this site's own Worker a moment before, and in between a copy of version ${version.number} was sent to it: ` +
            (error.gone ? 'that copy went with the Worker. ' : 'that copy is stored on the other Worker as a version that is not live. ') +
            'Nothing was made live, and this record does not count the copy.',
        );
      }
      return true;
    };
    let askedForToken = false;
    // Cloudflare was asked for the token in this run, and had none to carry.
    let refusedNow = false;
    const held = lastUpload(version);
    if (!held || !(await client.versionExists(workerName, held.versionId))) {
      log(`Cloudflare does not hold version ${version.number}; sending our copy again`);
      await sendAgain();
      askedForToken = true;
    }
    if (waitsForToken(version) && !askedForToken) {
      log(
        `${held.leadStoreToken === TOKEN_NOT_SET && held.tokenLeftOut !== true ? `Version ${version.number} went up while this Worker had no token for the lead store` : `The copy of version ${version.number} at Cloudflare is not known to carry the token for the lead store`}; ` +
          'asking Cloudflare whether there is one to carry over now',
      );
      try {
        if (!(await sendAgain({ tokenOrNothing: true }))) {
          refusedNow = true;
        } else if (!waitsForToken(version)) {
          log(`The Worker has a token for the lead store now: version ${version.number} went up once more and carries it`);
        }
      } catch (error) {
        // The question is an extra on the way back, and no failure of it
        // stops the way back: Cloudflare holds a copy of the version, and that
        // copy goes live. Two things stop it all the same. A Worker that is no
        // longer this site's own: nothing is switched on a stranger's Worker.
        // And a copy that went up before the failure: whether it reached this
        // site's Worker could not be looked at, and it is the copy a switch
        // would name.
        if (wayBack && reuploaded && !(error instanceof NotThisSitesWorker)) {
          log(
            `A new copy of version ${version.number} went up to ask for the token, and what followed failed, so nothing was switched: that copy is the one a switch would name, and whether it reached this site's own Worker could not be looked at. Run the command again.`,
          );
        }
        if (!wayBack || reuploaded || error instanceof NotThisSitesWorker) throw error;
        log(
          `Cloudflare could not be asked whether there is a token for the lead store by now (${error.inShort ?? error.message}). ` +
            `The way back does not wait for that: the site goes back to the copy of version ${version.number} that Cloudflare holds.`,
        );
      }
    }
    // Looked at before each time Cloudflare is asked for the switch.
    const tokenGate = () => {
      if (!waitsForToken(version)) return;
      const store = version.shape.leadStore.service;
      if (tokenNeeded && action === 'make-live') {
        throw new Error(
          `Version ${version.number} was not made live: ${formWords(version)}. ${whyNoToken(data, version, { refusedNow })} ` +
            `${tokenRemedy(version)} Then run this again. ` +
            'To go live without it, say so in so many words ("--form-without-token"): the form then tells each visitor to write to you directly, and keeps nothing.',
        );
      }
      if (tokenNeeded) {
        throw new Error(
          `The live site was not taken back to version ${version.number}: that version was never live, so going to it is no way back, and ${formWords(version)}. ${whyNoToken(data, version, { refusedNow })} ` +
            `${tokenRemedy(version)} Then run "live ${version.number}". ` +
            `"back" takes no word for going on without the token: "live ${version.number} --form-without-token" does, and says what that means.`,
        );
      }
      log(
        (lastUpload(version).leadStoreToken === TOKEN_NOT_CONFIRMED
          ? `Version ${version.number} goes live, and whether it has a token for the lead store "${store}" is not known: if it has none, its form tells each visitor to write to you directly, and keeps nothing. ${tokenRemedy(version)}`
          : `Version ${version.number} goes live without a token for the lead store "${store}": its form tells each visitor to write to you directly, and keeps nothing. ${howToSetToken}.`) +
          (wayBack ? ' It was live before, and the way back does not wait for a token.' : ''),
      );
    };
    const text = message || `${action === 'take-back' ? 'Take back to' : 'Make live:'} version ${version.number}`;
    const from = data.live?.number ?? null;
    const ask = async () => {
      const target = lastUpload(version);
      data.pending = { action, from, to: version.number, cloudflareVersionId: target.versionId, reuploaded, at: record.now() };
      await record.write(data);
      try {
        return await client.createDeployment(workerName, { versionId: target.versionId, message: text, force });
      } catch (error) {
        // A plain refusal: Cloudflare did not switch, so the note goes. With no
        // answer, a timeout or a server error the note stays.
        if (certainlyNotDone(error)) {
          delete data.pending;
          await record.write(data);
        }
        throw error;
      }
    };
    let deployment;
    tokenGate();
    // The offers, before Cloudflare is asked for the switch: for "live", as
    // read when the run began (and read now where the store had no site
    // then), and for a "back" to a version that was never live, which shows
    // visitors something new as "live" does. The way back to a version that
    // was live does not wait on the store.
    const offers =
      action === 'make-live'
        ? (early === undefined || early === WAITS ? await offersStop(data, version, { offersDiffer }) : early)
        : wayBack ? null : await offersStop(data, version, { back: true });
    try {
      deployment = await ask();
    } catch (error) {
      const refusedThisVersion = error instanceof CloudflareError && [400, 404, 409, 422].includes(error.status);
      if (reuploaded || !refusedThisVersion) throw error;
      log(`Cloudflare would not deploy its copy of version ${version.number}; sending our copy again`);
      await sendAgain();
      tokenGate();
      deployment = await ask();
    }
    await noteSwitch(data, version, {
      action,
      from,
      cloudflareVersionId: lastUpload(version).versionId,
      deploymentId: deployment.id ?? null,
      reuploaded,
    });
    log(`Version ${version.number} is live`);
    return { ...describe(data, version), from, reuploaded, workersDevUrl: data.worker?.workersDevUrl ?? null, ...(offers === null ? {} : { offers }) };
  }

  // What a switch command answers when it finds that it was run before, cut
  // off, and made by Cloudflare all the same: the switch as it stands, with
  // nothing sent again. So a command repeated after an error does not switch
  // twice, and a repeated "back" does not undo the going back.
  function alreadyDone(data, was) {
    const version = findVersion(data, was.to);
    log(`Version ${version.number} is live: the earlier run had made the switch, so nothing more was sent`);
    return { ...describe(data, version), from: was.from, reuploaded: was.reuploaded, alreadyDone: true, workersDevUrl: data.worker?.workersDevUrl ?? null };
  }

  // A "back" that was cut off and that Cloudflare had made is answered "done"
  // once: to the same command run again after the error. That answer is noted
  // on the history entry. A plain "back" after that is refused, and changes
  // nothing: "done" a second time could be read as "went back once more", and
  // going on to "the version before" would undo the going back.
  async function answerRepeatedBack(data, entry) {
    if (entry.repeatAnswered === true) {
      throw new Error(
        `The last "back" of site "${settings.site}" was cut off, Cloudflare had made it, and the same command run again has been answered: version ${entry.to} is live, and nothing was changed now. ` +
          `A plain "back" goes no further from here. Name the version, with "live <n>" or "back --to <n>".`,
      );
    }
    entry.repeatAnswered = true;
    await record.write(data);
    return alreadyDone(data, { to: entry.to, from: entry.from, reuploaded: entry.reuploaded });
  }

  // The same for a command that names its version, "live n" or "back --to n",
  // run again after a cut: if the switch that it finds made was a "back", the
  // answer "done" is noted here too. A plain "back" after it is then refused,
  // and not answered "done" a second time.
  async function answerRepeatedNamed(data, was) {
    const last = data.history.at(-1);
    if (last?.recovered === true && last.action === 'take-back' && last.to === was.to && last.repeatAnswered !== true) {
      last.repeatAnswered = true;
      await record.write(data);
    }
    return alreadyDone(data, was);
  }

  // The offers. A version that is linked to the lead store and keeps the
  // site's list of offers (offers.js) goes live only while the store's list
  // of the site's offers is the same: a key that the store lacks is kept as
  // the sender's word and brings no download, and a download goes out only
  // where the store has its file. Asked once the token is settled, right
  // before the switch: the store's list is read, nothing more, every
  // difference is named, and nothing is switched. offersDiffer
  // says to go live all the same, also when the store's list cannot be read.
  // Answers what goes into the answer: "same", "not compared" (the version
  // keeps no list) or the keys that differ; null for a version with no store.
  //
  // "live" asks, and "back" to a version that was never live. The way back to
  // a version that was live does not wait on the store. noSiteWaits: a store
  // that has no such site answers WAITS, and nothing is compared yet.
  async function offersStop(data, version, { offersDiffer = false, noSiteWaits = false, back = false } = {}) {
    if (!version.shape.leadStore || version.draft === true) return null;
    const service = version.shape.leadStore.service;
    if (!Array.isArray(version.leadOffers)) {
      log(`Version ${version.number} keeps no list of the site's offers (its build named none in ${BUILD_JSON}), so it was not held to the lead store's list. A build of the generator names them.`);
      return 'not compared';
    }
    if (data.worker) assertSameWorker(data.worker, settings);
    let store;
    try {
      store = await readOffers(service);
    } catch (error) {
      // The first look leaves a store that cannot be read to the second, once
      // the token is settled: a store with no token for the site is the
      // first thing to say.
      if (noSiteWaits) return WAITS;
      if (offersDiffer) {
        log(`The lead store's list of the site's offers could not be read (${error.message}). Version ${version.number} goes live all the same, as ${OFFERS_DIFFER_FLAG} says, with its offers not compared.`);
        return 'not compared';
      }
      throw new OffersRefused(
        `Version ${version.number} of site "${settings.site}" was not made live: the lead store's list of the site's offers could not be read (${error.message}), so whether a form's offer comes to anything there cannot be told. ` +
          `Nothing was switched. Run it again once the store can be read, or ${back ? `go to it with "live ${version.number} ${OFFERS_DIFFER_FLAG}"` : `say ${OFFERS_DIFFER_FLAG}`} to go live with the offers not compared.`,
      );
    }
    if (store === null && noSiteWaits) return WAITS;
    const diff = compareOffers(version.leadOffers, store ?? {});
    if (diff.same) {
      log(`The lead store's list of the site's offers is the version's own (${version.leadOffers.length === 1 ? 'one offer' : `${version.leadOffers.length} offers`}).`);
      return 'same';
    }
    const words = `${store === null ? `The lead store has no site "${settings.site}", so it has none of its offers. ` : ''}${sayOffers(diff)}`;
    if (offersDiffer) {
      log(`${words} Version ${version.number} goes live all the same, as ${OFFERS_DIFFER_FLAG} says.`);
      return offersField(diff);
    }
    throw new OffersRefused(
      `Version ${version.number} of site "${settings.site}" was not made live: its offers and the lead store's list of the site's offers differ. ${words} ` +
        `Nothing was switched. To put the build's list in place of the store's: "publisher store-admin set-offers ${settings.site} <the build folder>". To change the site's own list: its settings, then build and publish again. ${back ? `"live ${version.number} ${OFFERS_DIFFER_FLAG}"` : OFFERS_DIFFER_FLAG} goes live all the same.`,
    );
  }

  // withoutToken: go live even if the version's form has no token for the
  // lead store, and so keeps nothing. offersDiffer: go live even if the
  // version's offers and the lead store's list of them differ.
  async function makeLive(number, { message = '', force = false, withoutToken = false, offersDiffer = false } = {}) {
    return record.withLock(async () => {
      const data = await readRecord();
      const version = findVersion(data, number);
      // Before the Worker is looked at, or made: a draft stops here with
      // nothing asked of Cloudflare.
      await draftStop(data, version, 'make-live');
      // A version that was saved and never reached Cloudflare is sent before
      // it is switched to, and a site that has no Worker yet gets one for it.
      // If the version names a lead store, the store is looked up before
      // either: with no store on the account the version could not go up, and
      // an empty Worker and its files would be left behind for nothing. No
      // word opens this: "--form-without-token" is about the token.
      const seen = new Set();
      // The offers, before anything is made or sent: the store's list is only
      // read. A store that has no site yet, or cannot be read, is left to the
      // stop for the token, which comes first; the lists are compared then.
      // That second look can come after a copy went up for the token.
      const early = await offersStop(data, version, { offersDiffer, noSiteWaits: true });
      if (version.shape.leadStore && !lastUpload(version)) {
        // Held to its Worker before any call, as everywhere.
        if (data.worker) assertSameWorker(data.worker, settings);
        await leadStoreMustBeThere(version.shape.leadStore.service, seen, { version });
      }
      await ensureWorker(data);
      // The command names its version, so a cut-off switch that left something
      // unexpected live does not stop it.
      const was = data.pending;
      if (was && (await settle(data, { onOther: 'drop' })) === 'made' && was.to === number) return answerRepeatedNamed(data, was);
      return switchTo(data, version, 'make-live', { message, force, withoutToken, offersDiffer, seen, early });
    });
  }

  async function takeBack({ to = null, message = '', force = false } = {}) {
    return record.withLock(async () => {
      const data = await readRecord();
      if (!data.live && !data.pending) throw new Error(`Site "${settings.site}" has no live version to take back`);
      // A version that is named is looked at before the Worker is: a draft
      // stops here with nothing asked of Cloudflare. The version before, when
      // none is named, is looked at in switchTo, once it is known: by then the
      // Worker and what is live have been read, and nothing sent or switched.
      const named = to === null ? null : data.versions.find((entry) => entry.number === to);
      if (named) await draftStop(data, named, 'take-back');
      await ensureWorker(data);
      let target = to;
      if (target === null) {
        // "The version before" is read from the record's history, so the
        // record must agree with Cloudflare first: what is live is read, a
        // cut-off switch is settled, and if the two still differ the run stops
        // rather than go back to the wrong version.
        const deployed = await client.currentDeployment(workerName);
        const was = data.pending;
        if (was && (await settle(data, { deployed, onOther: 'throw' })) === 'made' && was.action === 'take-back') {
          return answerRepeatedBack(data, data.history.at(-1));
        }
        if (!data.live) throw new Error(`Site "${settings.site}" has no live version to take back`);
        if ((deployed?.versions?.length ?? 0) !== 1 || wholeVersionOf(deployed) !== data.live.cloudflareVersionId) {
          throw new Error(
            `Cloudflare serves another version of site "${settings.site}" than this record has as live (version ${data.live.number}), so "the version before" is not known. ` +
              'Look with "status", then name the version to go back to.',
          );
        }
        // A "back" that was cut off and found made, by "status" or by another
        // command in between, has been done: a second "back", as one runs
        // after an error, must not undo it and go forward again.
        const last = data.history.at(-1);
        if (last?.recovered === true && last.action === 'take-back' && last.to === data.live.number) {
          if (last.repeatAnswered !== true) {
            log(`The last "back" was cut off, and Cloudflare had made it: version ${last.to} is live. To go on from here, name the version, with "live" or "back --to"`);
          }
          return answerRepeatedBack(data, last);
        }
        // The version that was live just before the one that is live now.
        const arrival = [...data.history].reverse().find((entry) => entry.to === data.live.number && entry.from !== entry.to);
        if (!arrival || arrival.from === null) {
          throw new Error(`Site "${settings.site}" has no earlier live version to go back to`);
        }
        target = arrival.from;
      } else {
        const was = data.pending;
        if (was && (await settle(data, { onOther: 'drop' })) === 'made' && was.to === target) return answerRepeatedNamed(data, was);
        if (!data.live) throw new Error(`Site "${settings.site}" has no live version to take back`);
        if (target === data.live.number) {
          // "The live one already" is said from what Cloudflare serves, not
          // from the record alone: if somebody switched the site elsewhere,
          // the named version is what the command asks for, and it goes.
          const deployed = await client.currentDeployment(workerName);
          if ((deployed?.versions?.length ?? 0) === 1 && wholeVersionOf(deployed) === data.live.cloudflareVersionId) {
            throw new Error(`Version ${target} is the live one already`);
          }
          log(`This record has version ${target} as live, and Cloudflare serves something else; switching to version ${target}`);
        }
      }
      return switchTo(data, findVersion(data, target), 'take-back', { message, force });
    });
  }

  async function listVersions() {
    const data = await readHeld();
    return data.versions.map((version) => describe(data, version));
  }

  async function history() {
    return (await readHeld()).history;
  }

  // Compares our record with what Cloudflare says is deployed. It changes
  // nothing at Cloudflare. If an earlier switch was cut off, it settles the
  // record from what it reads, where that is certain.
  async function status() {
    let data = await readRecord();
    if (!data.worker) throw new Error(`The record of site "${settings.site}" names no Worker yet: nothing has been published from it`);
    assertSameWorker(data.worker, settings);
    await sameWorkerAgain({ client, settings, recorded: data.worker });
    const deployed = await client.currentDeployment(workerName);
    if (data.pending) {
      data = await record.withLock(async () => {
        const fresh = await readRecord();
        await settle(fresh, { deployed, onOther: 'keep' });
        return fresh;
      });
    }
    const split = (deployed?.versions?.length ?? 0) > 1;
    const cloudflareVersionId = wholeVersionOf(deployed);
    const ours = data.versions.find((version) => version.cloudflare.some((entry) => entry.versionId === cloudflareVersionId));
    // The publisher never makes a draft live. Somebody else can, at Cloudflare
    // itself, and then this is where it shows.
    // That is: when what is served, whole or as a share of the traffic, is a
    // copy that this record sent up as a draft. A copy of a draft that
    // Cloudflare's own tool made has an id the record does not know, and shows
    // here as "not in step"; for a site with a lead store, the log then names
    // the upload that such a copy would have been made from.
    const served = new Set((deployed?.versions ?? []).map((entry) => entry.version_id));
    const liveDraft = data.versions.find((version) => version.draft === true && version.cloudflare.some((entry) => served.has(entry.versionId)));
    const draftIsLive = Boolean(liveDraft);
    if (draftIsLive) {
      log(
        `Cloudflare serves version ${liveDraft.number} of site "${settings.site}", which is a draft: visitors get its draft strip, and search engines are kept out. ` +
          'The publisher did not make it live. Make the version live that should be, with "live <n>".',
      );
    }
    // For a site with a lead store: how the copy that Cloudflare serves
    // stands to the store's token, as the record noted it when that copy went
    // up. "In step" says only that the record and Cloudflare name the same
    // copy; whether that copy's form keeps an enquiry is this.
    const servedUpload = ours?.cloudflare.find((entry) => entry.versionId === cloudflareVersionId) ?? null;
    const store = (ours ?? data.versions.find((version) => version.number === data.live?.number))?.shape.leadStore?.service ?? null;
    const newest = ours ? lastUpload(ours) : null;
    const newerCopyNotLive = Boolean(ours) && newest.versionId !== cloudflareVersionId;
    if (store && servedUpload && servedUpload.leadStoreToken !== TOKEN_CARRIED) {
      log(
        (servedUpload.leadStoreToken === TOKEN_NOT_SET
          ? `Cloudflare serves a copy of version ${ours.number} that went up without a token for the lead store "${store}": its form tells each visitor to write to you directly, and keeps nothing. `
          : `Cloudflare serves a copy of version ${ours.number} that is not known to have a token for the lead store "${store}": if it has none, its form tells each visitor to write to you directly, and keeps nothing. `) +
          (newerCopyNotLive && newest.leadStoreToken === TOKEN_CARRIED
            ? `A newer copy of version ${ours.number} carries the token and is not live: "live ${ours.number}" switches to it.`
            : `${howToSetToken}. Then run "live ${ours.number}".`),
      );
    } else if (newerCopyNotLive) {
      log(
        `Cloudflare serves an older copy of version ${ours.number}: a newer copy of it is at Cloudflare and is not live. ` +
          (store && servedUpload && newest.leadStoreToken !== TOKEN_CARRIED
            ? `The copy that is served carries the token for the lead store, and the newer one ${newest.leadStoreToken === TOKEN_NOT_SET ? 'has none' : 'is not known to carry it'}: nothing needs doing. "live ${ours.number}" would ask Cloudflare for the token once more, and stop if there is none.`
            : `"live ${ours.number}" switches to it.`),
      );
    }
    // Something is live that this record did not send. The record cannot say
    // what it is. It can say what one common way there would have made live:
    // a secret set with the command that also deploys makes a new version
    // from the most recently uploaded one, and makes that live.
    // Said only for a site that has a lead store, since its token is the
    // secret that gets set.
    const unknownIsLive = !split && cloudflareVersionId !== null && !ours;
    const last = uploadsInOrder(data).at(-1)?.version ?? null;
    if (unknownIsLive && last && data.versions.some((version) => version.shape.leadStore)) {
      log(
        `Cloudflare serves a version of site "${settings.site}" that this record did not send. ` +
          `If the lead store's token was set with a command that also deploys (the readme names it), what is live is a copy of the most recent upload with the secret added: by this record that upload was version ${last.number}` +
          (last.draft === true ? ', which is a draft. Then visitors get a draft, and this record cannot see it. ' : '. ') +
          'Make the version live that should be, with "live <n>".',
      );
    }
    return {
      recordLive: data.live?.number ?? null,
      recordCloudflareVersionId: data.live?.cloudflareVersionId ?? null,
      cloudflareVersionId,
      cloudflareVersionIsOurVersion: ours?.number ?? null,
      split,
      inStep: !split && !data.pending && (data.live?.cloudflareVersionId ?? null) === cloudflareVersionId,
      unsettledSwitchTo: data.pending?.to ?? null,
      ...(draftIsLive ? { draftIsLive: true } : {}),
      // Only when Cloudflare serves, whole, a version that is ours and has a
      // newer copy that is not the one served.
      ...(newerCopyNotLive ? { newerCopyNotLive: true } : {}),
      // Only for a site with a lead store. token: of the copy that is served;
      // null when Cloudflare serves nothing, a split, or a version that this
      // record did not send, so that nobody here knows. Left out when the
      // record has nothing live either and Cloudflare serves nothing of ours.
      ...(store ? { leadStore: { service: store, token: servedUpload?.leadStoreToken ?? null } } : {}),
    };
  }

  // Fetches every file of version n from an address and compares the bytes
  // with our copy. "Byte for byte the earlier one" is this returning ok.
  async function verify(number, { baseUrl, fetch: fetcher = globalThis.fetch } = {}) {
    if (!baseUrl) throw new Error('verify needs the address to check, like "https://www.example.com"');
    const data = await readHeld();
    const version = findVersion(data, number);
    const build = await record.readBuild(number);
    const mismatches = [];
    for (const file of build.files) {
      const address = new URL(servedPath(file.path, version.shape.htmlHandling), baseUrl).href;
      let found;
      try {
        const response = await fetcher(address, { redirect: 'follow', headers: { 'user-agent': VERIFY_AGENT } });
        const bytes = Buffer.from(await response.arrayBuffer());
        found = { status: response.status, sha256: sha256Hex(bytes), size: bytes.length };
      } catch (error) {
        found = { status: null, error: error.message };
      }
      // A not-found page is the one file that may rightly come with a 404.
      const statuses = file.path.endsWith('/404.html') ? [200, 404] : [200];
      if (!statuses.includes(found.status) || found.sha256 !== file.sha256) {
        mismatches.push({ path: file.path, address, expected: { sha256: file.sha256, size: file.size }, found });
      }
    }
    return { ok: mismatches.length === 0, version: number, digest: version.digest, checked: build.files.length, mismatches };
  }

  // Writes build n back to a folder from our copy: the files, and the two
  // rule files if the build had them. The copy is checked against the
  // version's digest first, and every path is held inside the target folder,
  // so a record that was tampered with cannot write elsewhere.
  async function exportBuild(number, targetDir) {
    const data = await readHeld();
    const version = findVersion(data, number);
    const build = await record.readBuild(number);
    const digest = buildDigest({ files: build.files, special: version.special, workerSource: build.worker, shape: version.shape, draft: version.draft === true, offers: version.leadOffers ?? null });
    if (digest !== version.digest) {
      throw new Error(`Our copy of version ${number} no longer matches its digest; the record is damaged and nothing was written`);
    }
    const root = resolve(targetDir);
    // Into a new or an empty folder only: a link planted in the target could
    // lead a file out of it.
    const there = await lstat(root).catch(() => null);
    if (there && !there.isDirectory()) throw new Error(`"${targetDir}" is not a folder; "export" writes into a new or an empty folder`);
    if (there && (await readdir(root)).length > 0) throw new Error(`"${targetDir}" is not empty; "export" writes into a new or an empty folder`);
    const inside = (name) => {
      const target = resolve(root, name);
      if (target !== root && !target.startsWith(root + sep)) throw new Error(`"${name}" would be written outside "${targetDir}"; the record is damaged`);
      return target;
    };
    for (const name of Object.keys(version.special)) {
      if (!SPECIAL_FILES.includes(name)) throw new Error(`"${name}" is not a rule file; the record is damaged`);
    }
    for (const file of build.files) {
      const target = inside(file.path.slice(1));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await record.readBlob(file.sha256));
    }
    for (const [name, text] of Object.entries(version.special)) await writeFile(inside(name), text);
    // What is written is the pages. Whether the version is a draft is in the
    // record, and in no file of the folder unless its pages carry the strip:
    // so it is said here.
    if (version.draft === true) log(`Version ${number} is a draft. The folder holds its files and no build.json, so nothing beside the folder says so.`);
    return { version: number, files: build.files.length, ...(version.draft === true ? { draft: true } : {}) };
  }

  // Routes host names to the site's Worker, as Custom Domains: the site's own
  // host, and the twin with or without "www.", and an old site's hosts, so
  // that an old address on any of them still reaches the site and its
  // redirects. Only once something is live, and only for the Worker the record
  // holds. A host that is attached to another Worker of the account is refused
  // by name, and nothing is moved off it.
  //
  // canonical names the host that is the site's own, the one its pages name
  // as their address. Every other host then sends each request on, with a 301,
  // to the same path on that host, by a redirect rule in its zone (hosts.js),
  // so that search engines see one site, and an old path on the other host
  // reaches its new page through the canonical host's _redirects. Without
  // canonical every host serves the site as it is, as before.
  //
  // The record keeps the hosts attached, the canonical one, and the redirects.
  async function attachHosts(hosts, { zoneId = null, canonical = null } = {}) {
    const plan = planHosts(hosts, { canonical });
    const wanted = plan.hosts;
    const data = await readHeld();
    if (!data.worker) throw new Error(`The record of site "${settings.site}" names no Worker yet: publish and make a version live first`);
    if (!data.live) throw new Error(`Nothing of site "${settings.site}" is live yet: a host name is attached once a version is live, so that it never shows an empty Worker`);
    await sameWorkerAgain({ client, settings, recorded: data.worker });
    const taken = new Map((await client.listDomains()).map((d) => [String(d.hostname).toLowerCase(), d.service]));
    const elsewhere = wanted.filter((h) => taken.has(h) && taken.get(h) !== workerName);
    if (elsewhere.length) throw new Error(`${elsewhere.map((h) => `"${h}" is attached to the Worker "${taken.get(h)}"`).join('; ')}. Nothing was attached: a person decides whether to move it`);
    // The zones of the hosts that are sent on, found before anything is attached, so that a
    // host whose zone is not on the account stops the run with nothing changed.
    const zones = new Map(); // zone id -> { name, rules: [] }
    for (const move of plan.redirects) {
      const zone = await client.zoneOf(move.from);
      if (!zone) throw new Error(`No zone of this Cloudflare account holds "${move.from}", so it cannot be sent on to "${move.to}". Nothing was attached: add the domain to the account first`);
      if (!zones.has(zone.id)) zones.set(zone.id, { name: zone.name, rules: [] });
      zones.get(zone.id).rules.push(redirectRule(move, settings.site));
    }
    const attached = [];
    for (const host of wanted) {
      if (taken.get(host) !== workerName) await client.attachDomain(host, workerName, { zoneId });
      attached.push(host);
    }
    // The redirect rules, zone by zone: every rule the zone had is sent back with ours.
    const redirected = [];
    for (const [id, zone] of zones) {
      const existing = await client.redirectRules(id);
      if (!holdsOurRules(existing, zone.rules)) await client.setRedirectRules(id, withOurRules(existing, zone.rules));
      for (const rule of zone.rules) redirected.push({ from: plan.redirects.find((m) => rule.ref === refFor(m.from)).from, to: plan.canonical, zone: zone.name });
    }
    await record.withLock(async () => {
      const fresh = await readRecord();
      fresh.hosts = [...new Set([...(fresh.hosts ?? []), ...attached])];
      if (plan.canonical) {
        fresh.canonicalHost = plan.canonical;
        const kept = (fresh.hostRedirects ?? []).filter((r) => !redirected.some((x) => x.from === r.from));
        fresh.hostRedirects = [...kept, ...redirected.map(({ from, to }) => ({ from, to }))];
      }
      await record.write(fresh);
    });
    log(`Host names of site "${settings.site}" now reach the Worker "${workerName}": ${attached.join(', ')}`);
    if (redirected.length) log(`${redirected.map((r) => r.from).join(', ')} ${redirected.length === 1 ? 'sends' : 'send'} every address on to the same path on ${plan.canonical}, with a 301`);
    return { hosts: attached, canonical: plan.canonical, redirects: redirected.map(({ from, to }) => ({ from, to })) };
  }

  return { publish, previewUrl, makeLive, takeBack, listVersions, history, status, verify, exportBuild, attachHosts };
}

// The address a file is served at, under Cloudflare's html_handling setting.
export function servedPath(path, htmlHandling) {
  if (htmlHandling === 'none' || !path.endsWith('.html')) return path;
  if (path.endsWith('/index.html')) {
    const folder = path.slice(0, -'index.html'.length);
    return htmlHandling === 'drop-trailing-slash' && folder !== '/' ? folder.slice(0, -1) : folder;
  }
  const bare = path.slice(0, -'.html'.length);
  return htmlHandling === 'force-trailing-slash' ? `${bare}/` : bare;
}
