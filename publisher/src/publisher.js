// The publisher: four actions on one site, and a list.
//
//   publish(folder)   send a build up as a new numbered version (not live)
//   previewUrl(n)     the address where version n can be seen before it is live
//   makeLive(n)       switch the live site to version n
//   takeBack()        switch the live site back to the version before, or to one named
//   listVersions()    every version, and which one is live
//
// plus status(), verify() and exportBuild(), which check the record against
// Cloudflare, a served site against a build, and write a build back to disk.
//
// The record (record.js) is ours and comes first: a build is copied into it
// before anything is sent, and every upload reads from that copy. So the way
// back never depends on Cloudflare still holding an old version. If it does,
// one call switches to it. If it does not, the same bytes go up again.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readBuild, buildDigest } from './build.js';
import { openRecord, sha256Hex } from './record.js';
import { sendBuild } from './upload.js';
import { MAX_FILES } from './cloudflare-rules.js';
import { CloudflareError } from './cloudflare-client.js';

const VERIFY_AGENT = 'ai-website-publisher/0.1 (checks that a site serves the files of its build)';

export function createPublisher({ settings, stateDir, client, clock = () => new Date(), log = () => {} }) {
  const record = openRecord({ stateDir, site: settings.site, clock });
  const workerName = settings.workerName;

  const findVersion = (data, number) => {
    const version = data.versions.find((entry) => entry.number === number);
    if (!version) throw new Error(`Site "${settings.site}" has no version ${number}`);
    return version;
  };
  const lastUpload = (version) => version.cloudflare.at(-1) ?? null;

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
      live: data.live?.number === version.number,
      cloudflareVersionId: upload?.versionId ?? null,
      previewUrl: upload?.urls?.[0] ?? null,
      ...extra,
    };
  }

  // Before a site's first version: the Worker must exist, with nothing live.
  // It is looked at again only when the settings ask for other addresses.
  async function ensureWorker(data) {
    const asked = { previews: settings.previews, workersDev: settings.workersDev };
    if (data.worker && data.worker.asked?.previews === asked.previews && data.worker.asked?.workersDev === asked.workersDev) return;
    const made = await client.ensureWorker(workerName, asked);
    data.worker = {
      name: workerName,
      id: made.id,
      created: data.worker?.created ?? made.created,
      asked,
      previews: made.previews,
      workersDev: made.workersDev,
      workersDevUrl: made.workersDevUrl,
      at: record.now(),
    };
    await record.write(data);
    log(made.created ? `Created the Worker "${workerName}", with nothing live` : `The Worker "${workerName}" was there already`);
  }

  // Sends version n from our own copy, and notes Cloudflare's id for it.
  async function send(data, version) {
    const build = await record.readBuild(version.number);
    // What goes up must be what was saved: the copy is checked against the
    // version's digest here, and each file against its own hash as it is read.
    const digest = buildDigest({ files: build.files, special: version.special, workerSource: build.worker, shape: version.shape });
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
    });
    version.cloudflare.push({
      versionId: result.versionId,
      versionNumber: result.versionNumber,
      urls: result.urls,
      uploadedAt: record.now(),
      filesSent: result.sent,
      filesReused: result.reused,
    });
    version.status = 'uploaded';
    await record.write(data);
    log(`Version ${version.number} is on Cloudflare (${result.sent} files sent, ${result.reused} already there)`);
    return result;
  }

  async function publish(buildDir, { message = '' } = {}) {
    const { files, special } = await readBuild(buildDir);
    const limit = MAX_FILES[settings.plan];
    if (files.length > limit) {
      throw new Error(`The build has ${files.length} files; a ${settings.plan} Cloudflare plan takes ${limit} a version`);
    }
    const shape = {
      compatibilityDate: settings.compatibilityDate,
      htmlHandling: settings.htmlHandling,
      notFoundHandling: settings.notFoundHandling,
      handlerPaths: settings.worker.paths ? [...settings.worker.paths] : null,
    };
    const digest = buildDigest({ files, special, workerSource: settings.worker.source, shape });

    return record.withLock(async () => {
      const data = await record.read();
      const latest = data.versions.at(-1);
      if (latest && latest.digest === digest && latest.status === 'uploaded') {
        log(`This build is the same as version ${latest.number}; nothing was sent`);
        return describe(data, latest, { unchanged: true });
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
          message: message || `Build ${number}`,
          digest,
          fileCount: files.length,
          bytes: files.reduce((sum, file) => sum + file.size, 0),
          shape,
          special,
          status: 'saved',
          cloudflare: [],
        };
        data.versions.push(version);
        await record.write(data);
      }

      await ensureWorker(data);
      const sent = await send(data, version);
      return describe(data, version, { unchanged: false, filesSent: sent.sent, filesReused: sent.reused });
    });
  }

  async function previewUrl(number) {
    const data = await record.read();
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
  async function switchTo(data, version, action, { message, force }) {
    await ensureWorker(data);
    let reuploaded = false;
    const held = lastUpload(version);
    if (!held || !(await client.versionExists(workerName, held.versionId))) {
      log(`Cloudflare does not hold version ${version.number}; sending our copy again`);
      await send(data, version);
      reuploaded = true;
    }
    const text = message || `${action === 'take-back' ? 'Take back to' : 'Make live:'} version ${version.number}`;
    let deployment;
    try {
      deployment = await client.createDeployment(workerName, { versionId: lastUpload(version).versionId, message: text, force });
    } catch (error) {
      const refusedThisVersion = error instanceof CloudflareError && [400, 404, 409, 422].includes(error.status);
      if (reuploaded || !refusedThisVersion) throw error;
      log(`Cloudflare would not deploy its copy of version ${version.number}; sending our copy again`);
      await send(data, version);
      reuploaded = true;
      deployment = await client.createDeployment(workerName, { versionId: lastUpload(version).versionId, message: text, force });
    }
    const from = data.live?.number ?? null;
    const target = lastUpload(version);
    data.live = {
      number: version.number,
      digest: version.digest,
      cloudflareVersionId: target.versionId,
      deploymentId: deployment.id ?? null,
      since: record.now(),
    };
    data.history.push({
      at: data.live.since,
      action,
      from,
      to: version.number,
      cloudflareVersionId: target.versionId,
      deploymentId: deployment.id ?? null,
      reuploaded,
    });
    await record.write(data);
    log(`Version ${version.number} is live`);
    return { ...describe(data, version), from, reuploaded, workersDevUrl: data.worker?.workersDevUrl ?? null };
  }

  async function makeLive(number, { message = '', force = false } = {}) {
    return record.withLock(async () => {
      const data = await record.read();
      return switchTo(data, findVersion(data, number), 'make-live', { message, force });
    });
  }

  async function takeBack({ to = null, message = '', force = false } = {}) {
    return record.withLock(async () => {
      const data = await record.read();
      if (!data.live) throw new Error(`Site "${settings.site}" has no live version to take back`);
      let target = to;
      if (target === null) {
        // The version that was live just before the one that is live now.
        const arrival = [...data.history].reverse().find((entry) => entry.to === data.live.number && entry.from !== entry.to);
        if (!arrival || arrival.from === null) {
          throw new Error(`Site "${settings.site}" has no earlier live version to go back to`);
        }
        target = arrival.from;
      }
      if (target === data.live.number) throw new Error(`Version ${target} is the live one already`);
      return switchTo(data, findVersion(data, target), 'take-back', { message, force });
    });
  }

  async function listVersions() {
    const data = await record.read();
    return data.versions.map((version) => describe(data, version));
  }

  async function history() {
    return (await record.read()).history;
  }

  // Compares our record with what Cloudflare says is deployed. It only reads.
  async function status() {
    const data = await record.read();
    const deployed = await client.currentDeployment(workerName);
    const split = (deployed?.versions?.length ?? 0) > 1;
    const cloudflareVersionId = deployed?.versions?.length === 1 ? deployed.versions[0].version_id : null;
    const ours = data.versions.find((version) => version.cloudflare.some((entry) => entry.versionId === cloudflareVersionId));
    return {
      recordLive: data.live?.number ?? null,
      recordCloudflareVersionId: data.live?.cloudflareVersionId ?? null,
      cloudflareVersionId,
      cloudflareVersionIsOurVersion: ours?.number ?? null,
      split,
      inStep: !split && (data.live?.cloudflareVersionId ?? null) === cloudflareVersionId,
    };
  }

  // Fetches every file of version n from an address and compares the bytes
  // with our copy. "Byte for byte the earlier one" is this returning ok.
  async function verify(number, { baseUrl, fetch: fetcher = globalThis.fetch } = {}) {
    if (!baseUrl) throw new Error('verify needs the address to check, like "https://www.example.com"');
    const data = await record.read();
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
  // rule files if the build had them.
  async function exportBuild(number, targetDir) {
    const data = await record.read();
    const version = findVersion(data, number);
    const build = await record.readBuild(number);
    for (const file of build.files) {
      const target = join(targetDir, file.path.slice(1));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await record.readBlob(file.sha256));
    }
    for (const [name, text] of Object.entries(version.special)) await writeFile(join(targetDir, name), text);
    return { version: number, files: build.files.length };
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
