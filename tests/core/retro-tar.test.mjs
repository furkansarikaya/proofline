// @ts-check
// U8 (issue 338 R1-18, R2-19, R3-14, R4-12): the tar.gz reader of `proofline retro` (core/tarlite.mjs). It reads in process, from a bounded buffer, and writes nothing: a `../` name, an absolute name,
// a link and a device are counted as refused and never used, a gzip bomb and an archive with too many entries stop at a limit, and a damaged archive says why instead of giving a guess.
// A417 (issue 410 AC-1): the reader streams (entries across chunk boundaries, wanted bytes bounded by keptBytes) and the archive writer leaves out what ARCHIVE_LIST skips, never what retro reads.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { tempDir } from '../lib/tempdir.mjs';
import { tarBuffer, tgzBuffer } from '../lib/tarmake.mjs';
import { ARCHIVE_LIST, RETRO_WANT, archiveSkips, readTarGz } from '../../control-plane/agents/scripts/core/tarlite.mjs';
import { archiveEntries, archiveRun } from '../../control-plane/agents/scripts/core/runend.mjs';

const want = /^[A-Za-z0-9_-]+\/(LEDGER\.log|RUN\.yaml)$/;
const T = tempDir('retro-tar-');
const put = (/** @type {string} */ name, /** @type {Buffer} */ b) => { const f = path.join(T, name); writeFileSync(f, b); return f; };
const listing = () => readdirSync(T).sort().join(',');

test('the wanted files of a run folder are read as byte strings; the others are skipped', () => {
  const f = put('ok.tar.gz', tgzBuffer([{ name: 'R-1/', type: '5' }, { name: 'R-1/LEDGER.log', data: 'seq=1 line\n' }, { name: 'R-1/other.txt', data: 'x' }, { name: 'R-1/RUN.yaml', data: 'a: b\n' }]));
  const r = readTarGz(f, want);
  assert.equal(r.ok, true);
  assert.deepEqual([...r.files.keys()].sort(), ['R-1/LEDGER.log', 'R-1/RUN.yaml']);
  assert.equal(r.files.get('R-1/LEDGER.log'), 'seq=1 line\n');
  assert.equal(r.refused, 0);
});

test('a ../ name, an absolute name, a symbolic link, a hard link and a device are refused and counted; nothing is created anywhere', () => {
  const f = put('evil.tar.gz', tgzBuffer([
    { name: '../evil', data: 'x' }, { name: '/etc/evil', data: 'x' }, { name: 'R-2/../../up', data: 'x' },
    { name: 'R-2/LEDGER.log', type: '2', linkname: '/etc/passwd' }, { name: 'R-2/RUN.yaml', type: '1', linkname: 'R-2/LEDGER.log' }, { name: 'R-2/dev', type: '3' },
    { name: 'R-2/LEDGER.log', data: 'real\n' },
  ]));
  const before = listing();
  const r = readTarGz(f, want);
  assert.equal(r.ok, true);
  assert.equal(r.files.get('R-2/LEDGER.log'), 'real\n');
  assert.equal(r.files.size, 1);
  assert.equal(r.refused, 6);
  assert.equal(listing(), before);
  assert.ok(!readdirSync(path.dirname(T)).includes('evil'));
});

test('a gzip bomb stops at the inflated limit and says too-large; an archive over the compressed limit is not read at all', () => {
  const bomb = put('bomb.tar.gz', gzipSync(Buffer.alloc(8 * 1024 * 1024)));
  const r = readTarGz(bomb, want, { inflatedBytes: 1024 * 1024 });
  assert.equal(r.ok, false); assert.equal(r.why, 'too-large'); assert.equal(r.files.size, 0);
  const small = readTarGz(put('big.tar.gz', tgzBuffer([{ name: 'R-3/LEDGER.log', data: 'x\n'.repeat(5000) }])), want, { archiveBytes: 64 });
  assert.equal(small.ok, false); assert.equal(small.why, 'archive-too-large');
});

test('too many entries and an entry over the size limit are limits, not guesses', () => {
  const many = tgzBuffer(Array.from({ length: 50 }, (_, i) => ({ name: `R-4/f${i}`, data: 'x' })));
  const r = readTarGz(put('many.tar.gz', many), want, { entries: 10 });
  assert.equal(r.ok, false); assert.equal(r.why, 'too-many-entries');
  const big = readTarGz(put('bigentry.tar.gz', tgzBuffer([{ name: 'R-5/LEDGER.log', data: 'x'.repeat(5000) }])), want, { entryBytes: 1000 });
  assert.equal(big.ok, true); assert.equal(big.files.size, 0); assert.deepEqual(big.tooLarge, ['R-5/LEDGER.log']);
});

test('damage is named: not gzip, a truncated tar, a bad header checksum, a missing file and a symbolic link or folder as the archive itself', () => {
  assert.equal(readTarGz(put('junk.tar.gz', Buffer.from('this is not gzip')), want).why, 'not-gzip');
  const good = tarBuffer([{ name: 'R-6/LEDGER.log', data: 'y'.repeat(2000) }]);
  assert.equal(readTarGz(put('cut.tar.gz', gzipSync(good.subarray(0, 700))), want).why, 'truncated');
  const bad = Buffer.from(good); bad[0] ^= 0x55;
  assert.equal(readTarGz(put('sum.tar.gz', gzipSync(bad)), want).why, 'bad-header');
  assert.equal(readTarGz(path.join(T, 'absent.tar.gz'), want).why, 'unreadable');
  const real = put('real.tar.gz', tgzBuffer([{ name: 'R-6/LEDGER.log', data: 'z\n' }]));
  symlinkSync(real, path.join(T, 'link.tar.gz'));
  assert.equal(readTarGz(path.join(T, 'link.tar.gz'), want).why, 'not-a-file');
  mkdirSync(path.join(T, 'dir.tar.gz'));
  assert.equal(readTarGz(path.join(T, 'dir.tar.gz'), want).why, 'not-a-file');
});

test('a pax header and a GNU long name give the real name of the next entry', () => {
  const rec = (/** @type {string} */ k, /** @type {string} */ v) => { const body = ` ${k}=${v}\n`; let len = body.length + 1; while (String(len).length + body.length !== len) len = String(len).length + body.length; return `${len}${body}`; };
  const f = put('pax.tar.gz', tgzBuffer([{ name: 'PaxHeader', type: 'x', data: rec('path', 'R-7/LEDGER.log') }, { name: 'short', data: 'from pax\n' }]));
  const r = readTarGz(f, want);
  assert.equal(r.ok, true);
  assert.equal(r.files.get('R-7/LEDGER.log'), 'from pax\n');
  const longName = `R-8/${'d'.repeat(120)}/LEDGER.log`;
  const g = readTarGz(put('gnu.tar.gz', tgzBuffer([{ name: '././@LongLink', type: 'L', data: `${longName}\0` }, { name: 'cut', data: 'gnu\n' }, { name: 'R-8/LEDGER.log', data: 'plain\n' }])), /\/LEDGER\.log$/);
  assert.equal(g.files.get(longName), 'gnu\n');
  assert.equal(g.files.get('R-8/LEDGER.log'), 'plain\n');
});

test('a trailing partial block and a missing end marker are truncated, not read as a whole archive', () => {
  const body = tarBuffer([{ name: 'R-9/LEDGER.log', data: 'a\n' }]).subarray(0, 1024);
  const stray = put('stray.tar.gz', gzipSync(Buffer.concat([body, Buffer.alloc(100, 0x41)])));
  const r = readTarGz(stray, want);
  assert.equal(r.ok, false); assert.equal(r.why, 'truncated');
  const noEnd = readTarGz(put('noend.tar.gz', gzipSync(body)), want);
  assert.equal(noEnd.ok, false); assert.equal(noEnd.why, 'truncated');
  assert.equal(readTarGz(put('whole.tar.gz', gzipSync(tarBuffer([{ name: 'R-9/LEDGER.log', data: 'a\n' }]))), want).ok, true);
});

/** Seeded bytes that do not compress (a sha256 chain). @param {number} n @param {string} seed */
function noise(n, seed) {
  /** @type {Buffer[]} */ const out = []; let h = Buffer.from(seed);
  for (let got = 0; got < n; got += 32) { h = createHash('sha256').update(h).digest(); out.push(h); }
  return Buffer.concat(out).subarray(0, n);
}

test('A417: a streamed archive keeps entries that cross chunk boundaries byte for byte; wanted bytes past keptBytes are listed, never held', () => {
  const ledger = noise(200 * 1024, 'ledger').toString('latin1');
  const f = put('stream.tar.gz', tgzBuffer([{ name: 'R-10/scratch/copy.bin', data: noise(3 * 1024 * 1024 + 7, 'build') }, { name: 'R-10/LEDGER.log', data: ledger }, { name: 'R-10/RUN.yaml', data: 'state: done\n' }]));
  const r = readTarGz(f, want);
  assert.equal(r.ok, true, r.why);
  assert.equal(r.files.get('R-10/LEDGER.log'), ledger);
  assert.equal(r.files.get('R-10/RUN.yaml'), 'state: done\n');
  // the 3 MiB unwanted entry is streamed past: an archive larger than every wanted byte the reader may hold is read
  const small = readTarGz(f, want, { keptBytes: 100 * 1024, archiveBytes: 4 * 1024 * 1024 });
  assert.equal(small.ok, true);
  assert.deepEqual(small.tooLarge, ['R-10/LEDGER.log']);
  assert.equal(small.files.get('R-10/RUN.yaml'), 'state: done\n');
  assert.equal(readTarGz(f, want, { archiveBytes: 1024 * 1024 }).why, 'archive-too-large', 'the compressed limit still holds');
  assert.equal(readTarGz(f, want, { inflatedBytes: 1024 * 1024 }).why, 'too-large', 'the inflated limit still holds');
});

test('A417 review: a reader thread that fails still answers (reader-failed), and no answer in time is `timeout`, never `unreadable`', () => {
  const f = put('guard.tar.gz', tgzBuffer([{ name: 'R-11/LEDGER.log', data: 'x\n' }]));
  const failed = readTarGz(f, want, {}, { failReader: true });
  assert.equal(failed.ok, false); assert.equal(failed.why, 'reader-failed'); assert.equal(failed.files.size, 0);
  // a wait of 0 ms returns before the thread can answer: deterministic, no real wait
  const late = readTarGz(f, want, { waitMs: 0 });
  assert.equal(late.ok, false); assert.equal(late.why, 'timeout');
  assert.equal(readTarGz(f, want).files.get('R-11/LEDGER.log'), 'x\n', 'the same archive is read when the thread answers');
});

// A422 (issue 434): the Windows form (the kept entries staged in a private folder that tar walks, since the Windows tar cannot open a non-ASCII name of a -T list) is run on
// every platform too, with the same tree and the same assertions. Off Windows this form cannot fail for the Windows cause (the local tar reads a -T list of any name):
// it only shows that staging keeps exactly the list; the proof of the fix is the windows-core leg, where the -T form failed and this form passes.
for (const platform of [...new Set([process.platform, 'win32'])]) test(`A417: the archive writer and the retro reader agree on one list: scratch/ and screenshots are left out, the ledger and every other record are kept (${platform} form)`, () => {
  for (const n of ARCHIVE_LIST.reads) assert.equal(archiveSkips(n), false, `${n}: retro reads it, the writer must keep it`);
  assert.ok(RETRO_WANT.test('GH-48/LEDGER.log') && !RETRO_WANT.test('GH-48/scratch/LEDGER.log'));
  const root = path.join(T, `main-${platform}`);
  const run = path.join(root, '.agents/runs/GH-48');
  const files = { 'LEDGER.log': 'seq=1 row\n', 'RUN.yaml': 'a: b\n', 'gates/001-QA.yaml': 'gate: QA\n', 'reviews/visual-proof/report.json': '{}\n', 'reviews/visual-proof/validator.txt': 'RESULT: FAIL\n',
    'reviews/visual-proof/screenshots/en-phone.png': 'png', 'reviews/qa/shot.JPG': 'jpg', 'reviews/qa/özet-çıktı.md': 'non-ASCII name\n', 'scratch/v2-prev/index.html': '<p>copy</p>', 'scratch/notes.txt': 'x', 'results/003-architect.result.md': '| id |\n' };
  for (const [p, t] of Object.entries(files)) { mkdirSync(path.dirname(path.join(run, p)), { recursive: true }); writeFileSync(path.join(run, p), t); }
  const kept = ['GH-48', 'GH-48/LEDGER.log', 'GH-48/RUN.yaml', 'GH-48/gates', 'GH-48/gates/001-QA.yaml', 'GH-48/results', 'GH-48/results/003-architect.result.md', 'GH-48/reviews', 'GH-48/reviews/qa', 'GH-48/reviews/qa/özet-çıktı.md',
    'GH-48/reviews/visual-proof', 'GH-48/reviews/visual-proof/report.json', 'GH-48/reviews/visual-proof/screenshots', 'GH-48/reviews/visual-proof/validator.txt'];
  assert.deepEqual(archiveEntries(run), kept);
  /** @type {string[]} */ const said = [];
  const ctx = /** @type {any} */ ({ config: () => ({ get: (/** @type {string} */ _k, /** @type {string} */ d) => d }), sharedMain: () => root, cwd: root, childEnv: () => ({ ...process.env, LC_ALL: 'C' }), out: (/** @type {string} */ s) => said.push(s) });
  archiveRun(ctx, 'GH-48', run, platform);
  const dir = path.join(root, '.agents/local/archive/GH-48');
  const arc = readdirSync(dir).find((n) => n.endsWith('.tar.gz')) ?? '';
  assert.deepEqual(readdirSync(dir), [arc], 'only the archive is left (no staging folder)');
  assert.match(said.join(''), /evidence archived: /);
  const r = readTarGz(path.join(dir, arc), /^GH-48\/.+[^/]$/);
  assert.equal(r.ok, true, r.why);
  // the reader keeps names as the archive's bytes (latin1 strings); the writer passed them to tar as UTF-8
  const names = [...r.files.keys()].map((k) => Buffer.from(k, 'latin1').toString('utf8')).sort();
  assert.deepEqual(names, kept.filter((k) => k in Object.fromEntries(Object.keys(files).map((p) => [`GH-48/${p}`, 1]))).sort());
  assert.equal(r.files.get(Buffer.from('GH-48/reviews/qa/özet-çıktı.md', 'utf8').toString('latin1')), 'non-ASCII name\n');
  assert.equal(r.files.get('GH-48/LEDGER.log'), 'seq=1 row\n');
});

test('A422 (issue 434): a failed archive names what tar said, so a failure on another platform can be read from its log; nothing is left behind', { skip: process.platform === 'win32' && 'the stand-in tar is a sh script' }, () => {
  const root = path.join(T, 'main-fail');
  const run = path.join(root, '.agents/runs/GH-49');
  mkdirSync(run, { recursive: true }); writeFileSync(path.join(run, 'LEDGER.log'), 'seq=1 row\n');
  const bin = path.join(T, 'bin-fail'); mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'tar'), '#!/bin/sh\necho "tar: first line" >&2\necho "tar.exe: : Couldn\'t visit directory: No such file or directory" >&2\nexit 2\n', { mode: 0o755 });
  const ctx = /** @type {any} */ ({ config: () => ({ get: (/** @type {string} */ _k, /** @type {string} */ d) => d }), sharedMain: () => root, cwd: root,
    childEnv: () => ({ ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, LC_ALL: 'C' }), out: () => {} });
  assert.throws(() => archiveRun(ctx, 'GH-49', run), (/** @type {any} */ e) => /could not archive the records of GH-49 into .*; tar -c exit 2: tar: first line \| tar\.exe: : Couldn't visit directory: No such file or directory; the run is kept/.test(e.message));
  assert.deepEqual(readdirSync(path.join(root, '.agents/local/archive/GH-49')), [], 'the partial archive is removed');
  assert.deepEqual(readdirSync(run), ['LEDGER.log'], 'the run is kept');
});
