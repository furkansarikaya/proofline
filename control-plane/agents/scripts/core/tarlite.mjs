// @ts-check
// U8 (issue 338 R1-18, R2-19, R3-14, R4-12): the reader of the run archives for `proofline retro` (A370). A `.tar.gz` of a run folder (`cleanup` writes it with `tar -czf`) is read IN PROCESS
// and nothing is written, no program is started, and no entry is ever extracted: a name is only compared with the names the caller wants.
// A417 (issue 410 AC-1): the archive is STREAMED: a worker thread of this process reads the file in 64 KiB chunks through zlib and a minimal ustar parser keeps only the current header
// and the wanted entries, so memory no longer grows with the archive (GH-48: 143,917,070 bytes that inflate to 182 MB were refused as `archive-too-large` under the former 32 MiB
// whole-file read). The caller still gets a synchronous answer (the main thread waits on a shared flag and reads the worker's one message).
//   - limits (each one a named reason, never a guess): the file over `archiveBytes` is not read; an archive that inflates past `inflatedBytes` stops (a zip bomb: a bound of time,
//     not of memory); more than `entries` headers stop; a wanted entry over `entryBytes`, or past `keptBytes` of wanted entries together, is listed and skipped;
//   - an entry that is not a plain file (a symbolic or hard link, a device, a fifo) and a plain file whose name is absolute, has a `..` segment, a backslash or a NUL is counted in `refused` and never used;
//   - supported headers: ustar (with the prefix field), pax `x` (the `path` record) and `g` (skipped), GNU `L` (long name); a base-256 size, a bad header checksum and a short archive are `bad-header` and `truncated`.
// The archive file itself must be a plain file (lstat: a symbolic link, a folder or a fifo is `not-a-file`; a fifo is never opened).
// ARCHIVE_LIST is the ONE list the archive writer (runend.mjs archiveRun) and this reader agree on: what retro reads from an archive, and what the writer leaves out of one.
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { MessageChannel, Worker, isMainThread, receiveMessageOnPort, workerData } from 'node:worker_threads';

export const TAR_LIMITS = Object.freeze({ archiveBytes: 512 * 1024 * 1024, inflatedBytes: 2 * 1024 * 1024 * 1024, entries: 20000, entryBytes: 8 * 1024 * 1024, keptBytes: 32 * 1024 * 1024, waitMs: 300000 });

/**
 * A417: the one list of the run archive. `reads`: the files of a run folder that `proofline retro` reads from an archive (never left out). `skips`: what the archive writer leaves
 * out, by run-relative path: the `scratch/` folder (build copies and working files of the roles; GH-48: 98 MB) and images and videos under `reviews/` (screenshots; GH-48: 66 MB).
 * Gates read the live run folder, never the archive, so no gate loses a file it reads.
 */
export const ARCHIVE_LIST = Object.freeze({
  reads: Object.freeze(['LEDGER.log']),
  skips: Object.freeze(['scratch/', 'reviews/**/*.{png,jpg,jpeg,gif,webp,avif,bmp,webm,mp4,mov}']),
});
const SKIP_MEDIA = /\.(png|jpe?g|gif|webp|avif|bmp|webm|mp4|mov)$/i;

/** Whether the archive writer leaves REL (a path inside the run folder, `/`-separated, no leading `./`) out of the archive. @param {string} rel */
export function archiveSkips(rel) {
  if (ARCHIVE_LIST.reads.includes(rel)) return false;
  if (rel === 'scratch' || rel.startsWith('scratch/')) return true;
  return rel.startsWith('reviews/') && SKIP_MEDIA.test(rel);
}

/** The archive names retro reads: `<run folder>/<one of ARCHIVE_LIST.reads>`. */
export const RETRO_WANT = new RegExp(`^[A-Za-z0-9_-]+/(${ARCHIVE_LIST.reads.map((n) => n.replace(/[.]/g, '\\.')).join('|')})$`);

/**
 * @typedef {object} TarResult
 * @property {boolean} ok the whole archive was read to its end within the limits
 * @property {string} why when not ok: `unreadable`, `not-a-file`, `archive-too-large`, `not-gzip`, `too-large`, `truncated`, `bad-header`, `too-many-entries`, `timeout` (no answer
 *   from the reader within `waitMs`), `reader-failed` (the reader thread failed; it still answers)
 * @property {Map<string, string>} files the wanted entries, key = the entry name, value = the bytes as a latin1 string
 * @property {number} refused entries that were not a plain file or had an unsafe name, never used
 * @property {string[]} tooLarge wanted entries over `entryBytes` (or past `keptBytes`), skipped
 * @property {number} entries headers walked
 */

/** @param {Buffer} h @param {number} from @param {number} len */
function field(h, from, len) {
  const end = h.indexOf(0, from);
  return h.toString('latin1', from, end >= from && end < from + len ? end : from + len);
}

/** @param {string} name */
function unsafe(name) {
  if (name === '' || name.startsWith('/') || name.includes('\\') || name.includes('\0')) return true;
  return name.split('/').some((s) => s === '..');
}

/** The `path` of a pax extended header body (`<len> key=value\n` records). @param {Buffer} body */
function paxPath(body) {
  let i = 0;
  while (i < body.length) {
    const sp = body.indexOf(0x20, i);
    if (sp < 0) break;
    const len = Number(body.toString('latin1', i, sp));
    if (!(len > 0) || i + len > body.length) break;
    const rec = body.toString('latin1', sp + 1, i + len - 1);
    if (rec.startsWith('path=')) return rec.slice(5);
    i += len;
  }
  return null;
}

/** The longest pax or GNU long-name body read (a name, not data). */
const META_BYTES = 1024 * 1024;

/**
 * A push parser of a tar stream: `feed` takes inflated chunks in order, `end` says whether the archive was whole. Memory: the current header, a meta body up to META_BYTES and the
 * wanted entries. @param {RegExp} want @param {typeof TAR_LIMITS} lim
 */
export function tarParser(want, lim) {
  /** @type {TarResult} */ const res = { ok: false, why: '', files: new Map(), refused: 0, tooLarge: [], entries: 0 };
  /** @type {Buffer[]} */ let pend = []; let pendLen = 0;
  let ended = false; let stopped = '';
  let kept = 0;
  // the entry being read: bytes left of data, bytes left of padding, and what to do with the data
  let left = 0; let pad = 0;
  /** @type {'skip' | 'keep' | 'meta-x' | 'meta-L'} */ let mode = 'skip';
  /** @type {Buffer[]} */ let body = []; let key = '';
  /** @type {string | null} */ let nextName = null;
  const take = (/** @type {number} */ n) => {
    const all = pend.length === 1 ? pend[0] : Buffer.concat(pend, pendLen);
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    pend = rest.length > 0 ? [rest] : []; pendLen = rest.length;
    return out;
  };
  const stop = (/** @type {string} */ why) => { if (stopped === '') stopped = why; };
  /** One header block. @param {Buffer} h */
  const header = (h) => {
    if (h.every((b) => b === 0)) { ended = true; return; }
    if (++res.entries > lim.entries) { stop('too-many-entries'); return; }
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    const stored = parseInt(field(h, 148, 8).trim(), 8);
    if (!(stored === sum)) { stop('bad-header'); return; }
    if ((h[124] & 0x80) !== 0) { stop('bad-header'); return; }
    const size = parseInt(field(h, 124, 12).trim() || '0', 8);
    if (!(size >= 0)) { stop('bad-header'); return; }
    const type = String.fromCharCode(h[156] === 0 ? 0x30 : h[156]);
    let name = field(h, 0, 100);
    if (h.toString('latin1', 257, 262) === 'ustar') { const prefix = field(h, 345, 155); if (prefix !== '') name = `${prefix}/${name}`; }
    left = size; pad = (512 - (size % 512)) % 512; mode = 'skip'; body = []; key = '';
    if (type === 'x' || type === 'L') { if (size > META_BYTES) { stop('bad-header'); return; } mode = type === 'x' ? 'meta-x' : 'meta-L'; return; }
    if (type === 'g' || type === 'K') return;
    if (nextName !== null) { name = nextName; nextName = null; }
    if (type === '5') return;
    if (type !== '0' && type !== '7') { res.refused++; return; }
    if (unsafe(name)) { res.refused++; return; }
    if (!want.test(name)) return;
    if (size > lim.entryBytes || kept + size > lim.keptBytes) { res.tooLarge.push(name); return; }
    kept += size; mode = 'keep'; key = name;
    if (size === 0) { res.files.set(key, ''); mode = 'skip'; }
  };
  /** The end of an entry's data. */
  const done = () => {
    const b = Buffer.concat(body);
    if (mode === 'keep') res.files.set(key, b.toString('latin1'));
    else if (mode === 'meta-x') nextName = paxPath(b) ?? nextName;
    else if (mode === 'meta-L') { const z = b.indexOf(0); nextName = b.toString('latin1', 0, z < 0 ? b.length : z); }
    body = []; mode = 'skip';
  };
  return {
    res,
    /** @returns {string} '' to go on, else the reason to stop */
    stopped: () => stopped,
    /** @param {Buffer} chunk */
    feed(chunk) {
      if (stopped !== '' || chunk.length === 0) return;
      if (ended) return;   // what follows the end marker is padding: the stream is still read to its end (a cut gzip stays `truncated`)
      pend.push(chunk); pendLen += chunk.length;
      for (;;) {
        if (stopped !== '' || ended) return;
        if (left > 0) {
          if (pendLen === 0) return;
          const n = Math.min(left, pendLen);
          const part = take(n);
          if (mode !== 'skip') body.push(Buffer.from(part));
          left -= n;
          if (left === 0) done();
          continue;
        }
        if (pad > 0) {
          if (pendLen === 0) return;
          const n = Math.min(pad, pendLen);
          take(n); pad -= n;
          continue;
        }
        if (pendLen < 512) return;
        header(Buffer.from(take(512)));
        if (left === 0 && mode !== 'skip') done();
      }
    },
    /** @returns {TarResult} */
    end() {
      if (stopped !== '') { res.ok = false; res.why = stopped; return res; }
      // a missing end marker or a partial block after the last entry: the archive was cut, so it is reported as partly read (the files found so far stay in `files` but the caller does not use them)
      if (!ended || left > 0 || pad > 0) { res.ok = false; res.why = 'truncated'; return res; }
      res.ok = true;
      return res;
    },
  };
}

/**
 * The worker side, guarded: whatever fails, one message is posted and the flag is raised, so the caller never waits for its timeout on a failure (A417 review).
 * @param {any} d
 */
function workerGuarded(d) {
  const flag = new Int32Array(d.sab);
  const answer = (/** @type {string} */ why) => {
    if (Atomics.load(flag, 0) !== 0) return;
    try { d.port.postMessage({ ok: false, why, files: [], refused: 0, tooLarge: [], entries: 0 }); } catch { /* the port is gone: the flag still ends the wait */ }
    Atomics.store(flag, 0, 1); Atomics.notify(flag, 0);
  };
  process.on('uncaughtException', () => answer('reader-failed'));
  try { if (d.fail === true) throw new Error('injected reader failure'); workerMain(d); } catch { answer('reader-failed'); }
}

/** The worker side: stream FILE through zlib into the parser, post one message, raise the flag. @param {any} d */
function workerMain(d) {
  const flag = new Int32Array(d.sab);
  const lim = d.lim;
  const p = tarParser(new RegExp(d.want, d.flags), lim);
  let inflated = 0; let finished = false;
  const post = (/** @type {TarResult} */ r) => {
    if (finished) return;
    finished = true;
    d.port.postMessage({ ok: r.ok, why: r.why, files: [...r.files], refused: r.refused, tooLarge: r.tooLarge, entries: r.entries });
    Atomics.store(flag, 0, 1); Atomics.notify(flag, 0);
  };
  const fail = (/** @type {string} */ why) => { p.res.ok = false; p.res.why = why; post(p.res); };
  let fd = -1;
  try { fd = openSync(d.file, 'r'); } catch { fail('unreadable'); return; }
  const gz = createGunzip();
  gz.on('data', (/** @type {Buffer} */ c) => {
    try {
      inflated += c.length;
      if (inflated > lim.inflatedBytes) { fail('too-large'); gz.destroy(); return; }
      p.feed(c);
      if (p.stopped() !== '') { post(p.end()); gz.destroy(); }
    } catch { fail('reader-failed'); gz.destroy(); }
  });
  gz.on('error', (/** @type {Error} */ e) => {
    const code = /** @type {{ code?: string }} */ (e).code ?? '';
    fail(code === 'Z_BUF_ERROR' || /unexpected end/.test(String(e.message)) ? 'truncated' : 'not-gzip');
  });
  gz.on('end', () => { try { post(p.end()); } catch { fail('reader-failed'); } });
  const buf = Buffer.alloc(64 * 1024);
  let total = 0;
  const pump = () => { try { pumpOnce(); } catch { fail('reader-failed'); } };
  const pumpOnce = () => {
    if (finished) { try { closeSync(fd); } catch { /* closed */ } return; }
    let n = 0;
    try { n = readSync(fd, buf, 0, buf.length, null); } catch { try { closeSync(fd); } catch { /* closed */ } fail('unreadable'); return; }
    total += n;
    if (total > lim.archiveBytes) { try { closeSync(fd); } catch { /* closed */ } fail('archive-too-large'); return; }
    if (n === 0) { try { closeSync(fd); } catch { /* closed */ } gz.end(); return; }
    // write waits for the inflater to take the chunk, so at most one chunk and its output are in memory
    gz.write(Buffer.from(buf.subarray(0, n)), () => setImmediate(pump));
  };
  pump();
}

/**
 * @param {string} file the archive @param {RegExp} want the entry names the caller reads (matched against the whole name)
 * @param {Partial<typeof TAR_LIMITS>} [limits] @param {{ failReader?: boolean }} [test] tests only: the reader thread throws at its start
 * @returns {TarResult}
 */
export function readTarGz(file, want, limits = {}, test = {}) {
  const lim = { ...TAR_LIMITS, ...limits };
  /** @type {TarResult} */ const res = { ok: false, why: '', files: new Map(), refused: 0, tooLarge: [], entries: 0 };
  /** @param {string} why */ const stop = (why) => { res.ok = false; res.why = why; return res; };
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return stop('not-a-file');
    if (st.size > lim.archiveBytes) return stop('archive-too-large');
  } catch { return stop('unreadable'); }
  const sab = new SharedArrayBuffer(4);
  const flag = new Int32Array(sab);
  const { port1, port2 } = new MessageChannel();
  /** @type {Worker | null} */ let w = null;
  try {
    w = new Worker(new URL(import.meta.url), { workerData: { tarlite: true, file, want: want.source, flags: want.flags.replace(/[gy]/g, ''), lim, sab, port: port2, fail: test.failReader === true }, transferList: [port2] });
    w.unref();
    if (Atomics.wait(flag, 0, 0, lim.waitMs) === 'timed-out') return stop('timeout');
    const got = receiveMessageOnPort(port1);
    if (got === undefined) return stop('reader-failed');
    const m = got.message;
    return { ok: m.ok, why: m.why, files: new Map(m.files), refused: m.refused, tooLarge: m.tooLarge, entries: m.entries };
  } catch { return stop('unreadable'); } finally {
    port1.close();
    if (w !== null) void w.terminate();
  }
}

if (!isMainThread && workerData !== null && typeof workerData === 'object' && workerData.tarlite === true) workerGuarded(workerData);
