// The publisher's own record of one site: which version is live, every
// version's file list, and a copy of every file of every build.
//
// Cloudflare keeps versions too, but it may delete old ones, so the way back
// must never depend on Cloudflare still holding them. Everything here is plain
// files in one folder per site:
//
//   <stateDir>/<site>/record.json            versions, the live pointer, history
//   <stateDir>/<site>/builds/<n>/files.json  the file list of build n
//   <stateDir>/<site>/builds/<n>/worker.js   the script that went up with it
//   <stateDir>/<site>/blobs/<sha256>         each file's bytes, stored once
//
// Nothing secret is ever written here.

import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile, rename, rm, stat, copyFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';

const RECORD_FORMAT = 1;

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Written beside the file and moved over it, so that a run that is killed
// leaves the old file or the new one, whole. And synced to the disk before
// and after the move: a step that notes what it is about to do, and then
// does it somewhere else, must find its note again after the machine went
// down (store-token.js).
async function writeAtomic(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  const file = await open(temp, 'w');
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, path);
  // The folder holds the move. Not every system lets a folder be synced:
  // where it does not, the file's own sync has to do.
  let folder = null;
  try {
    folder = await open(dirname(path), 'r');
    await folder.sync();
  } catch {
    // Nothing to do about it.
  } finally {
    await folder?.close().catch(() => {});
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it is there, and belongs to someone else.
    return error.code === 'EPERM';
  }
}

// afterWrite: called with the record each time it has been written, and
// waited for. A caller that keeps a copy of the record elsewhere sends it
// there; if that fails it may throw, and the write fails with it. The switch
// is noted (pending) before Cloudflare is asked for it, so a caller that
// throws for a write that holds a note keeps the switch from being asked for
// until the note is kept where the caller keeps it.
export function openRecord({ stateDir, site, clock = () => new Date(), afterWrite = null }) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(site)) {
    throw new Error(`Site id "${site}" must be lower-case letters, digits and "-"`);
  }
  const root = join(stateDir, site);
  const recordPath = join(root, 'record.json');
  const lockPath = join(root, 'lock');
  const holderPath = join(lockPath, 'holder.json');
  const blobPath = (sha256) => join(root, 'blobs', sha256);
  const buildDir = (number) => join(root, 'builds', String(number));

  async function read() {
    if (!(await exists(recordPath))) {
      return { format: RECORD_FORMAT, site, live: null, versions: [], history: [] };
    }
    const record = JSON.parse(await readFile(recordPath, 'utf8'));
    if (record.format !== RECORD_FORMAT) {
      throw new Error(`Record of "${site}" has format ${record.format}; this code reads ${RECORD_FORMAT}`);
    }
    // A record copied into another site's folder would bring its Worker along.
    if (record.site !== site) {
      throw new Error(`The record in the folder of site "${site}" was written for site "${record.site}". A record is not used under another site id, so nothing was sent.`);
    }
    return record;
  }

  async function write(record) {
    await mkdir(root, { recursive: true });
    await writeAtomic(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    if (afterWrite) await afterWrite(record);
  }

  // One writer at a time: two publishes of one site must not interleave. The
  // lock is a folder, which holds a note of who took it and when, so that a
  // lock left by a run that was killed can be told from one that is held.
  async function withLock(action) {
    await mkdir(root, { recursive: true });
    try {
      await mkdir(lockPath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error(await lockedMessage());
    }
    try {
      await writeFile(holderPath, `${JSON.stringify({ pid: process.pid, host: hostname(), since: clock().toISOString() })}\n`);
      return await action();
    } finally {
      await rm(lockPath, { recursive: true, force: true });
    }
  }

  async function lockedMessage() {
    let holder = null;
    try {
      holder = JSON.parse(await readFile(holderPath, 'utf8'));
    } catch {
      // No note: the lock was taken a moment ago, or by an older version.
    }
    const who = holder ? `process ${holder.pid} on "${holder.host}", since ${holder.since}` : 'a run that left no note of itself';
    let state = 'If no run is in progress, that run was cut off.';
    if (holder && holder.host === hostname() && Number.isInteger(holder.pid)) {
      state = processIsAlive(holder.pid)
        ? 'That process is still running on this machine: wait for it to end.'
        : 'That process is no longer running on this machine, so the run was cut off.';
    }
    return (
      `Site "${site}" is locked by another run (${who}). ${state} ` +
      `To clear a lock that a cut-off run left: remove the folder "${lockPath}", then run "status" before anything else; it compares the record with Cloudflare.`
    );
  }

  // Copies a build into the record before anything is sent, so that the record
  // can restore it whatever happens afterwards.
  async function saveBuild(number, { files, sourceDir, workerSource }) {
    await mkdir(join(root, 'blobs'), { recursive: true });
    await mkdir(buildDir(number), { recursive: true });
    for (const file of files) {
      const target = blobPath(file.sha256);
      if (!(await exists(target))) {
        const temp = `${target}.${process.pid}.tmp`;
        await copyFile(join(sourceDir, file.diskPath), temp);
        const copied = sha256Hex(await readFile(temp));
        if (copied !== file.sha256) {
          await rm(temp, { force: true });
          throw new Error(`"${file.path}" changed while it was being copied; publish again`);
        }
        await rename(temp, target);
      }
    }
    const list = files.map(({ path, sha256, size, contentType, assetHash }) => ({
      path,
      sha256,
      size,
      contentType,
      assetHash,
    }));
    await writeAtomic(join(buildDir(number), 'files.json'), `${JSON.stringify(list, null, 2)}\n`);
    await writeAtomic(join(buildDir(number), 'worker.js'), workerSource);
  }

  // The file list is read back as it was written, and held to the same shape:
  // a list that names a path outside a site, or no hash, is a damaged record.
  async function readBuild(number) {
    const files = JSON.parse(await readFile(join(buildDir(number), 'files.json'), 'utf8'));
    const sound =
      Array.isArray(files) &&
      files.every(
        (file) =>
          file &&
          typeof file.path === 'string' &&
          /^(\/[A-Za-z0-9._~-]+)+$/.test(file.path) &&
          !file.path.split('/').some((segment) => segment === '.' || segment === '..') &&
          typeof file.sha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(file.sha256) &&
          Number.isInteger(file.size) &&
          file.size >= 0,
      );
    if (!sound) throw new Error(`The file list of build ${number} is not as it was written; the record is damaged`);
    const worker = await readFile(join(buildDir(number), 'worker.js'), 'utf8');
    return { files, worker };
  }

  // A file's bytes, checked against the hash they are stored under.
  async function readBlob(sha256) {
    const bytes = await readFile(blobPath(sha256));
    if (sha256Hex(bytes) !== sha256) {
      throw new Error(`The stored copy ${sha256} no longer matches its hash; the record is damaged`);
    }
    return bytes;
  }

  return { root, read, write, withLock, saveBuild, readBuild, readBlob, now: () => clock().toISOString() };
}
