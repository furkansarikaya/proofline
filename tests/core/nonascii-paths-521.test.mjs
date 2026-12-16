// @ts-check
// A475 (issue 521): a path the core read from a plan, a record or git output is a byte string holding UTF-8 (A464); handing it to `fs` as it is encoded it twice, so an existing
// non-ASCII scope path "did not exist" at freeze, was `missing` in every scope snapshot, and `git status` refused any changed non-ASCII path. One rule now stands at the file system
// boundary (wirebytes.mjs `fsPath`/`fsAt`/`argText`); these tests drive the real control plane with Turkish file names, a name with spaces, and the NFC and NFD spellings of a name.
// The NFC and NFD spellings are distinct byte strings; a file system that folds them (APFS looks names up either way) is detected, and only what that platform can hold is asserted.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, commitAll, must, scaffold, tmp, wclose, wopen } from '../lib/harness.mjs';
import { argText, fsAt, fsPath, utf8Text } from '../../control-plane/agents/scripts/core/wirebytes.mjs';
import { needsCQuote } from '../../control-plane/agents/scripts/core/git.mjs';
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
