// The dry run: every call that a publish would make, written out, with no
// network and no key.
//
// It runs the same code as a real publish (client and upload), over a
// transport that sends nothing: it notes each call and hands back the answer
// that Cloudflare's pages lead us to expect. It never reads the key's
// environment variable.
//
// A build that is a draft is refused here as a real publish refuses it, with
// nearly the same words and before any call is planned. Told that the draft is wanted
// up for a look, the plan ends where a draft ends: at the version. It holds
// no call that makes it live, since "live" refuses a draft.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readBuild, buildDigest } from './build.js';
import { createCloudflareClient, REAL_API_BASE } from './cloudflare-client.js';
import { sendBuild, shapeOf } from './upload.js';
import { INHERIT_REFUSED, LEAD_STORE_TOKEN_BINDING, TOKEN_CARRIED, TOKEN_NOT_SET, distrustOldCarried } from './lead-store-link.js';
import { openRecord } from './record.js';
import { scrub, TOKEN_VARIABLE } from './redact.js';
import { MAX_FILES, runsWorkerFirst } from './cloudflare-rules.js';
import { assertSameWorker, firstWorker, sameWorkerAgain } from './worker.js';
import { BUILD_JSON, draftGate, draftWordOf, noStripWords } from './draft.js';
import { formGate, formOfBuild, formOptionsOf } from './form-options.js';
import { offersOfBuild } from './offers.js';

const UPLOAD_TOKEN = '<upload token>';
const COMPLETION_TOKEN = '<completion token>';
const VERSION_ID = '<id of the new version>';

export async function planPublish({ buildDir, settings, stateDir = null, apiBase = REAL_API_BASE, message = '', draftForPreview = false }) {
  const { files, special, draftPages, pageCount, draftDocuments, unread, posts, origins } = await readBuild(buildDir, { htmlHandling: settings.htmlHandling });
  // The same stop as a real publish, before anything else is planned.
  const word = await draftWordOf({ buildDir, draftPages, pageCount, draftDocuments, unread });
  const draft = draftGate(word, {
    site: settings.site,
    asked: draftForPreview === true,
    happened: 'nothing is planned, and a real publish would save and send nothing',
    leadStore: settings.leadStore?.service ?? null,
  });
  // The form's options as a publish takes them: from the build where it
  // records them, with the same stop for a go-live setting that says otherwise.
  const happened = 'nothing is planned, and a real publish would save and send nothing';
  const buildForm = formOfBuild(word.buildForm, { happened });
  const { form, notes: formNotes } = formOptionsOf({ settings, buildForm, site: settings.site, happened });
  const withForm = { ...settings, form };
  // Where the form's options came from, when there is something to say of it:
  // the plan's notes say it, as a publish's log does.
  const formSays = [...formNotes];
  if (word.buildForm === undefined && (word.buildJson === 'final' || word.buildJson === 'draft') && !settings.worker.builtIn) {
    formSays.push(`${BUILD_JSON} beside the folder records no form options (a build from before they were recorded), so the form's options are the go-live settings' alone. Build the site again to have them read from the site's own settings.`);
  }
  // And the same stop for a form that the published site would not answer.
  formGate({ site: settings.site, posts, origins, files, special, settings: withForm, buildForm, happened });
  // The site's offers, for a site with a lead store, read as a publish reads them.
  const offers = settings.leadStore ? offersOfBuild(word.buildOffers) : null;
  // What was read about a draft, as the plan's last note.
  const draftNote = draft
    ? `This build is a draft (${word.reasons.join('; ')}), and it was asked for as a preview. It would go up as a version to look at; the record would say that it is a draft, and "live" and "back" refuse it. So the plan ends at the version and holds no call that makes it live. ` +
      (settings.previews ? "The version's address is public to whoever has it." : 'The settings switch version addresses off, so there would be no address to look at it on.') +
      (settings.leadStore ? ` It would go up without the link to the lead store "${settings.leadStore.service}": a form sent from its address tells the visitor to write to you directly, keeps nothing, and reaches no store.` : '')
    : word.buildJson === 'final'
      ? `Not a draft: ${BUILD_JSON} beside the folder says "draft": false, and ${noStripWords(pageCount)}.`
      : `Not a draft, as far as the pages say: ${noStripWords(pageCount)}. There is no ${BUILD_JSON} beside the folder, so the generator's own word on it was not read.`;
  const notes = [];
  const limit = MAX_FILES[settings.plan];
  if (files.length > limit) notes.push(`The build has ${files.length} files; a ${settings.plan} plan takes ${limit} a version. A real publish would stop here.`);

  // What our record says Cloudflare was sent before, if a record was named.
  const sentBefore = new Set();
  let workerKnown = false;
  let recorded = null;
  let unchanged = null;
  let nextNumber = 1;
  // For a site with a lead store: whether the newest copy that our record
  // says went up carried the store's token. Only then does the plan assume
  // that Cloudflare has one to carry over again.
  let tokenCarried = false;
  let unchangedWaitsForToken = false;
  if (stateDir) {
    const record = openRecord({ stateDir, site: settings.site });
    const data = distrustOldCarried(await record.read());
    // The same stop as a real publish: a record is held to its Worker.
    if (data.worker) assertSameWorker(data.worker, settings);
    workerKnown = Boolean(data.worker);
    recorded = data.worker ?? null;
    // As a real publish decides it: the same build as the latest version
    // sends nothing if that one went up, and is taken up under its own number
    // if it was saved and never sent.
    const latest = data.versions.at(-1);
    const same = latest && latest.digest === buildDigest({ files, special, workerSource: settings.worker.source, shape: shapeOf(withForm), draft, offers });
    if (same && latest.status === 'uploaded') unchanged = latest.number;
    const newest = data.versions
      .flatMap((version) => version.cloudflare)
      .sort((a, b) => String(a.uploadedAt).localeCompare(String(b.uploadedAt)))
      .at(-1);
    tokenCarried = newest?.leadStoreToken === TOKEN_CARRIED;
    // A draft is not sent again to pick the token up, as in a real publish.
    unchangedWaitsForToken = unchanged !== null && latest.draft !== true && Boolean(latest.shape.leadStore) && latest.cloudflare.at(-1)?.leadStoreToken !== TOKEN_CARRIED;
    nextNumber = same ? latest.number : (latest?.number ?? 0) + 1;
    for (const version of data.versions.filter((entry) => entry.status === 'uploaded')) {
      for (const file of (await record.readBuild(version.number)).files) sentBefore.add(file.assetHash);
    }
  }

  const calls = [];
  const transport = async (description) => {
    calls.push(description);
    const ok = (result, status = 200) => ({ status, json: { success: true, errors: [], messages: [], result } });
    switch (description.step) {
      case 'look up the Worker':
        // The plan is for the case a real publish goes on from: no Worker of
        // that name, or, when the settings say to adopt one, a Worker that is
        // there with both of its addresses off.
        // For a site whose record names its Worker: that Worker, as recorded.
        // Its addresses stand as the record last noted them.
        if (recorded) return ok({ id: recorded.id, subdomain: { enabled: recorded.workersDev === true, previews_enabled: recorded.previews === true } });
        return settings.adoptWorker
          ? ok({ id: '<id of the Worker>', subdomain: { enabled: false, previews_enabled: false } })
          : { status: 404, json: { success: false, errors: [], messages: [], result: null } };
      case "set the Worker's addresses":
        return ok({ enabled: settings.workersDev, previews_enabled: settings.previews });
      case 'create the Worker':
        return ok({ id: '<id of the new Worker>', subdomain: { enabled: settings.workersDev, previews_enabled: settings.previews } });
      case 'look up the lead store':
        // The plan assumes the lead store that the settings name is there.
        return ok({ id: '<id of the lead store>' });
      case 'register the file list': {
        const wanted = [...new Set(files.map((file) => file.assetHash))].filter((hash) => !sentBefore.has(hash));
        return wanted.length === 0 ? ok({ jwt: COMPLETION_TOKEN, buckets: [] }) : ok({ jwt: UPLOAD_TOKEN, buckets: [wanted] });
      }
      case 'upload files':
        // From here on Cloudflare has these files: a file list registered
        // again in the same run is answered with nothing left to send.
        for (const file of files) sentBefore.add(file.assetHash);
        return ok({ jwt: COMPLETION_TOKEN }, 201);
      case 'create a version':
        // Asked to carry the lead store's token over, Cloudflare refuses when
        // the version before has none: the plan assumes that, unless our
        // record says the newest copy carried one.
        if (!tokenCarried && description.show.bindings.some((binding) => binding.type === 'inherit')) {
          return {
            status: 400,
            json: { success: false, errors: [{ code: INHERIT_REFUSED, message: `inherit binding '${LEAD_STORE_TOKEN_BINDING}' is invalid` }], messages: [], result: null },
          };
        }
        // The answer lists the new version's bindings, and the publisher
        // reads from that list whether the token is in it. The plan assumes
        // that a token which was carried over is listed as a secret.
        return ok({
          id: VERSION_ID,
          number: null,
          urls: [],
          bindings: description.show.bindings.map((binding) => (binding.type === 'inherit' ? { type: 'secret_text', name: binding.name } : binding)),
        });
      case 'make a version live':
        return ok({ id: '<id of the new deployment>' });
      default:
        throw new Error(`The dry run has no answer for "${description.step}"`);
    }
  };

  const client = createCloudflareClient({ accountId: settings.accountId, apiBase, transport, boundary: () => '----publisher-dry-run' });
  if (unchanged !== null) {
    return {
      site: settings.site,
      workerName: settings.workerName,
      version: unchanged,
      unchanged: true,
      files: files.length,
      bytes: files.reduce((sum, file) => sum + file.size, 0),
      filesToSend: 0,
      ...(draft ? { draft: true } : {}),
      calls: [],
      notes: [
        unchangedWaitsForToken
          ? `This build is the same as version ${unchanged}, whose copy at Cloudflare is not known by our record to carry the token for the lead store. A real publish asks Cloudflare to carry it over now: if the Worker has one, the same copy goes up once more and carries it; if Cloudflare refuses for want of one, nothing is sent.`
          : `This build is the same as version ${unchanged}, which our record says went up. A real publish sends nothing.`,
        ...notes,
        ...formSays,
        draftNote,
      ],
    };
  }
  // As a real publish: the lead store is looked up first, before the site's
  // own Worker is looked up or created.
  if (settings.leadStore) await client.workerIsThere(settings.leadStore.service);
  const storeCalls = calls.length;
  if (workerKnown) {
    // As a real publish: an address the settings newly ask for is switched on.
    const addresses = !(recorded.asked?.previews === settings.previews && recorded.asked?.workersDev === settings.workersDev);
    await sameWorkerAgain({ client, settings, recorded, addresses });
  } else await firstWorker({ client, settings });
  const publishCalls = calls.length;
  const sent = await sendBuild({
    client,
    workerName: settings.workerName,
    shape: shapeOf(withForm),
    files,
    special,
    workerSource: settings.worker.source,
    readBytes: (file) => readFile(join(buildDir, file.diskPath)),
    message: message || `Build ${nextNumber}`,
    tag: `build-${nextNumber}`,
    draft,
  });
  const uploadEnd = calls.length;
  // A draft is never made live, so its plan has no such call.
  if (!draft) await client.createDeployment(settings.workerName, { versionId: VERSION_ID, message: `Make live: version ${nextNumber}` });

  if (!workerKnown) {
    const first = stateDir ? 'Our record has no Worker for this site yet' : 'No record was named (--state), so this is planned as a first publish';
    notes.push(
      settings.adoptWorker
        ? `${first}. The settings say to adopt the Worker "${settings.workerName}" ("adoptWorker": true), so the plan assumes it is there, with both addresses off: it is looked up, and an address the settings ask for is switched on. A real publish stops if there is none of that name.`
        : `${first}: the Worker is looked up, and created if it is not there. The plan assumes it is not. If a Worker named "${settings.workerName}" is already on the account, a real publish stops there and changes nothing: this site's record did not create it.`,
    );
  }
  if (workerKnown) {
    notes.push(
      `Our record names the Worker "${settings.workerName}" as this site's own. It is looked up first: a real publish stops if it is gone, or if a Worker of that name now has another id than the record holds.`,
    );
  }
  notes.push(
    sent.reused > 0
      ? `${sent.reused} files went up with an earlier version in our record, so the plan assumes Cloudflare will not ask for them again. It decides that itself when it answers the file list.`
      : 'Cloudflare decides which files it still needs, and how to group them, when it answers the file list. The plan assumes it asks for all of them, in one group.',
  );

  if (settings.worker.paths) {
    const behind = files.filter((file) => runsWorkerFirst(settings.worker.paths, file.path)).map((file) => file.path);
    notes.push(
      behind.length === 0
        ? `The script runs first for ${settings.worker.paths.join(', ')} and for nothing else. No file of the build sits under those paths.`
        : `The script runs first for ${settings.worker.paths.join(', ')}. These files of the build sit under those paths, so the script answers in their place: ${behind.join(', ')}`,
    );
  } else {
    notes.push('The settings name no handler, so the built-in script goes up: it only hands a request to the files.');
  }

  if (settings.leadStore) {
    const store = settings.leadStore.service;
    notes.push(
      `The settings name the lead store "${store}". It is looked up, never changed: a real publish stops, with nothing sent, if the account has no Worker of that name. The plan assumes it is there. ` +
        (draft
          ? 'A version that can go live names the link to it; this one is a draft and names none.'
          : `Every version that can go live names the link to it (${JSON.stringify({ type: 'service', name: 'LEAD_STORE', service: store })}).`),
    );
    notes.push(
      sent.leadStoreToken === TOKEN_NOT_SET
        ? `The store's token is never sent: Cloudflare is asked to carry it over from the version before. ${
            stateDir ? 'Our record shows no copy that carried one' : 'No record was named'
          }, so the plan assumes that Cloudflare refuses (error ${INHERIT_REFUSED}); the file list is then registered again and the version goes up without the token. ` +
          `Until the token is set at Cloudflare, as the secret ${LEAD_STORE_TOKEN_BINDING} of the Worker "${settings.workerName}", the form tells each visitor to write to you directly, and "live" stops unless it is told to go on. The command "store-token" sets it with no person, after the first publish; the readme says how to do it by hand.`
        : `The store's token is never sent: Cloudflare is asked to carry it over from the version before. Our record says the newest copy carried one, so the plan assumes that it does so again, and that its answer lists the token among the new version's bindings. A real publish reads that list: a version whose answer does not show the token is one that "live" stops at.`,
    );
  }

  if (settings.leadStore && !draft) {
    notes.push(
      offers === null
        ? `The build names no offers (no list of them in ${BUILD_JSON} beside the folder), so "live" would compare nothing with the lead store's list of the site's offers.`
        : `The build names ${offers.length === 1 ? 'one offer' : `${offers.length} offers`}${offers.length ? ` (${offers.map((offer) => offer.key).join(', ')})` : ''}. "live" reads the lead store's list of the site's offers and stops while the two differ.`,
    );
  }
  notes.push(...formSays);
  notes.push(draftNote);
  return {
    site: settings.site,
    workerName: settings.workerName,
    version: nextNumber,
    files: files.length,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    filesToSend: sent.sent,
    ...(draft ? { draft: true } : {}),
    calls: calls.map((description, index) => ({
      number: index + 1,
      part: index < uploadEnd ? 'publish' : 'make live',
      setup: index >= storeCalls && index < publishCalls && !workerKnown,
      step: description.step,
      method: description.method,
      url: description.url,
      authorization: description.token === 'api' ? `Bearer $${TOKEN_VARIABLE}` : `Bearer ${UPLOAD_TOKEN} (from the answer to "register the file list")`,
      contentType: description.contentType ?? null,
      bodyBytes: description.body === undefined ? 0 : Buffer.byteLength(description.body),
      body: description.show ?? null,
    })),
    notes,
  };
}

const count = (number) => number.toLocaleString('en-US');

export function formatPlan(plan) {
  const lines = [];
  lines.push(`Dry run for site "${plan.site}", Worker "${plan.workerName}". Nothing was sent, and no key was read.`);
  if (plan.draft) lines.push('This build is a draft, asked for as a preview: it would go up to be looked at, and could never be made live.');
  if (plan.unchanged) {
    lines.push(`The build: ${count(plan.files)} files, ${count(plan.bytes)} bytes. It is the same as version ${plan.version}; nothing would be sent.`);
    lines.push('');
    for (const note of plan.notes) lines.push(note);
    return lines.join('\n');
  }
  lines.push(`The build: ${count(plan.files)} files, ${count(plan.bytes)} bytes. It would become version ${plan.version}; ${count(plan.filesToSend)} files would be sent.`);
  lines.push('');
  let part = null;
  for (const call of plan.calls) {
    if (call.part !== part) {
      part = call.part;
      lines.push(part === 'publish' ? (plan.draft ? 'A publish makes these calls. After them the version exists, as a draft to look at.' : 'A publish makes these calls. After them the version exists and is not live.') : 'Making that version live is one more call that changes something, after a look at the Worker and at the version. Taking the site back is the same call with an earlier version\'s id.');
      lines.push('');
    }
    lines.push(`${call.number}. ${call.step}`);
    lines.push(`   ${call.method} ${call.url}`);
    lines.push(`   Authorization: ${call.authorization}`);
    if (call.contentType) lines.push(`   Content-Type: ${call.contentType}`);
    if (call.bodyBytes) lines.push(`   Body: ${count(call.bodyBytes)} bytes`);
    if (call.body?.manifest) {
      lines.push('   {"manifest": {path: {hash, size}}} with:');
      for (const [path, entry] of Object.entries(call.body.manifest)) lines.push(`     ${entry.hash}  ${String(entry.size).padStart(8)}  ${path}`);
    } else if (call.body?.files) {
      lines.push('   One form field per file: the name is the hash, the value the file as base64, the part\'s type the file\'s type:');
      for (const file of call.body.files) lines.push(`     ${file.field}  ${file.contentType.padEnd(24)}  ${file.path}`);
    } else if (call.body) {
      for (const line of JSON.stringify(call.body, null, 2).split('\n')) lines.push(`   ${line}`);
    }
    lines.push('');
  }
  for (const note of plan.notes) lines.push(`Note: ${note}`);
  return scrub(lines.join('\n'));
}
