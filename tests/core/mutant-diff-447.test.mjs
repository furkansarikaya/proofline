// @ts-check
// A438 (issue 447 AC-2, reopened): the reviewer's MUTATION is a recorded, replayable artifact. `build-record <ID> mutant-record ... --diff PATH` takes a unified diff the reviewer
// wrote inside the run folder, validates it as DATA (a regular file, no link, inside the run folder, a size cap, text only, touching only the named product file, no path
// traversal), copies it to a control-plane place under the run (`reviews/test-trust/tests/mutants/`, a new file per content, never rewritten) and seals its sha256 in the ledger
// row; `mutant-list` prints the copy's path and sha (or `diff missing`), and the implementer replays it with plain `git apply` inside `scratch/mutant-copy/`.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { before, test } from 'node:test';
import { cleanEnv, project, refused, useCoreRun } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { sameOpenedFile } from '../../control-plane/agents/scripts/core/testreviewresults.mjs';
import { accepted, warm } from './evidence-repair-lib.mjs';
import { A } from './lifecycle-s2-lib.mjs';

useCoreRun(runCore);
const CRIT = { cls: 'CRITICAL' };
before(() => { warm([[]]); project(CRIT); });

const RUN = '.agents/runs/LC';
/** @param {string} d @param {string[]} args @param {string} [role] */
const BR = (d, args, role = 'reviewer') => A(d, ['build-record', 'LC', ...args], { role });
/** A fresh run whose product file impl.txt holds three lines (the fixture's own file is empty). */
function fresh() { const d = project(CRIT); writeFileSync(path.join(d, 'impl.txt'), 'limit = 3\nif n > limit\nreturn n\n'); return d; }
/** A one-line mutant of impl.txt as a git-style unified diff: line 2 replaced, the others as context. @param {string} _d @param {string} to */
const mutantOf = (_d, to) => `--- a/impl.txt\n+++ b/impl.txt\n@@ -1,3 +1,3 @@\n limit = 3\n-if n > limit\n+${to}\n return n\n`;
/** Write TEXT to the run's scratch folder and return its repository-relative path. @param {string} d @param {string} name @param {string | Buffer} text */
function scratch(d, name, text) {
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'scratch', name), text);
  return `${RUN}/scratch/${name}`;
}
const sha = (/** @type {string | Buffer} */ b) => createHash('sha256').update(b).digest('hex');
const REC = ['mutant-record', 'impl.txt', 'L1.lit', 'survived', '--unit', 'impl.txt:fitSize'];

test('AC-2 diff: a recorded diff is copied under the run, its sha sealed, and mutant-list prints its path and sha; a row without one says diff missing', () => {
  const d = fresh();
  const text = mutantOf(d, 'MUTATED');
  accepted(BR(d, [...REC, '--diff', scratch(d, 'm1.diff', text)]), 'a record with a diff');
  accepted(BR(d, ['mutant-record', 'impl.txt', 'L1.other', 'killed', '--unit', 'impl.txt:fitSize']), 'a record without a diff');
  const list = BR(d, ['mutant-list'], 'implementer').out;
  const m = /^impl\.txt impl\.txt:fitSize L1\.lit survived base current diff=(\S+) sha=([0-9a-f]{12})$/m.exec(list);
  assert.ok(m, list);
  assert.match(m[1], /^\.agents\/runs\/LC\/reviews\/test-trust\/tests\/mutants\/[^/]+\.diff$/, 'the copy lives in the control plane\'s place under the run');
  assert.equal(readFileSync(path.join(d, m[1]), 'utf8'), text, 'the copy holds the reviewer\'s diff');
  assert.equal(m[2], sha(text).slice(0, 12));
  assert.match(list, /^impl\.txt impl\.txt:fitSize L1\.other killed base current diff missing$/m, 'an older or diff-less row stays valid and is marked');
  const ledger = readFileSync(path.join(d, RUN, 'LEDGER.log'), 'utf8');
  assert.ok(ledger.includes(`@${sha(text)}`), 'the full sha256 is in the sealed ledger row');
});

test('AC-2 diff: a diff touching another file, a link, a path outside the run folder, an oversized or a non-text diff, path traversal and a diff with no hunk are refused', () => {
  const d = fresh();
  const other = mutantOf(d, 'X').replaceAll('impl.txt', 'impl_test.txt');
  refused(BR(d, [...REC, '--diff', scratch(d, 'o.diff', other)]), 'a diff of another file', 'touches impl_test.txt');
  const two = `${mutantOf(d, 'X')}--- a/other.txt\n+++ b/other.txt\n@@ -1 +1 @@\n-a\n+b\n`;
  refused(BR(d, [...REC, '--diff', scratch(d, 'two.diff', two)]), 'a diff of the file and another', 'touches other.txt');
  const trav = mutantOf(d, 'X').replaceAll('a/impl.txt', 'a/../impl.txt').replaceAll('b/impl.txt', 'b/../impl.txt');
  refused(BR(d, [...REC, '--diff', scratch(d, 't.diff', trav)]), 'path traversal in the diff', 'touches ../impl.txt');
  const real = scratch(d, 'real.diff', mutantOf(d, 'X'));
  symlinkSync('real.diff', path.join(d, RUN, 'scratch/link.diff'));
  refused(BR(d, [...REC, '--diff', `${RUN}/scratch/link.diff`]), 'a link', 'not a regular file');
  writeFileSync(path.join(d, 'outside.diff'), mutantOf(d, 'X'));
  refused(BR(d, [...REC, '--diff', 'outside.diff']), 'a diff outside the run folder', 'inside the run folder');
  refused(BR(d, [...REC, '--diff', `${RUN}/scratch/../../../../outside.diff`]), 'traversal out of the run folder', 'inside the run folder');
  refused(BR(d, [...REC, '--diff', scratch(d, 'big.diff', `${mutantOf(d, 'X')}${'x'.repeat(70 * 1024)}\n`)]), 'an oversized diff', 'larger than');
  refused(BR(d, [...REC, '--diff', scratch(d, 'bin.diff', Buffer.from(`${mutantOf(d, 'X')}\0\n`))]), 'a non-text diff', 'not text');
  refused(BR(d, [...REC, '--diff', scratch(d, 'nohunk.diff', '--- a/impl.txt\n+++ b/impl.txt\n')]), 'a diff without a hunk', 'no hunk');
  refused(BR(d, [...REC, '--diff', scratch(d, 'bin2.diff', 'diff --git a/impl.txt b/impl.txt\nGIT binary patch\nliteral 1\n')]), 'a binary patch', 'not a plain unified diff');
  refused(BR(d, [...REC, '--diff', real], 'implementer'), 'an implementer cannot record', 'mutant-record is the reviewer\'s');
  assert.match(BR(d, ['mutant-list'], 'implementer').out, /^MUTANTS: 0 /m, 'nothing refused was recorded');
});

test('AC-2 diff: the implementer replays a listed diff with plain git apply inside scratch/mutant-copy; the project is not touched', () => {
  const d = fresh();
  const before0 = readFileSync(path.join(d, 'impl.txt'), 'utf8');
  accepted(BR(d, [...REC, '--diff', scratch(d, 'm1.diff', mutantOf(d, 'MUTATED'))]), 'record');
  accepted(BR(d, ['mutant-copy'], 'implementer'), 'the copy');
  const p = /^impl\.txt .* diff=(\S+) sha=/m.exec(BR(d, ['mutant-list'], 'implementer').out)?.[1] ?? '';
  const copy = path.join(d, RUN, 'scratch/mutant-copy');
  // the command mutant-list names: git -C <the copy> apply ../../<path inside the run> (git -C is the form the runtime hook lets a specialist use)
  assert.match(BR(d, ['mutant-list'], 'implementer').out, /`git -C \.agents\/runs\/LC\/scratch\/mutant-copy apply \.\.\/\.\.\/<PATH without \.agents\/runs\/LC\/>`/);
  const r = spawnSync('git', ['-C', copy, 'apply', `../../${p.slice(`${RUN}/`.length)}`], { cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  // A449: on Windows git apply writes the patched file with CRLF (core.autocrlf), so the line is compared without its line ending; the project file is not written by git
  assert.equal(readFileSync(path.join(copy, 'impl.txt'), 'utf8').split(/\r?\n/)[1], 'MUTATED', 'the mutant is applied in the copy');
  assert.equal(readFileSync(path.join(d, 'impl.txt'), 'utf8'), before0, 'the project file is unchanged (byte for byte: git apply ran in the copy only)');
});

test('AC-2 diff: a second record of the same mutant writes a new copy and keeps the first diff file intact', () => {
  const d = fresh();
  const t1 = mutantOf(d, 'FIRST'); const t2 = `diff --git a/impl.txt b/impl.txt\nindex 1a2b3c4..5d6e7f8 100644\n${mutantOf(d, 'SECOND')}`;   // the second in the shape `git diff` writes
  accepted(BR(d, [...REC, '--diff', scratch(d, 'm1.diff', t1)]), 'first');
  const dir = path.join(d, RUN, 'reviews/test-trust/tests/mutants');
  const [first] = readdirSync(dir);
  accepted(BR(d, [...REC, '--diff', scratch(d, 'm1.diff', t2)]), 'second, same id, new content');
  const files = readdirSync(dir).sort();
  assert.equal(files.length, 2, files.join(' '));
  assert.equal(readFileSync(path.join(dir, first), 'utf8'), t1, 'the first copy is never rewritten');
  const list = BR(d, ['mutant-list'], 'implementer').out;
  assert.match(list, new RegExp(`sha=${sha(t2).slice(0, 12)}$`, 'm'), 'the list shows the latest row');
  writeFileSync(path.join(dir, files.find((f) => f !== first) ?? ''), 'tampered\n');
  assert.match(BR(d, ['mutant-list'], 'implementer').out, /diff=\S+ sha=[0-9a-f]{12} \(altered: the file no longer matches the sealed sha\)$/m, 'a changed copy is reported, not trusted');
});

// A439 (review of A438): a diff that creates content from nothing, an empty hunk, a `\` line outside a hunk and a CRLF diff (git apply refuses it: unreplayable) are refused;
// a FIFO given as --diff is refused without being opened for a blocking read; a FIFO swapped in for a recorded copy makes mutant-list say so instead of hanging
/** Windows has no named pipe made by mkfifo (A448: the FIFO checks run on POSIX only; the diff checks run everywhere). */
const noFifo = process.platform === 'win32' ? 'mkfifo does not exist on Windows' : false;

test('A439: creation and empty hunks, a stray backslash line and CRLF are refused', () => {
  const d = fresh();
  const H = '--- a/impl.txt\n+++ b/impl.txt\n';
  refused(BR(d, [...REC, '--diff', scratch(d, 'c.diff', `${H}@@ -0,0 +1 @@\n+x\n`)]), 'a creation hunk', 'removes or keeps no line');
  refused(BR(d, [...REC, '--diff', scratch(d, 'e.diff', `${H}@@ -1,0 +1,0 @@\n`)]), 'an empty hunk', 'removes or keeps no line');
  refused(BR(d, [...REC, '--diff', scratch(d, 'b.diff', `\\ No newline at end of file\n${mutantOf(d, 'X')}`)]), 'a backslash line outside a hunk', 'line 1 is not a plain unified diff');
  refused(BR(d, [...REC, '--diff', scratch(d, 'crlf.diff', mutantOf(d, 'X').replaceAll('\n', '\r\n'))]), 'a CRLF diff', 'carriage return');
});

test('A439: a FIFO input is refused', { skip: noFifo }, () => {
  const d = fresh();
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  spawnSync('mkfifo', [path.join(d, RUN, 'scratch/fifo.diff')]);
  refused(BR(d, [...REC, '--diff', `${RUN}/scratch/fifo.diff`]), 'a FIFO', 'not a regular file');
});

test('A439: a FIFO swapped in for a recorded copy is reported by mutant-list, which does not block on it', { skip: noFifo }, () => {
  const d = fresh();
  accepted(BR(d, [...REC, '--diff', scratch(d, 'm1.diff', mutantOf(d, 'X'))]), 'record');
  const dir = path.join(d, RUN, 'reviews/test-trust/tests/mutants');
  const [name] = readdirSync(dir);
  rmSync(path.join(dir, name)); spawnSync('mkfifo', [path.join(dir, name)]);
  const r = spawnSync('sh', ['.agents/scripts/agent.sh', 'build-record', 'LC', 'mutant-list'], { cwd: d, encoding: 'utf8', env: cleanEnv({ AGENT_ROLE: 'implementer' }), timeout: 20000 });
  assert.equal(r.signal, null, 'mutant-list did not hang');
  assert.match(`${r.stdout}${r.stderr}`, /diff=\S+ sha=[0-9a-f]{12} \(altered: not a regular file\)$/m, `${r.stdout}${r.stderr}`);
});

// A448 (issue 475 AC-1): the post-open identity check of --diff. On POSIX the inode and device of the path and of the open descriptor must agree (a file swapped in between is
// refused, A439); on Windows an lstat and an fstat of the same file do not report the same ino/dev (likely libuv reports another volume serial or file id through the path than through the handle; not shown), so there the size and mtime of
// the two must agree (the real path is compared by the caller). Injected stat results: the Windows case is covered on every host.
test('A448 sameOpenedFile: POSIX compares inode and device; Windows compares size and mtime, not the unreliable ino/dev', () => {
  const st = (/** @type {number} */ ino, /** @type {number} */ dev, /** @type {number} */ size, /** @type {number} */ mtimeMs) => ({ ino, dev, size, mtimeMs });
  const opened = st(4242, 16777220, 88, 1765296000123.5);
  assert.equal(sameOpenedFile(st(4242, 16777220, 88, 1765296000123.5), opened, 'linux'), true, 'posix: the same file is accepted');
  assert.equal(sameOpenedFile(st(4243, 16777220, 88, 1765296000123.5), opened, 'linux'), false, 'posix: another inode (a swapped file of the same size and mtime) is refused');
  assert.equal(sameOpenedFile(st(4242, 16777221, 88, 1765296000123.5), opened, 'darwin'), false, 'posix: another device is refused');
  assert.equal(sameOpenedFile(st(4242, 16777220, 89, 1765296000999), opened, 'linux'), true, 'posix: identity is the inode, size and mtime are not consulted (the bytes read are judged)');
  // win32: the lstat and the fstat of one file differ in ino and dev (seen on the Windows runner, run 48337358561)
  const winOpened = st(2814749767106560, 0, 88, 1765296000123.5);
  assert.equal(sameOpenedFile(st(2814749767106561, 3043215660, 88, 1765296000123.5), winOpened, 'win32'), true, 'win32: the same file with differing ino/dev is accepted');
  assert.equal(sameOpenedFile(st(2814749767106561, 3043215660, 89, 1765296000123.5), winOpened, 'win32'), false, 'win32: a different size is refused');
  assert.equal(sameOpenedFile(st(2814749767106561, 3043215660, 88, 1765296000124), winOpened, 'win32'), false, 'win32: a different mtime is refused');
  assert.equal(sameOpenedFile(null, winOpened, 'win32'), false, 'win32: no stat of the path is refused');
  assert.equal(sameOpenedFile(null, opened, 'linux'), false, 'posix: no stat of the path is refused');
});
