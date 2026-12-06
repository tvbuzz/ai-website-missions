// File storage, in the shape of Cloudflare's R2, and two ways to reach it.
//
// A site's file contents (store.js) and the go-live module's record of each
// site (golive.js) are kept as objects under a key:
//
//   sites/<site>/blobs/<sha256>          one file's bytes, written once
//   publisher/<site>/<path>              the go-live module's own record
//
// The code that uses it calls only what an R2 binding offers: get, head, put,
// delete and list, so the same code runs on
//   - folderBucket(dir): a folder on this machine, the stand-in for the tests
//     and for a run on one machine;
//   - remoteBucket({ url, secret }): R2 itself, reached from the server's
//     container through the front Worker, which holds the binding;
//   - an R2 binding itself, inside the front Worker.
// What R2 does, as this file takes it, rests on memory; see db.js.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { KEY, answerBucketCall } from './answers.js';

// A key is a path of plain names. Nothing a caller passes can climb out.

export { KEY, answerBucketCall };
const checkKey = (key) => { if (typeof key !== 'string' || !KEY.test(key)) throw new TypeError(`"${String(key).slice(0, 80)}" is not a key this storage keeps`); return key; };
const toBuffer = (data) => (Buffer.isBuffer(data) ? data : data instanceof ArrayBuffer ? Buffer.from(data) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(String(data), 'utf8'));

// The answer to a get, as R2 gives it: the bytes are read once asked for.
const objectBody = (key, bytes) => ({
  key, size: bytes.length,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  text: async () => bytes.toString('utf8'),
  bytes: async () => new Uint8Array(bytes),
});

class FolderBucket {
  constructor(dir) { this.dir = path.resolve(dir); fs.mkdirSync(this.dir, { recursive: true }); }
  #file(key) { return path.join(this.dir, ...checkKey(key).split('/')); }
  async head(key) { try { const s = fs.statSync(this.#file(key)); return s.isFile() ? { key, size: s.size } : null; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; } }
  async get(key) { try { return objectBody(key, fs.readFileSync(this.#file(key))); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR' || e.code === 'EISDIR') return null; throw e; } }
  async put(key, data) {
    const file = this.#file(key), bytes = toBuffer(data);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try { fs.writeFileSync(tmp, bytes); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ } throw e; }
    return { key, size: bytes.length };
  }
  async delete(keys) { for (const key of [].concat(keys)) fs.rmSync(this.#file(key), { force: true }); }
  async list({ prefix = '', limit = 1000, cursor } = {}) {
    const all = [];
    const walk = (dir, rel) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const key = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(dir, e.name), key);
        else if (e.isFile() && !e.name.endsWith('.tmp') && key.startsWith(prefix)) all.push(key);
      }
    };
    walk(this.dir, '');
    all.sort();
    const start = cursor ? all.findIndex((k) => k > cursor) : 0;
    const page = start < 0 ? [] : all.slice(start, start + Math.min(limit, 1000));
    const truncated = start >= 0 && start + page.length < all.length;
    return { objects: page.map((key) => ({ key, size: fs.statSync(this.#file(key)).size })), truncated, ...(truncated ? { cursor: page.at(-1) } : {}) };
  }
}

export const folderBucket = (dir) => new FolderBucket(dir);

export class BucketError extends Error {}

class RemoteBucket {
  constructor({ url, secret, fetch = globalThis.fetch, timeoutMs = 30000 }) {
    if (!url || !secret) throw new Error('remoteBucket needs the front\'s address and the shared secret');
    this.base = `${url.replace(/\/$/, '')}/_internal/bucket`; this.secret = secret; this.fetch = fetch; this.timeoutMs = timeoutMs;
  }
  async #call(method, key, { body, query } = {}) {
    const u = new URL(key ? `${this.base}/${checkKey(key)}` : this.base);
    for (const [k, v] of Object.entries(query || {})) if (v != null) u.searchParams.set(k, String(v));
    const res = await this.fetch(u, { method, body, signal: AbortSignal.timeout(this.timeoutMs), headers: { authorization: `Bearer ${this.secret}`, ...(body ? { 'content-type': 'application/octet-stream' } : {}) } });
    if (res.status === 404 && (method === 'GET' || method === 'HEAD')) { await res.arrayBuffer().catch(() => {}); return null; }
    if (!res.ok) { const text = await res.text().catch(() => ''); throw new BucketError(`The storage route answered ${res.status}: ${text.slice(0, 200)}`); }
    return res;
  }
  async head(key) { const r = await this.#call('HEAD', key); return r ? { key, size: Number(r.headers.get('x-object-size') ?? r.headers.get('content-length') ?? 0) } : null; }
  async get(key) { const r = await this.#call('GET', key); return r ? objectBody(key, Buffer.from(await r.arrayBuffer())) : null; }
  async put(key, data) { const bytes = toBuffer(data); await this.#call('PUT', key, { body: bytes }); return { key, size: bytes.length }; }
  async delete(keys) { for (const key of [].concat(keys)) await this.#call('DELETE', key); }
  async list({ prefix = '', limit = 1000, cursor } = {}) { return (await this.#call('GET', null, { query: { prefix, limit, cursor } })).json(); }
}

export const remoteBucket = (options) => new RemoteBucket(options);

