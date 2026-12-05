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
// For a site whose settings name a lead store, every version names the link
// to it, and Cloudflare carries the store's token over from the version
// before (lead-store-link.js). A first version has none to carry: it goes up
// without, and says so. Once the token is set at Cloudflare, "live" (or
// "publish" again) sends the same copy once more, and it carries it. "live"
// stops at a version that would go live with a form that keeps nothing,
// unless it is told to go on.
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
import { LEAD_STORE_TOKEN_BINDING, TOKEN_CARRIED, TOKEN_NOT_SET } from './lead-store-link.js';
import { MAX_FILES, SPECIAL_FILES } from './cloudflare-rules.js';
import { CloudflareError } from './cloudflare-client.js';
import { scrub } from './redact.js';
import { assertSameWorker, firstWorker, sameWorkerAgain, certainlyNotDone, NotThisSitesWorker } from './worker.js';
import { carriesDraftStrip, draftGate, draftWordOf, isPage, refuseDraftSwitch } from './draft.js';

const VERIFY_AGENT = 'ai-website-publisher/0.1 (checks that a site serves the files of its build)';

export function createPublisher({ settings, stateDir, client, clock = () => new Date(), log = () => {}, secrets = () => [] }) {
  const record = openRecord({ stateDir, site: settings.site, clock });
  const workerName = settings.workerName;

  const findVersion = (data, number) => {
    const version = data.versions.find((entry) => entry.number === number);
    if (!version) throw new Error(`Site "${settings.site}" has no version ${number}`);
    return version;
  };
  const lastUpload = (version) => version.cloudflare.at(-1) ?? null;
  // A version that is linked to the lead store, and whose copy at Cloudflare
  // went up while the Worker had no token for the store (or never went up).
  const waitsForToken = (version) => Boolean(version.shape.leadStore) && lastUpload(version)?.leadStoreToken !== TOKEN_CARRIED;
  const howToSetToken = `Set it at Cloudflare as the secret ${LEAD_STORE_TOKEN_BINDING} of the Worker "${workerName}"; the readme says how. The publisher never takes the token itself`;

  // For the commands that only read our record: it is read, and held to its
  // Worker like everywhere else, so that settings which name another Worker
  // or account get no answer from this site's record.
  async function readHeld() {
    const data = await record.read();
    if (data.worker) assertSameWorker(data.worker, settings);
    return data;
  }

  function describe(data, version, extra = {}) {
    const upload = lastUpload(version);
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
      live: data.live?.number === version.number,
      cloudflareVersionId: upload?.versionId ?? null,
      previewUrl: upload?.urls?.[0] ?? null,
      // Only for a site that names a lead store: the store, and whether the
      // copy at Cloudflare carries the site's token for it.
      ...(version.shape.leadStore ? { leadStore: { service: version.shape.leadStore.service, token: upload?.leadStoreToken ?? null } } : {}),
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
    const refuse = (how) => refuseDraftSwitch({ site: settings.site, number: version.number, action, how, leadStore });
    if (version.draft === true) refuse(`It went up to be looked at and for nothing else; "list" shows it as a draft.`);
    if (action === 'take-back' && data.history.some((entry) => entry.to === version.number)) return;
    let pages;
    const marked = [];
    try {
      pages = (await record.readBuild(version.number)).files.filter((file) => isPage(file.path));
      for (const file of pages) if (carriesDraftStrip(await record.readBlob(file.sha256))) marked.push(file.path);
    } catch (error) {
      throw new Error(
        `Whether version ${version.number} of site "${settings.site}" is a draft cannot be told, so nothing was switched: the record has no word on it, and our own copy of its pages could not be read (${error.message}). ` +
          'Publish the build again, and make that version live.',
      );
    }
    if (marked.length > 0) {
      refuse(
        `The record has no word on whether it is one, and ${marked.length} of the ${pages.length} pages of our copy carry the draft strip (${marked.slice(0, 3).join(', ')}${marked.length > 3 ? ` and ${marked.length - 3} more` : ''}).`,
      );
    }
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
          ? ` It is linked to the lead store "${version.shape.leadStore.service}" like any version: once the Worker has the store's token, an enquiry sent from the draft's form is kept in the real store.`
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

  // The lead store that the settings name must be on the account before a
  // version is linked to it. Looked at, never changed: it is not this site's.
  async function leadStoreMustBeThere() {
    const { service } = settings.leadStore;
    if (await client.workerIsThere(service)) return;
    throw new Error(
      `The settings name the lead store "${service}", and this Cloudflare account has no Worker of that name. ` +
        'A site\'s form reaches the store by that name, so nothing was sent and nothing was created. Put the lead store there first, or correct "leadStore.service" in the settings.',
    );
  }

  // Sends version n from our own copy, and notes Cloudflare's id for it.
  // tokenOrNothing: for a copy that is sent again only so that it carries the
  // lead store's token. If Cloudflare has none to carry, nothing goes up, and
  // the answer is null.
  async function send(data, version, { tokenOrNothing = false } = {}) {
    const build = await record.readBuild(version.number);
    // What goes up must be what was saved: the copy is checked against the
    // version's digest here, and each file against its own hash as it is read.
    const digest = buildDigest({ files: build.files, special: version.special, workerSource: build.worker, shape: version.shape, draft: version.draft === true });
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
    });
    if (result.versionId === null) return null;
    version.cloudflare.push({
      versionId: result.versionId,
      versionNumber: result.versionNumber,
      urls: result.urls,
      uploadedAt: record.now(),
      filesSent: result.sent,
      filesReused: result.reused,
      // Whether this copy carries the lead store's token: "carried" or "not
      // set". Never the token, which the publisher does not have.
      ...(version.shape.leadStore ? { leadStoreToken: result.leadStoreToken } : {}),
    });
    version.status = 'uploaded';
    await record.write(data);
    log(`Version ${version.number} is on Cloudflare (${result.sent} files sent, ${result.reused} already there)`);
    if (result.leadStoreToken === TOKEN_NOT_SET) {
      log(
        `Version ${version.number} went up without a token for the lead store "${version.shape.leadStore.service}": Cloudflare had none to carry over from the version before. ` +
          `As it stands, its form tells each visitor to write to you directly, and keeps nothing. ${howToSetToken}. ` +
          `Then run "live ${version.number}": the version goes up once more and carries it.`,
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
    const { files, special, draftPages, pageCount } = await readBuild(buildDir, {
      maxFiles: limit,
      tooMany: `a ${settings.plan} Cloudflare plan takes ${limit} files a version`,
    });
    const word = await draftWordOf({ buildDir, draftPages, pageCount });
    const draft = draftGate(word, {
      site: settings.site,
      asked: draftForPreview === true,
      happened: 'nothing was saved and nothing was sent',
      leadStore: settings.leadStore?.service ?? null,
    });
    const shape = shapeOf(settings);
    const digest = buildDigest({ files, special, workerSource: settings.worker.source, shape, draft });

    return record.withLock(async () => {
      const data = await record.read();
      // Held to its Worker before anything is saved or sent.
      if (data.worker) assertSameWorker(data.worker, settings);
      const latest = data.versions.at(-1);
      if (latest && latest.digest === digest && latest.status === 'uploaded') {
        if (!waitsForToken(latest)) {
          log(`This build is the same as version ${latest.number}; nothing was sent`);
          if (draft) sayDraft(latest);
          return describe(data, latest, { unchanged: true });
        }
        // The same build, and its copy at Cloudflare went up while the Worker
        // had no token for the lead store. Publishing it again asks: is there
        // one now? If so the same copy goes up once more and carries it. If
        // not, nothing goes up.
        await ensureWorker(data);
        if (data.pending) await settle(data, { onOther: 'drop' });
        const again = await send(data, latest, { tokenOrNothing: true });
        if (!again) {
          log(`This build is the same as version ${latest.number}, and the Worker still has no token for the lead store; nothing was sent. ${howToSetToken}.`);
          if (draft) sayDraft(latest);
          return describe(data, latest, { unchanged: true });
        }
        log(`This build is the same as version ${latest.number}. The Worker has a token for the lead store now, so version ${latest.number} went up once more and carries it`);
        if (draft) sayDraft(latest);
        return describe(data, latest, { unchanged: true, sentAgain: true, filesSent: again.sent, filesReused: again.reused });
      }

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
          special,
          status: 'saved',
          cloudflare: [],
        };
        data.versions.push(version);
        await record.write(data);
      }

      // Before the site's own Worker is looked up or created: a publish that
      // stops for a missing lead store has changed nothing at Cloudflare.
      if (settings.leadStore) await leadStoreMustBeThere();
      await ensureWorker(data);
      if (data.pending) await settle(data, { onOther: 'drop' });
      const sent = await send(data, version);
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
  // A version that is linked to the lead store, and whose copy went up while
  // the Worker had no token for the store, is sent again first if there is a
  // token now: the only way to learn that is to ask Cloudflare to carry it
  // over. If there is still none, "make live" stops, unless it was told to go
  // on (withoutToken); "take back" goes on and says so, since a way back must
  // not wait for anything.
  //
  // Before all of that: a version that is a draft is not switched to.
  async function switchTo(data, version, action, { message, force, withoutToken = false }) {
    await draftStop(data, version, action);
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
      if (!(await send(data, version, { tokenOrNothing }))) {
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
    const held = lastUpload(version);
    if (!held || !(await client.versionExists(workerName, held.versionId))) {
      log(`Cloudflare does not hold version ${version.number}; sending our copy again`);
      await sendAgain();
      askedForToken = true;
    }
    if (waitsForToken(version) && !askedForToken) {
      log(`Version ${version.number} went up while this Worker had no token for the lead store; asking Cloudflare whether there is one to carry over now`);
      if (await sendAgain({ tokenOrNothing: true })) log(`The Worker has a token for the lead store now: version ${version.number} went up once more and carries it`);
    }
    // Looked at before each time Cloudflare is asked for the switch.
    const tokenGate = () => {
      if (!waitsForToken(version)) return;
      const store = version.shape.leadStore.service;
      if (action === 'make-live' && !withoutToken) {
        throw new Error(
          `Version ${version.number} was not made live: its form could keep no enquiry. The Worker "${workerName}" has no token for the lead store "${store}", so Cloudflare had none to carry into the version. ` +
            `${howToSetToken}. Then run this again. ` +
            'To go live without it, say so in so many words ("--form-without-token"): the form then tells each visitor to write to you directly, and keeps nothing.',
        );
      }
      log(`Version ${version.number} goes live without a token for the lead store "${store}": its form tells each visitor to write to you directly, and keeps nothing. ${howToSetToken}.`);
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
    return { ...describe(data, version), from, reuploaded, workersDevUrl: data.worker?.workersDevUrl ?? null };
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

  // withoutToken: go live even if the version's form has no token for the
  // lead store, and so keeps nothing.
  async function makeLive(number, { message = '', force = false, withoutToken = false } = {}) {
    return record.withLock(async () => {
      const data = await record.read();
      const version = findVersion(data, number);
      // Before the Worker is looked at, or made: a draft stops here with
      // nothing asked of Cloudflare.
      await draftStop(data, version, 'make-live');
      await ensureWorker(data);
      // The command names its version, so a cut-off switch that left something
      // unexpected live does not stop it.
      const was = data.pending;
      if (was && (await settle(data, { onOther: 'drop' })) === 'made' && was.to === number) return answerRepeatedNamed(data, was);
      return switchTo(data, version, 'make-live', { message, force, withoutToken });
    });
  }

  async function takeBack({ to = null, message = '', force = false } = {}) {
    return record.withLock(async () => {
      const data = await record.read();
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
    let data = await record.read();
    if (!data.worker) throw new Error(`The record of site "${settings.site}" names no Worker yet: nothing has been published from it`);
    assertSameWorker(data.worker, settings);
    await sameWorkerAgain({ client, settings, recorded: data.worker });
    const deployed = await client.currentDeployment(workerName);
    if (data.pending) {
      data = await record.withLock(async () => {
        const fresh = await record.read();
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
    // here only as "not in step".
    const served = new Set((deployed?.versions ?? []).map((entry) => entry.version_id));
    const liveDraft = data.versions.find((version) => version.draft === true && version.cloudflare.some((entry) => served.has(entry.versionId)));
    const draftIsLive = Boolean(liveDraft);
    if (draftIsLive) {
      log(
        `Cloudflare serves version ${liveDraft.number} of site "${settings.site}", which is a draft: visitors get its draft strip, and search engines are kept out. ` +
          'The publisher did not make it live. Make the version live that should be, with "live <n>".',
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
    const digest = buildDigest({ files: build.files, special: version.special, workerSource: build.worker, shape: version.shape, draft: version.draft === true });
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

  return { publish, previewUrl, makeLive, takeBack, listVersions, history, status, verify, exportBuild };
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
