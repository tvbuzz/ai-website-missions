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
import { mkdir, readFile, writeFile, rename, rm, stat, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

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

async function writeAtomic(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, text);
  await rename(temp, path);
}

export function openRecord({ stateDir, site, clock = () => new Date() }) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(site)) {
    throw new Error(`Site id "${site}" must be lower-case letters, digits and "-"`);
  }
  const root = join(stateDir, site);
  const recordPath = join(root, 'record.json');
  const lockPath = join(root, 'lock');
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
    return record;
  }

  async function write(record) {
    await mkdir(root, { recursive: true });
    await writeAtomic(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  }

  // One writer at a time: two publishes of one site must not interleave.
  async function withLock(action) {
    await mkdir(root, { recursive: true });
    try {
      await mkdir(lockPath);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error(
        `Site "${site}" is locked by another run (${lockPath}). ` +
          'If no run is in progress, a run was cut off: check the record against Cloudflare with "status", then remove that folder.',
      );
    }
    try {
      return await action();
    } finally {
      await rm(lockPath, { recursive: true, force: true });
    }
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

  async function readBuild(number) {
    const files = JSON.parse(await readFile(join(buildDir(number), 'files.json'), 'utf8'));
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
