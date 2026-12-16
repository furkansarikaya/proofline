// @ts-check
// A475 (issue 521): a path the core read from a plan, a record or git output is a byte string holding UTF-8 (A464); handing it to `fs` as it is encoded it twice, so an existing
// non-ASCII scope path "did not exist" at freeze, was `missing` in every scope snapshot, and `git status` refused any changed non-ASCII path. One rule now stands at the file system
// boundary (wirebytes.mjs `fsPath`/`fsAt`/`argText`); these tests drive the real control plane with Turkish file names, a name with spaces, and the NFC and NFD spellings of a name.
// The NFC and NFD spellings are distinct byte strings; a file system that folds them (APFS looks names up either way) is detected, and only what that platform can hold is asserted.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { A, AS, accepted, commitAll, must, project, scaffold, tmp, wclose, wopen } from '../lib/harness.mjs';
import { argText, fsAt, fsPath, utf8Text } from '../../control-plane/agents/scripts/core/wirebytes.mjs';
import { diffNames, needsCQuote, trackedPaths, zNames } from '../../control-plane/agents/scripts/core/git.mjs';
import { lostPaths } from '../../control-plane/agents/scripts/core/gatecmd.mjs';
import { runUserCommand } from '../../control-plane/agents/scripts/core/proc.mjs';
import { scopeWords } from '../../control-plane/agents/scripts/core/shellglob.mjs';
import { builtinScan } from '../../control-plane/agents/scripts/core/secretscan.mjs';

const RUN = '.agents/runs/LC';
const TURKISH = ['menü.txt', 'şığçö.txt', 'ş ı ğ.txt'];
const NFC = 'çiçek ü.txt'.normalize('NFC');
const NFD = 'çiçek ü.txt'.normalize('NFD');
/** The byte string the core holds for a name (its UTF-8 bytes, one char per byte). @param {string} s */
const bytes = (s) => Buffer.from(s, 'utf8').toString('latin1');
const POSIX = process.platform !== 'win32';
const NOTICE = 'note: changed scope paths without a RED record yet';

/** @param {string} d @param {string} f @param {string} t */
const wr = (d, f, t) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t); };

/** Does this file system find a file written in one Unicode normalization under the other (APFS, HFS+)? Probed in a folder of its own. */
function foldsNormalization() {
  const d = tmp('nfc-');
  try { writeFileSync(path.join(d, NFC), 'x'); return existsSync(path.join(d, NFD)); } finally { rmSync(d, { recursive: true, force: true }); }
}

/**
 * A frozen orchestrated run at IMPLEMENTING whose scope is NAMES, each present at the base. @param {string[]} names @returns {string}
 */
function run(names) {
  const d = scaffold({ fresh: true });
  for (const n of names) wr(d, n, `${n}\n`);
  const scope = names.flatMap((p) => [`  - path: ${p}`, '    criteria: [AC-1]']);
  wr(d, `${RUN}/PLAN.md`, `${['---', 'scope:', ...scope, '---', '# Plan', '', '## Assumptions', 'none', '', '## Architecture', 'one storage map; no new module'].join('\n')}\n`);
  commitAll(d, 'the project at the run base');
  must(d, ['classify', 'LC', 'COMPLEX']);
  must(d, ['baseline', 'LC']);
  appendFileSync(path.join(d, RUN, 'EVIDENCE.md'), 'discovered\n');
  appendFileSync(path.join(d, RUN, 'PLAN.md'), 'planned\n');
  accepted(A(d, ['freeze', 'LC'], { bind: true }), `freeze of ${names.join(', ')}`);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'handoff IMPLEMENTING (the scope check)');
  return d;
}

/** A worker-evidence record of the implementer. @param {string} d @param {string} phase @param {string} target */
function ev(d, phase, target) {
  const extra = phase === 'RED' ? 'expected_failure: lookup returns undefined instead of the stored value\n' : phase === 'GREEN' ? 'test_durations: lookup returns the stored value=1\n' : '';
  return A(d, ['worker-evidence', 'LC', phase, phase === 'RED' ? 'fail' : 'pass'], { role: 'implementer', input: `command: go test ./...\ntarget: ${target}\n${extra}` });
}

/** The scope_snapshot line of a record. @param {string} d @param {string} rec */
const snapshot = (d, rec) => (readFileSync(path.join(d, RUN, 'worker-evidence', rec), 'utf8').split('\n').find((l) => l.startsWith('scope_snapshot: ')) ?? '');

test('A475 helper: a byte-string path names the file its UTF-8 bytes name; ASCII and real text pass unchanged; the Windows branch decodes', () => {
  const d = tmp('fsp-');
  try {
    for (const n of [...TURKISH, NFC]) {
      writeFileSync(path.join(d, n), 'x');
      assert.equal(existsSync(`${d}/${bytes(n)}`), false, `premise: the byte string handed to fs as it is names another file (${n})`);
      assert.equal(existsSync(fsAt(d, bytes(n))), true, `fsAt finds ${n}`);
      assert.equal(readFileSync(fsAt(d, bytes(n)), 'latin1'), 'x');
    }
    assert.equal(fsPath('plain/a b.txt'), 'plain/a b.txt', 'ASCII is unchanged');
    assert.equal(fsPath('日本.txt'), '日本.txt', 'a string with a character above U+00FF is real text, unchanged');
    assert.equal(fsPath(bytes('menü.txt'), 'win32'), 'menü.txt', 'Windows: the decoded text');
    assert.equal(fsAt('C:/p', bytes('ş ı.txt'), 'win32'), 'C:/p/ş ı.txt');
    assert.equal(fsPath('a\xffb', 'win32'), 'a\xffb', 'Windows: not valid UTF-8, kept as it is (names no file git wrote)');
    assert.deepEqual(fsPath(bytes('menü.txt'), 'linux'), Buffer.from('menü.txt', 'utf8'), 'POSIX: the exact bytes');
    assert.equal(argText(bytes('ş ı ğ.txt')), 'ş ı ğ.txt'); assert.equal(argText('a\xffb'), 'a\xffb'); assert.equal(utf8Text('a\xc3'), null);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Linux keeps any byte sequence as a name; APFS refuses a name that is not valid UTF-8 (EILSEQ) and Windows names are UTF-16, so neither can hold one.
test('A475 helper: a name that is not valid UTF-8 is reached byte for byte', { skip: process.platform !== 'linux' ? 'only Linux file systems hold a name that is not valid UTF-8' : false }, () => {
  const d = tmp('fsp-');
  try {
    const raw = Buffer.from([0x61, 0xff, 0xfe, 0x2e, 0x74]);
    writeFileSync(Buffer.concat([Buffer.from(`${d}/`), raw]), 'y');
    assert.equal(readFileSync(fsAt(d, raw.toString('latin1')), 'latin1'), 'y');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('A475 needsCQuote: a non-ASCII name that is valid UTF-8 is carried; control characters, a quote, a backslash, invalid UTF-8 and a bidi control are not', () => {
  for (const n of [...TURKISH, NFC, NFD, 'café', '日本語', 'plain.txt', 'a b.txt']) assert.equal(needsCQuote(bytes(n)), false, JSON.stringify(n));
  for (const n of ['a\u001bb', 'a\nb', 'a\u007fb', 'a"b', 'a\\b', 'a\u0085b', 'x\u202ey']) assert.equal(needsCQuote(bytes(n)), true, JSON.stringify(n));
  assert.equal(needsCQuote('a\xffb'), true, 'not valid UTF-8');
});

test('A475: Turkish names and a name with spaces pass freeze, the scope check, RED/GREEN/REFACTOR, the GREEN-after-change check, the notice, IMPLEMENTED and the SECRETS scan', () => {
  const d = run(TURKISH);
  const w = wopen(d);
  // the notice of A474: a changed scope path without RED is named (the comparison with the base reads NUL-separated names)
  appendFileSync(path.join(d, 'menü.txt'), 'changed before its RED\n');
  const r1 = accepted(ev(d, 'RED', 'şığçö.txt,ş ı ğ.txt'), 'RED of two Turkish paths');
  assert.match(r1.out, new RegExp(`^${NOTICE}.*: menü\\.txt;`, 'm'), r1.out);
  for (const n of TURKISH) assert.ok(new RegExp(`(^|;| )${n}=[0-9a-f]{64};`).test(snapshot(d, 'RED-1.yaml')), `the snapshot hashes ${n}, never "missing": ${snapshot(d, 'RED-1.yaml')}`);
  accepted(ev(d, 'RED', 'menü.txt'), 'RED of menü.txt');
  const same = ev(d, 'GREEN', 'ş ı ğ.txt');
  assert.notEqual(same.status, 0, 'GREEN with no implementation change accepted');
  assert.match(same.text, /no implementation file changed since the RED record for ş ı ğ\.txt/, same.text);
  // the fix: a secret written into a Turkish-named file, which the SECRETS scan below must find
  appendFileSync(path.join(d, 'ş ı ğ.txt'), `const token = "ghp_${'a'.repeat(36)}";\n`);
  appendFileSync(path.join(d, 'şığçö.txt'), 'fixed\n');
  accepted(ev(d, 'GREEN', 'şığçö.txt,ş ı ğ.txt,menü.txt'), 'GREEN after the change');
  accepted(ev(d, 'REFACTOR', 'ş ı ğ.txt'), 'REFACTOR');
  wclose(d, w);
  accepted(A(d, ['verify-scope', 'LC']), 'the scope check with three changed non-ASCII paths (git status no longer refuses them)');
  wr(d, `${RUN}/reports/001-impl.md`, '# implementation\n\nthe change is in the scope files\n');
  accepted(AS(d, 'implementer', ['submit', 'LC', '--result', 'DONE', '--confidence', 'high', '--artifact', 'reports/001-impl.md']), 'implementer DONE');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'handoff IMPLEMENTED');
  rmSync(path.join(d, '.agents/scripts/secret-scan.sh'), { force: true });   // the harness's stub scanner: the built-in scanner of the core runs
  const scan = accepted(A(d, ['secret-scan', 'LC']), 'secret-scan');
  assert.match(scan.out, /^gate recorded: LC 001-SECRETS \(fail\)$/m, scan.out);
  const gate = readdirSync(path.join(d, RUN, 'gates')).find((f) => /-SECRETS\.yaml$/.test(f)) ?? '';
  const text = readFileSync(path.join(d, RUN, 'gates', gate), 'utf8');
  assert.match(text, /^result: "fail"$/m, `the secret in a Turkish-named file failed the gate: ${text}`);
  assert.match(text, /^finding: SECRETS-1\|blocking\|ş ı ğ\.txt:2\|secret pattern github_token\|/m, text);
});

test('A475: an untracked non-ASCII file outside the scope is a scope finding, no longer an unsupported path', { skip: !POSIX ? 'the core legs of Windows run this name in the scope test above' : false }, () => {
  const d = run(['menü.txt']);
  wr(d, 'notlar/çizim.txt', 'a sketch\n');
  const r = A(d, ['verify-scope', 'LC']);
  assert.notEqual(r.status, 0);
  assert.match(r.text, /notlar\/çizim\.txt/, r.text);
  assert.doesNotMatch(r.text, /c-quote/, r.text);
});

test('A475: the built-in scanner reads a non-ASCII file and a non-ASCII folder given as byte strings', () => {
  const d = tmp('ss521-');
  try {
    wr(d, 'gizli/şifre.txt', `k = "AKIA${'ABCDEFGHIJKLMNOP'}"\n`);
    const ctx = /** @type {any} */ ({ childEnv: () => ({ ...process.env, LC_ALL: 'C' }), root: d, configFile: path.join(d, 'none.yaml') });
    for (const p of [bytes('gizli/şifre.txt'), bytes('gizli'), '.']) {
      const r = builtinScan(ctx, d, [p]);
      assert.equal(r.status, 1, `${p}: ${r.stderr}`);
      assert.equal(r.stdout, `${bytes('gizli/şifre.txt')}:1:aws_access_key_id\n`, p);
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('A475: the NFC and the NFD spelling of a name each pass freeze, RED and GREEN when the file on disk has that spelling', () => {
  const folds = foldsNormalization();
  for (const name of [NFC, NFD]) {
    const d = run([name]);
    const w = wopen(d);
    accepted(ev(d, 'RED', name), `RED of the ${name === NFC ? 'NFC' : 'NFD'} name`);
    assert.ok(snapshot(d, 'RED-1.yaml').includes(`${name}=`) && !snapshot(d, 'RED-1.yaml').includes('missing'), snapshot(d, 'RED-1.yaml'));
    appendFileSync(path.join(d, name), 'fixed\n');
    accepted(ev(d, 'GREEN', name), 'GREEN after the change');
    wclose(d, w);
    // the other spelling is another byte string: a file system that folds the two finds the file under it, one that keeps bytes does not (A475: the core adds no normalization)
    const other = name === NFC ? NFD : NFC;
    assert.equal(existsSync(fsAt(d, bytes(other))), folds, `lookup of the other spelling follows the file system (folds: ${folds})`);
  }
});

// ---- fix round 1 ---------------------------------------------------------------------------------------------------------------------------------------------------------------

test('A475 fix round 1 (B1): a leading U+FEFF is part of the name: refused where a changed path is read, never dropped by fsPath or argText', () => {
  const n = bytes('﻿key.js');
  assert.equal(needsCQuote(n), true, 'a name with a BOM is refused');
  assert.equal(fsPath(n, 'win32'), '﻿key.js', 'Windows: the BOM stays in the name');
  assert.equal(argText(n), '﻿key.js', 'a process argument keeps the BOM');
  assert.equal(utf8Text(n), '﻿key.js');
});

test('A475 fix round 1: an invisible or default-ignorable character in a name is refused; a no-break space and Turkish letters are not', () => {
  const hidden = ['\u00ad', '\u034f', '\u115f', '\u1160', '\u17b4', '\u17b5', '\u180b', '\u180e', '\u180f', '\u3164', '\ufe00', '\ufe0f', '\uffa0', '\u{e0001}', '\u{e007f}', '\u{e0100}', '\u{e01ef}', '\u200b', '\u2028', '\u202e', '\u0600',
    '\ufff0', '\ufff8', '\u{e0080}', '\u{e00ff}', '\u{e01f0}', '\u{e0fff}'];   // the last six: unassigned default-ignorable code points
  for (const c of hidden) assert.equal(needsCQuote(bytes(`a${c}b.txt`)), true, `U+${c.codePointAt(0)?.toString(16)}`);
  for (const n of ['a\u00a0b.txt', 'İğüşöçı.txt', 'naïve.md']) assert.equal(needsCQuote(bytes(n)), false, JSON.stringify(n));
});

test('A475 fix round 1: scopeWords keeps a path with a blank whole, drops blanks around a path and empty entries, and expands a glob word as before', () => {
  const d = tmp('sw-');
  try {
    writeFileSync(path.join(d, 'x1.md'), ''); writeFileSync(path.join(d, 'x2.md'), '');
    assert.deepEqual(scopeWords(['ş ı ğ.txt', '  a.txt ', '', '   ', 'x*.md', ' lead space.txt'], d), ['ş ı ğ.txt', 'a.txt', 'x1.md', 'x2.md', 'lead space.txt']);
    assert.deepEqual(scopeWords(['x*.md', 'a b'], d, false), ['x*.md', 'a b'], 'no expansion when asked not to');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('A475 fix round 1 (S1): six one-letter files of the base do not switch the language check off; a name that is not in the base exempts nothing', () => {
  const letters = ['ş', 'ı', 'ğ', 'ç', 'ö', 'ü'];
  const d = scaffold({ fresh: true });
  for (const n of letters) wr(d, n, `${n}\n`);
  wr(d, `${RUN}/PLAN.md`, `${['---', 'scope:', ...letters.flatMap((p) => [`  - path: ${p}`, '    criteria: [AC-1]']), '---', '# Plan', '', '## Assumptions', 'none', '', '## Architecture', `one storage map; the words ${letters.join(' ')} are prose`].join('\n')}\n`);
  commitAll(d, 'the project at the run base');
  must(d, ['classify', 'LC', 'COMPLEX']); must(d, ['baseline', 'LC']);
  appendFileSync(path.join(d, RUN, 'EVIDENCE.md'), 'discovered\n'); appendFileSync(path.join(d, RUN, 'PLAN.md'), 'planned\n');
  const f = A(d, ['freeze', 'LC'], { bind: true });
  assert.notEqual(f.status, 0, 'one-letter names switched the language check off');
  assert.match(f.text, /language: run artifacts are English/, f.text);
  // a Turkish name the base does not have (a new file) is checked as before
  const e = scaffold({ fresh: true });
  wr(e, `${RUN}/PLAN.md`, `${['---', 'scope:', '  - path: şığçö.txt', '    new: true', '    criteria: [AC-1]', '---', '# Plan', '', '## Assumptions', 'none', '', '## Architecture', 'one storage map; no new module'].join('\n')}\n`);
  commitAll(e, 'the project at the run base');
  must(e, ['classify', 'LC', 'COMPLEX']); must(e, ['baseline', 'LC']);
  appendFileSync(path.join(e, RUN, 'EVIDENCE.md'), 'discovered\n'); appendFileSync(path.join(e, RUN, 'PLAN.md'), 'planned\n');
  const g = A(e, ['freeze', 'LC'], { bind: true });
  assert.notEqual(g.status, 0, 'a name the base does not have was exempted');
  assert.match(g.text, /language: run artifacts are English/, g.text);
});

test('A475 fix round 1 (S2): a committed name with a line break is refused by the -z readers (a delivered run\'s base comparison), a Turkish one is carried', { skip: !POSIX ? 'Windows cannot create a file name with a line break' : false }, () => {
  const d = tmp('z-');
  try {
    const env = { PATH: process.env.PATH ?? '', HOME: d, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid', LC_ALL: 'C' };
    const g = (/** @type {string[]} */ ...a) => { const r = spawnSync('git', ['-C', d, ...a], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    g('init', '-q', '-b', 'main'); writeFileSync(path.join(d, 'a.txt'), 'a\n'); g('add', '.'); g('commit', '-q', '-m', 'base');
    const base = g('rev-parse', 'HEAD');
    const ctx = /** @type {any} */ ({ cwd: d, root: d, env, gitBlank: [], ctpBase: base, childEnv: () => env, once: (/** @type {string} */ _k, /** @type {() => unknown} */ f) => f(), sharedMain: () => d });
    writeFileSync(path.join(d, 'menü.txt'), 'm\n'); g('add', '.'); g('commit', '-q', '-m', 'turkish');
    assert.deepEqual(trackedPaths(ctx), [bytes('menü.txt')], 'a Turkish name is carried as its bytes');
    assert.deepEqual(diffNames(ctx, base), [bytes('menü.txt')]);
    writeFileSync(path.join(d, 'a\nb'), 'x\n'); g('add', '.'); g('commit', '-q', '-m', 'newline');
    assert.throws(() => trackedPaths(ctx), /input not supported \(a changed path git would c-quote\)/, 'trackedPaths against the base');
    assert.throws(() => diffNames(ctx, base), /input not supported/, 'diffNames');
    assert.throws(() => zNames('ok.txt\0a"b\0'), /input not supported/, 'a double quote');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('A475 fix round 1 (security 5): a changed path git still has a file for, which the file system cannot find, is lost (SECRETS stops); a deletion is not', () => {
  assert.deepEqual(lostPaths(['gone.txt', 'lost-new.txt', 'lost-tracked.txt'], new Set(['lost-new.txt']), new Set(['gone.txt', 'lost-tracked.txt']), new Set(['gone.txt'])), ['lost-new.txt', 'lost-tracked.txt']);
  assert.deepEqual(lostPaths(['gone.txt'], new Set(), new Set(), new Set()), [], 'a path committed as deleted since the base is neither untracked nor indexed');
});

test('A475 fix round 1 (S3): the REVIEW_TESTS scan reads a changed code file with a Turkish name (no NOT SCANNED)', () => {
  const file = 'lib/çizim.js';
  const d = project({ topology: 'orchestrated', scopeNamed: file, scopeExtra: 'AC-1' });
  wr(d, file, `const t = ${'Date'}.now();\n`);   // the file's text, not a clock read of this test
  const r = A(d, ['build-record', 'LC', 'scan'], { role: 'reviewer' });
  assert.match(r.out, /^candidate: lib\/çizim\.js:1 clock_read Date\.now /m, r.text);
  assert.doesNotMatch(r.text, /NOT SCANNED/, r.text);
});

test('A475 fix round 1: a user command with a non-ASCII argument reaches the program as that text (argText in runUserCommand)', { skip: !POSIX ? 'the command is a POSIX shell line' : false }, () => {
  const r = runUserCommand(bytes("printf %s 'menü ş.txt'"), { stdio: ['ignore', 'pipe', 'ignore'] });
  assert.deepEqual(r.stdout, Buffer.from('menü ş.txt', 'utf8'), 'the bytes arrive once, not encoded twice');
});

test('A475 fix round 1: an NFD scope name through verify-scope and handoff IMPLEMENTED follows what git reports on this platform', () => {
  const d = run([NFD]);
  const w = wopen(d);
  accepted(ev(d, 'RED', NFD), 'RED');
  appendFileSync(path.join(d, NFD), 'fixed\n');
  accepted(ev(d, 'GREEN', NFD), 'GREEN');
  wclose(d, w);
  const st = spawnSync('git', ['-C', d, 'status', '--porcelain', '-z'], { encoding: 'latin1' }).stdout;
  const v = A(d, ['verify-scope', 'LC']);
  if (st.includes(bytes(NFD))) {
    accepted(v, 'git reports the NFD spelling the plan names: the scope check passes');
    wr(d, `${RUN}/reports/001-impl.md`, '# implementation\n\nthe change is in the scope file\n');
    accepted(AS(d, 'implementer', ['submit', 'LC', '--result', 'DONE', '--confidence', 'high', '--artifact', 'reports/001-impl.md']), 'implementer DONE');
    accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'handoff IMPLEMENTED');
  } else {
    // git reports another spelling (macOS: core.precomposeunicode gives NFC): the core does not normalize, so the NFD plan path is not the changed path (docs/limits.md A475.1)
    assert.ok(st.includes(bytes(NFC)), `premise: git reports the NFC spelling: ${JSON.stringify(st)}`);
    assert.notEqual(v.status, 0);
    assert.match(v.text, /unexpected or unmapped task-introduced paths/, v.text);
  }
});
