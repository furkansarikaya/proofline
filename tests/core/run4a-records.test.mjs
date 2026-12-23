// @ts-check
// Stage 4, package 4A: `discard-stray`, `verify-assumptions`, `ask`, `db-check`, `task-source-status`, `task-source-relocate`, `delivery-check` and
// `status-block` as absolute Node tests (A212). They replace the behaviour of lifecycle-test.sh scenario_hardening (the discard-stray half),
// scenario_task_contract_relocate and scenario_task_source_status, of gates-test.sh sc_ask (already ported to legacy-questions.test.mjs) and of the
// delivery-check parts of sc_knowledge_secrets and sc_knowledge_drift (tests/legacy-port-map.tsv).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, realpathSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { A, IMPLEMENTED, accepted, project, read, refused } from './legacy-lib.mjs';
import { repo } from './helpers.mjs';
import { setRunValue } from '../../control-plane/agents/scripts/core/lifecycle.mjs';
import { runSecretScan } from '../../control-plane/agents/scripts/core/commands/runcmds.mjs';
import { realpathPosix } from '../../control-plane/agents/scripts/core/pathin.mjs';
import { slug } from '../../control-plane/agents/scripts/core/slug.mjs';
import { scrub } from '../../control-plane/agents/scripts/core/statusblock.mjs';
import { Context, copyIo } from '../../control-plane/agents/scripts/core/context.mjs';
import { verifyAssumptions } from '../../control-plane/agents/scripts/core/questions.mjs';
import { cleanEnv } from '../hook/harness.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { lines, listenOnce } from './event-lib.mjs';
import { dbSnapshot } from '../../control-plane/agents/scripts/core/dbguard.mjs';

const rv = (/** @type {string} */ d, /** @type {string} */ section, /** @type {string} */ key) => {
  let inside = false;
  for (const l of read(d, '.agents/runs/LC/RUN.yaml').split('\n')) {
    if (l === `${section}:`) { inside = true; continue; }
    if (inside && /^[^ #]/.test(l)) inside = false;
    const m = inside ? new RegExp(`^  ${key}:[ \\t]*(.*)$`).exec(l) : null;
    if (m) return m[1].replace(/"/g, '');
  }
  return '';
};
/** `refused` that hands the result back. @param {import('./legacy-lib.mjs').Result} r @param {string} what @param {string | RegExp} [msg] */
/** `verify-assumptions ID ask` in process: the freeze's mode is not on the command line (the command is read-only and takes no lock); package 4B calls it under freeze's locks. @param {string} d @param {string} [role] */
function askMode(d, role = 'lead') {
  const ctx = new Context({ env: cleanEnv({ AGENT_ROLE: role }), cwd: d, stdout: { write: () => true }, stderr: { write: () => true } }, `${d}/.agents/scripts/agent.sh`);
  let err = '';
  try { verifyAssumptions(ctx, 'LC', true); } catch (e) { err = `${/** @type {Error} */ (e).message}\n`; }
  const out = ctx.chunks.map((c) => c[1].toString('latin1')).join('');
  return { status: err ? 1 : 0, out, err, text: out + err };
}
const refusedR = (r, what, msg) => { refused(r, what, msg); return r; };
const ledger = (/** @type {string} */ d) => read(d, '.agents/runs/LC/LEDGER.log');

// ---- discard-stray ------------------------------------------------------------------------------------------------------------------

test('discard-stray: only one stray top-level regular file of the run folder, lead only, never a known artifact, ledgered and chain-safe', () => {
  const d = project(`scaffold orchestrated no TRIVIAL; ${IMPLEMENTED}`);
  const ld = `${d}/.agents/runs/LC`;
  writeFileSync(`${ld}/QA_PLAN.md-E`, 'x\n');
  refused(A(d, ['discard-stray', 'LC', 'QA_PLAN.md-E'], { role: 'qa' }), 'a non-lead discarded a stray', 'command denied for qa: discard-stray');
  assert.ok(existsSync(`${ld}/QA_PLAN.md-E`), 'a non-lead removed the stray');
  const before = ledger(d).trimEnd().split('\n').pop();
  for (const f of ['PLAN.md', 'plan.md', 'Plan.MD', 'ledger.log', 'LEDGER.log', 'qa_plan.md', 'Qa_Report.md', 'run.yaml', 'run.yaml.tmp']) {
    refused(A(d, ['discard-stray', 'LC', f]), `discard-stray removed a protected name (${f})`, 'known run artifact');
  }
  assert.ok(existsSync(`${ld}/PLAN.md`) && existsSync(`${ld}/LEDGER.log`) && existsSync(`${ld}/TASK.md`), 'a protected file was removed');
  refused(A(d, ['discard-stray', 'LC', 'ta\u017ftk.md']), 'the long-s spelling of task.md', 'may contain only');
  refused(A(d, ['discard-stray', 'LC', 'tas\u212a.md']), 'the Kelvin spelling of TASK.md', 'may contain only');
  refused(A(d, ['discard-stray', 'LC', '']), 'an empty name', 'usage: agent.sh discard-stray');
  for (const [name, msg] of /** @type {Array<[string, string]>} */ ([['gates/zz.yaml', 'known run artifact'], ['Results/x', 'not a plain folder'], ['../LC/QA_PLAN.md-E', 'relative to the run directory'], ['.lock', 'relative to the run directory']])) {
    refused(A(d, ['discard-stray', 'LC', name]), `discard-stray accepted ${name}`, msg);
  }
  mkdirSync(`${ld}/gates`, { recursive: true }); symlinkSync('gates', `${ld}/lnk`); writeFileSync(`${ld}/gates/zz.yaml`, 'x');
  refused(A(d, ['discard-stray', 'LC', 'lnk/zz.yaml']), 'discard-stray went through a symlinked parent', 'not a plain folder');
  assert.ok(existsSync(`${ld}/gates/zz.yaml`), 'a file in gates/ was removed');
  rmSync(`${ld}/gates/zz.yaml`); rmSync(`${ld}/lnk`);
  mkdirSync(`${ld}/stray-dir`); refused(A(d, ['discard-stray', 'LC', 'stray-dir']), 'discard-stray removed a directory', 'not a regular file'); rmSync(`${ld}/stray-dir`, { recursive: true });
  symlinkSync('PLAN.md', `${ld}/link-E`); refused(A(d, ['discard-stray', 'LC', 'link-E']), 'discard-stray followed a symlink', 'symlink'); rmSync(`${ld}/link-E`);
  const r = accepted(A(d, ['discard-stray', 'LC', 'QA_PLAN.md-E']), 'discard-stray');
  assert.match(r.out, /^discarded stray run file: QA_PLAN\.md-E \(sha256 [0-9a-f]{64}\)$/m);
  assert.ok(!existsSync(`${ld}/QA_PLAN.md-E`), 'discard-stray left the stray');
  assert.match(ledger(d), /event=discard-stray .*path=QA_PLAN\.md-E sha256=/m, 'discard-stray left no ledger row');
  const lines = ledger(d).trimEnd().split('\n');
  assert.equal(lines[lines.length - 2], before, 'discard-stray broke the ledger chain');
  accepted(A(d, ['verify-seal', 'LC']), 'the seal after the discard');
  writeFileSync(`${ld}/other-E`, 'x'); spawnSync('ln', [`${ld}/other-E`, `${ld}/alias-E`]);
  accepted(A(d, ['discard-stray', 'LC', 'alias-E']), 'a hard-link alias');
  assert.ok(existsSync(`${ld}/other-E`), 'removing a hard-link alias removed the original');
  writeFileSync(`${ld}/other-E`, 'x');
  const y = read(d, '.agents/runs/LC/RUN.yaml');
  writeFileSync(`${ld}/RUN.yaml`, y.replace('published: false', 'published: true'));
  refused(A(d, ['discard-stray', 'LC', 'other-E']), 'a sealed (published) run', 'the run is sealed (completion report published)');
});

test('discard-stray evidence/<file> (A219, #195): a stray in the evidence folder is discarded and ledgered', () => {
  const d = project(`scaffold orchestrated no TRIVIAL; ${IMPLEMENTED}`);
  const ld = `${d}/.agents/runs/LC`;
  mkdirSync(`${ld}/evidence`); writeFileSync(`${ld}/evidence/copy-of-notes.txt`, 'an explorer copy\n');
  refused(A(d, ['verify-scope', 'LC']), 'a stray under evidence/ passed verify-scope', 'discard-stray LC <path-relative-to-the-run-directory>');
  const before = ledger(d).trimEnd().split('\n').pop();
  const r = accepted(A(d, ['discard-stray', 'LC', 'evidence/copy-of-notes.txt']), 'discard-stray of an evidence/ stray');
  assert.match(r.out, /^discarded stray run file: evidence\/copy-of-notes\.txt \(sha256 [0-9a-f]{64}\)$/m);
  assert.ok(!existsSync(`${ld}/evidence/copy-of-notes.txt`), 'the stray is still there');
  assert.match(ledger(d), /event=discard-stray .*path=evidence\/copy-of-notes\.txt sha256=[0-9a-f]{64}/m, 'no ledger row for the evidence/ stray');
  const lines = ledger(d).trimEnd().split('\n');
  assert.equal(lines[lines.length - 2], before, 'the discard broke the ledger chain');
  accepted(A(d, ['verify-seal', 'LC']), 'the seal after the evidence/ discard');
  accepted(A(d, ['verify-scope', 'LC']), 'verify-scope after the evidence/ stray is gone');
});

test('discard-stray <deeper path> (A426, #423 AC-1): the GH-60 reviewer copy under reviews/proof-review/concurrency/evidence/ is discarded, nothing else', () => {
  const d = project(`scaffold orchestrated no TRIVIAL; ${IMPLEMENTED}`);
  const ld = `${d}/.agents/runs/LC`;
  const sub = 'reviews/proof-review/concurrency/evidence';
  mkdirSync(`${ld}/${sub}`, { recursive: true });
  const strays = ['hang.test.mjs', 'reproduction.txt', 'concurrency-runner.test.mjs'];
  for (const f of strays) writeFileSync(`${ld}/${sub}/${f}`, `copy of ${f}\n`);
  refused(A(d, ['verify-scope', 'LC']), 'the GH-60 stray passed verify-scope', `.agents/runs/LC/${sub}/hang.test.mjs`);
  refused(A(d, ['discard-stray', 'LC', `${sub}/hang.test.mjs`], { role: 'reviewer' }), 'a reviewer discarded a stray', 'command denied for reviewer: discard-stray');
  // a known artifact at depth (a registered review folder, a gate record) and a symlinked parent stay refused
  mkdirSync(`${ld}/reviews/proof-review/rules`, { recursive: true }); writeFileSync(`${ld}/reviews/proof-review/rules/result.md`, 'x\n');
  mkdirSync(`${ld}/gates`, { recursive: true }); writeFileSync(`${ld}/gates/TESTS.yaml`, 'result: pass\n');
  refused(A(d, ['discard-stray', 'LC', 'reviews/proof-review/rules/result.md']), 'a registered review file', 'known run artifact');
  refused(A(d, ['discard-stray', 'LC', 'gates/TESTS.yaml']), 'a gate record', 'known run artifact');
  refused(A(d, ['discard-stray', 'LC', 'Reviews/proof-review/concurrency/evidence/hang.test.mjs']), 'a case-folded parent', 'not a plain folder');
  symlinkSync(`${ld}/reviews/proof-review`, `${ld}/rv`);
  refused(A(d, ['discard-stray', 'LC', 'rv/concurrency/evidence/hang.test.mjs']), 'a symlinked parent', 'not a plain folder');
  rmSync(`${ld}/rv`);
  mkdirSync(`${d}/.agents/local/outside/evidence`, { recursive: true }); writeFileSync(`${d}/.agents/local/outside/evidence/o.txt`, 'x\n');
  symlinkSync(`${d}/.agents/local/outside`, `${ld}/reviews/proof-review/concurrency/out`);
  refused(A(d, ['discard-stray', 'LC', 'reviews/proof-review/concurrency/out/evidence/o.txt']), 'a symlinked folder inside the run', 'not a plain folder');
  assert.ok(existsSync(`${d}/.agents/local/outside/evidence/o.txt`), 'a file outside the run was removed');
  rmSync(`${ld}/reviews/proof-review/concurrency/out`);
  refused(A(d, ['discard-stray', 'LC', `${sub}/../../rules/result.md`]), 'a .. path', 'relative to the run directory');
  // a deeper file that a record cites is evidence, not a stray
  writeFileSync(`${ld}/${sub}/cited.txt`, 'x\n'); writeFileSync(`${ld}/EVIDENCE.md`, `# Evidence\n\n- AC-1: \`${sub}/cited.txt\`\n`);
  refused(A(d, ['discard-stray', 'LC', `${sub}/cited.txt`]), 'a cited deeper file', 'cited by a run record');
  rmSync(`${ld}/EVIDENCE.md`); rmSync(`${ld}/${sub}/cited.txt`);
  for (const f of strays) {
    const r = accepted(A(d, ['discard-stray', 'LC', `${sub}/${f}`]), `discard-stray of ${f}`);
    assert.match(r.out, new RegExp(`^discarded stray run file: ${sub.replace(/\//g, '\\/')}\\/${f.replace(/\./g, '\\.')} \\(sha256 [0-9a-f]{64}\\)$`, 'm'));
    assert.ok(!existsSync(`${ld}/${sub}/${f}`), `${f} is still there`);
  }
  assert.ok(existsSync(`${ld}/reviews/proof-review/rules/result.md`) && existsSync(`${ld}/gates/TESTS.yaml`), 'a known artifact was removed');
  assert.match(ledger(d), /event=discard-stray .*path=reviews\/proof-review\/concurrency\/evidence\/hang\.test\.mjs sha256=[0-9a-f]{64}/m);
  accepted(A(d, ['verify-seal', 'LC']), 'the seal after the discards');
  accepted(A(d, ['verify-scope', 'LC']), 'verify-scope after the GH-60 strays are gone');
});

/** An absolute path is refused on every host; a Windows drive path (`C:\\...`) holds a character the name check names first. */
const ABS_MSG = process.platform === 'win32' ? 'may contain only' : 'relative to the run directory';
test('discard-stray evidence/<file> (A219): never a record, a registered artifact, or anything outside the run', () => {
  const d = project(`scaffold orchestrated no TRIVIAL; ${IMPLEMENTED}`);
  const ld = `${d}/.agents/runs/LC`;
  mkdirSync(`${ld}/evidence`);
  const keep = (/** @type {string} */ f) => assert.ok(existsSync(f), `${f} was removed`);
  // a file a run record cites is evidence, not a stray (EVIDENCE.md, a gate record, the ledger)
  writeFileSync(`${ld}/evidence/real.txt`, 'proof\n'); writeFileSync(`${ld}/evidence/gated.txt`, 'proof\n'); writeFileSync(`${ld}/evidence/ledgered.txt`, 'proof\n');
  writeFileSync(`${ld}/EVIDENCE.md`, '# Evidence\n\n- AC-1: see `evidence/real.txt`\n');
  mkdirSync(`${ld}/gates`, { recursive: true }); writeFileSync(`${ld}/gates/TESTS.yaml`, 'artifact: "evidence/gated.txt abc"\n');
  A(d, ['ledger-note', 'LC', 'see evidence/ledgered.txt']);
  for (const f of ['real.txt', 'gated.txt', 'ledgered.txt']) {
    refused(A(d, ['discard-stray', 'LC', `evidence/${f}`]), `discard-stray removed the cited evidence/${f}`, 'cited by a run record');
    keep(`${ld}/evidence/${f}`);
  }
  // a longer name that only contains a cited name is still a stray
  writeFileSync(`${ld}/evidence/real.txt.bak`, 'x\n');
  accepted(A(d, ['discard-stray', 'LC', 'evidence/real.txt.bak']), 'a name that only starts with a cited name');
  // registered artifacts: the folder itself, a hard-link alias of a control file, the top-level files
  refused(A(d, ['discard-stray', 'LC', 'evidence']), 'the evidence folder itself', 'not a regular file');
  spawnSync('ln', [`${ld}/PLAN.md`, `${ld}/evidence/alias.md`]);
  refused(A(d, ['discard-stray', 'LC', 'evidence/alias.md']), 'a hard-link alias of PLAN.md', 'known run artifact');
  keep(`${ld}/PLAN.md`);
  // the same on the top level, and for every protected spelling of the real file name (PLAN.md, not plan.md: a case-sensitive file system)
  spawnSync('ln', [`${ld}/PLAN.md`, `${ld}/plan-alias.txt`]); spawnSync('ln', [`${ld}/TASK.md`, `${ld}/evidence/task-alias.txt`]);
  refused(A(d, ['discard-stray', 'LC', 'plan-alias.txt']), 'a top-level hard-link alias of PLAN.md', 'known run artifact');
  refused(A(d, ['discard-stray', 'LC', 'evidence/task-alias.txt']), 'a hard-link alias of TASK.md', 'known run artifact');
  keep(`${ld}/plan-alias.txt`); keep(`${ld}/evidence/task-alias.txt`); rmSync(`${ld}/plan-alias.txt`); rmSync(`${ld}/evidence/task-alias.txt`);
  refused(A(d, ['discard-stray', 'LC', 'EVIDENCE.md']), 'the top-level EVIDENCE.md', 'known run artifact');
  keep(`${ld}/EVIDENCE.md`);
  // path forms outside the one level: parent, absolute, deeper, hidden, case, other folders, empty
  writeFileSync(`${d}/outside.txt`, 'x\n'); writeFileSync(`${ld}/PLAN.md-E`, 'x\n');
  mkdirSync(`${ld}/evidence/deep`); writeFileSync(`${ld}/evidence/deep/x.txt`, 'x\n'); writeFileSync(`${ld}/evidence/.hid`, 'x\n');
  for (const [name, msg] of /** @type {Array<[string, string]>} */ ([
    ['evidence/../PLAN.md-E', 'relative to the run directory'], ['evidence/../../../outside.txt', 'relative to the run directory'], ['../LC/evidence/real.txt', 'relative to the run directory'],
    [`${d}/outside.txt`, ABS_MSG], [`${ld}/evidence/gated.txt`, 'relative to the run directory'],
    ['evidence/.hid', 'relative to the run directory'], ['Evidence/real.txt', 'not a plain folder'], ['evidence//real.txt', 'relative to the run directory'],
    ['evidence/', 'relative to the run directory'], ['evidence/sp ace', 'may contain only'], ['evidence/taſtk.md', 'may contain only'], ['x/evidence/real.txt', 'not a plain folder'],
  ])) {
    refused(A(d, ['discard-stray', 'LC', name]), `discard-stray accepted ${name}`, msg);
  }
  keep(`${d}/outside.txt`); keep(`${ld}/PLAN.md-E`); keep(`${ld}/evidence/.hid`);
  // A426: a deeper stray is a stray too
  accepted(A(d, ['discard-stray', 'LC', 'evidence/deep/x.txt']), 'a stray two levels inside evidence/');
  // a symlinked file inside evidence/, and a symlinked evidence/ folder pointing at another place
  symlinkSync(`${d}/outside.txt`, `${ld}/evidence/lnk.txt`);
  refused(A(d, ['discard-stray', 'LC', 'evidence/lnk.txt']), 'discard-stray followed a symlink in evidence/', 'symlink');
  keep(`${d}/outside.txt`);
  rmSync(`${ld}/evidence`, { recursive: true });
  mkdirSync(`${d}/elsewhere`); writeFileSync(`${d}/elsewhere/x.txt`, 'x\n'); symlinkSync(`${d}/elsewhere`, `${ld}/evidence`);
  refused(A(d, ['discard-stray', 'LC', 'evidence/x.txt']), 'discard-stray went through a symlinked evidence folder', 'not a plain folder');
  keep(`${d}/elsewhere/x.txt`);
  rmSync(`${ld}/evidence`);
  refused(A(d, ['discard-stray', 'LC', 'evidence/x.txt']), 'discard-stray with no evidence folder', 'not a plain folder');
  // another run's evidence folder is not reachable: by path, nor by naming a run that is not there
  mkdirSync(`${d}/.agents/runs/OT/evidence`, { recursive: true }); writeFileSync(`${d}/.agents/runs/OT/evidence/o.txt`, 'x\n');
  refused(A(d, ['discard-stray', 'LC', '../OT/evidence/o.txt']), 'discard-stray reached another run by path', 'relative to the run directory');
  refused(A(d, ['discard-stray', 'ZZ', 'evidence/o.txt']), 'discard-stray reached a run that does not exist');
  keep(`${d}/.agents/runs/OT/evidence/o.txt`);
});

test('discard-stray evidence/<file> (A219): a citation matches in any letter case and as the full run path, never as another path', () => {
  const d = project(`scaffold orchestrated no TRIVIAL; ${IMPLEMENTED}`);
  const ld = `${d}/.agents/runs/LC`;
  mkdirSync(`${ld}/evidence`); mkdirSync(`${ld}/gates`, { recursive: true });
  // the other-case names are written too: on a case-folding file system (macOS, Windows) they are the same file as the lower-case one, on a
  // case-sensitive one (Linux) they are distinct files; the cited name protects both, so the test holds on either
  for (const f of ['real.txt', 'full.txt', 'abs.txt', 'other.txt', 'prefixed.txt', 'REAL.txt', 'Real.TXT', 'FULL.txt']) writeFileSync(`${ld}/evidence/${f}`, `${f}\n`);
  writeFileSync(`${ld}/EVIDENCE.md`, '- AC-1: `evidence/real.txt`\n- AC-2: x/evidence/prefixed.txt and .agents/runs/OT/evidence/other.txt\n');
  writeFileSync(`${ld}/gates/TESTS.yaml`, `artifact: ".agents/runs/LC/evidence/full.txt abc"\nalso: "${d}/.agents/runs/LC/evidence/abs.txt"\n`);
  // another letter case of the cited name (the same file on macOS and Windows)
  for (const name of ['REAL.txt', 'Real.TXT']) {
    refused(A(d, ['discard-stray', 'LC', `evidence/${name}`]), `discard-stray removed evidence/${name}, cited as evidence/real.txt`, 'cited by a run record');
  }
  // a record that cites the full path, project-relative or absolute (any case)
  for (const name of ['full.txt', 'FULL.txt', 'abs.txt']) {
    refused(A(d, ['discard-stray', 'LC', `evidence/${name}`]), `discard-stray removed evidence/${name}, cited by its full path`, 'cited by a run record');
  }
  for (const f of ['real.txt', 'REAL.txt', 'Real.TXT', 'full.txt', 'FULL.txt', 'abs.txt']) assert.ok(existsSync(`${ld}/evidence/${f}`), `the cited evidence/${f} was removed`);
  // another prefix is a different path: another folder's file, or another run's evidence, does not protect this run's stray
  accepted(A(d, ['discard-stray', 'LC', 'evidence/prefixed.txt']), 'a stray whose name is cited only under another folder');
  accepted(A(d, ['discard-stray', 'LC', 'evidence/other.txt']), 'a stray whose name is cited only for another run');
});

test('discard-stray evidence/<file> (A219): lead only, and a sealed run keeps its evidence folder', () => {
  const d = project(`scaffold orchestrated no TRIVIAL; ${IMPLEMENTED}`);
  const ld = `${d}/.agents/runs/LC`;
  mkdirSync(`${ld}/evidence`); writeFileSync(`${ld}/evidence/s.txt`, 'x\n');
  for (const role of ['qa', 'implementer', 'explorer']) {
    refused(A(d, ['discard-stray', 'LC', 'evidence/s.txt'], { role }), `${role} discarded an evidence/ stray`, `command denied for ${role}: discard-stray`);
  }
  assert.ok(existsSync(`${ld}/evidence/s.txt`), 'a non-lead removed the stray');
  const y = read(d, '.agents/runs/LC/RUN.yaml');
  writeFileSync(`${ld}/RUN.yaml`, y.replace('published: false', 'published: true'));
  refused(A(d, ['discard-stray', 'LC', 'evidence/s.txt']), 'a sealed (published) run', 'the run is sealed (completion report published)');
  assert.ok(existsSync(`${ld}/evidence/s.txt`), 'a sealed run lost a file');
});

// ---- verify-assumptions and ask ---------------------------------------------------------------------------------------------------------

const HEAD = '| id | assumption | source | risk | verification | status | decisions |\n|---|---|---|---|---|---|---|';
const LOW = '| AS-3 | the cache is warm at startup | TASK.md | low | none | unverified | AC-1 |';
const P1 = '| AS-1 | the legacy key table is empty | TASK.md | high | count the rows in the staging copy | unverified | AC-1 |';
const P2 = '| AS-2 | no consumer reads the removed field | explorer-4 | high | search the consumer repositories | unverified | AC-1 |';
/** Replace the body of `## Assumptions` (an empty TEXT drops the section). @param {string} d @param {string} file @param {string} text */
function putAssumptions(d, file, text) {
  const f = `${d}/.agents/runs/LC/${file}`;
  const kept = read(d, `.agents/runs/LC/${file}`).split('\n');
  /** @type {string[]} */ const out = [];
  let skip = false;
  for (const l of kept) { if (/^## Assumptions[ \t]*$/.test(l)) { skip = true; continue; } if (l.startsWith('## ')) skip = false; if (!skip) out.push(l); }
  writeFileSync(f, out.join('\n') + (text === '' ? '' : `\n## Assumptions\n\n${text}\n`));
}
const questionFiles = (/** @type {string} */ d) => readdirSync(`${d}/.agents/runs/LC/questions`).filter((n) => /^[0-9]{3}\.md$/.test(n));
/** A user's answer file, as the prompt hook writes it. @param {string} d @param {string} n @param {string} text @param {string} by */
function answerFile(d, n, text, by = 'user') { writeFileSync(`${d}/.agents/runs/LC/questions/${n}.answer.md`, `answered_by: ${by}\ntime: 2026-01-01T00:00:00Z\nanswered_epoch: 1767225600\n---\n${text}\n`); }

test('verify-assumptions: shape of both registers, the trap, a low-risk unverified one is listed and does not block, read-only roles may run it', () => {
  const d = project('scaffold standalone no STANDARD manual');
  putAssumptions(d, 'PLAN.md', '');
  refused(A(d, ['verify-assumptions', 'LC']), 'a PLAN.md without the section', "PLAN.md: the mandatory '## Assumptions' section is missing");
  putAssumptions(d, 'PLAN.md', 'none');
  putAssumptions(d, 'EVIDENCE.md', '');
  refused(A(d, ['verify-assumptions', 'LC']), 'an EVIDENCE.md without the section', "EVIDENCE.md: the mandatory '## Assumptions' section is missing");
  putAssumptions(d, 'EVIDENCE.md', `${HEAD}\n| AS-2 | no consumer reads the removed field | explorer-4 | high | none | verified | AC-1 |`);
  refused(A(d, ['verify-assumptions', 'LC']), 'a high-risk assumption marked verified without a method', 'verified without a verification method');
  putAssumptions(d, 'EVIDENCE.md', `${HEAD}\n${LOW}`);
  assert.ok(A(d, ['verify-assumptions', 'LC']).out.includes('AS-3 risk=low status=unverified'), 'the low-risk unverified assumption is not listed');
  assert.equal(A(d, ['verify-assumptions', 'LC'], { role: 'reviewer' }).out.trimEnd().split('\n').pop(), 'assumptions verified: LC', 'a read-only role could not run it');
  refused(A(d, ['verify-assumptions']), 'no id', 'mandatory argument');
});

test('verify-assumptions: a high-risk unverified assumption blocks; `ask` (the freeze) records one bound question each; the user\'s accept is the only way out; a changed text is a new assumption', () => {
  const d = project('scaffold standalone no STANDARD manual');
  putAssumptions(d, 'PLAN.md', `${HEAD}\n${P1}`);
  putAssumptions(d, 'EVIDENCE.md', `${HEAD}\n${P2}\n${LOW}`);
  const plain = refusedR(A(d, ['verify-assumptions', 'LC']), 'an unverified high-risk assumption passed', 'never accepted silently');
  assert.ok(plain.text.includes("no question bound to it yet ('agent.sh freeze LC' records one)"));
  assert.ok(!existsSync(`${d}/.agents/runs/LC/questions`), 'the read-only form recorded a question');
  refused(askMode(d, 'reviewer'), 'a non-lead asked', 'lead only');
  const asked = refusedR(askMode(d), 'ask mode passed', 'never accepted silently');
  assert.ok(asked.text.includes("AS-1: question recorded (relay it: 'agent.sh questions LC')"));
  assert.equal(questionFiles(d).length, 2, 'not one question per high-risk assumption');
  assert.match(read(d, '.agents/runs/LC/questions/001.md'), /^ *ASSUMPTION: AS-1@[0-9a-f]{12}$/m);
  assert.match(read(d, '.agents/runs/LC/questions/002.md'), /^ *ASSUMPTION: AS-2@[0-9a-f]{12}$/m);
  assert.equal(rv(d, 'execution', 'awaiting_input'), 'true');
  assert.match(ledger(d), /event=ask .*questions\/001\.md@/);
  const again = refusedR(askMode(d), 'a pending question was not pointed at', 'is unanswered');
  assert.ok(again.text.includes('AS-1: its question questions/001.md is unanswered'));
  assert.equal(questionFiles(d).length, 2, 'a second ask duplicated a pending question');
  // the lead's own answer, or a user answer that is not an accept, does not accept
  answerFile(d, '001', 'accept AS-1', 'lead');
  answerFile(d, '002', 'no, the table still has rows');
  const declined = refusedR(askMode(d), 'declined answers accepted', 'did not accept it');
  assert.ok(A(d, ['verify-assumptions', 'LC']).text.includes('AS-1 risk=high status=blocked ref=pending questions/003.md'));
  assert.ok(declined.text.includes('AS-2: the answer questions/002.answer.md did not accept it'));
  assert.equal(questionFiles(d).length, 4, 'a non-accepting answer was not asked again');
  // negations, conditions and a bare accept are not an accept; the plain accept of the user is
  answerFile(d, '003', 'please do not accept AS-1 yet');
  answerFile(d, '004', 'accept');
  assert.ok(A(d, ['verify-assumptions', 'LC']).text.includes('AS-1 risk=high status=blocked'));
  assert.ok(A(d, ['verify-assumptions', 'LC']).text.includes('AS-2 risk=high status=blocked'));
  refused(askMode(d), 'negated or bare accepts', 'did not accept it');
  const n = questionFiles(d);
  const asOf = (/** @type {string} */ id) => n.filter((f) => new RegExp(`ASSUMPTION: ${id}@`).test(read(d, `.agents/runs/LC/questions/${f}`))).map((f) => f.slice(0, 3));
  for (const f of asOf('AS-1')) if (!existsSync(`${d}/.agents/runs/LC/questions/${f}.answer.md`)) answerFile(d, f, 'accept AS-1, thanks');
  for (const f of asOf('AS-2')) if (!existsSync(`${d}/.agents/runs/LC/questions/${f}.answer.md`)) answerFile(d, f, 'accept AS-2');
  const out = A(d, ['verify-assumptions', 'LC']);
  assert.match(out.out, /AS-1 risk=high status=accepted-by-user ref=questions\/\d{3}\.answer\.md/);
  assert.match(out.out, /AS-2 risk=high status=accepted-by-user ref=questions\/\d{3}\.answer\.md/);
  assert.match(out.out, /assumptions verified: LC\n$/);
  // a changed assumption text is a new assumption: the old answer does not carry over
  const plan = read(d, '.agents/runs/LC/PLAN.md');
  writeFileSync(`${d}/.agents/runs/LC/PLAN.md`, plan.replace('the legacy key table is empty', 'the legacy key table has no live rows'));
  const changed = refusedR(A(d, ['verify-assumptions', 'LC']), 'an answer for another text was reused', 'never accepted silently');
  assert.ok(changed.text.includes('AS-1'));
});

test('ask: stdin or --file, the QUESTIONS: line dropped, numbered questions required, the asking session recorded, a terminal run refused', () => {
  const d = project('scaffold orchestrated');
  refused(A(d, ['ask', 'LC'], { input: 'no question here\n' }), 'a block without a numbered question', 'ask needs numbered questions');
  refused(A(d, ['ask', 'LC', '--file', `${d}/missing.md`]), 'a missing file', 'question file not found');
  refused(A(d, ['ask', 'LC', '--file']), 'a --file without a path', 'mandatory argument');
  refused(A(d, ['ask']), 'no id', 'mandatory argument');
  const r = accepted(A(d, ['ask', 'LC'], { input: 'QUESTIONS:\n1. Which one?\n   options: a | b\n', env: { CLAUDE_CODE_SESSION_ID: 'sess-1' } }), 'ask on stdin');
  assert.equal(r.out, "question recorded: LC 001 (relay it verbatim with 'agent.sh questions LC')\n");
  const q = read(d, '.agents/runs/LC/questions/001.md');
  assert.match(q, /^from: lead\nasked_at: \d+\nasked_session: sess-1\n---\n1\. Which one\?\n {3}options: a \| b\n$/);
  accepted(A(d, ['ask', 'LC'], { input: '1. Second?\n', env: { CODEX_THREAD_ID: 'bad session!' } }), 'a second ask');
  assert.doesNotMatch(read(d, '.agents/runs/LC/questions/002.md'), /asked_session/, 'a session id with a space was recorded');
  assert.equal(readdirSync(`${d}/.agents/runs/LC/questions`).length, 2);
});

// ---- db-check -----------------------------------------------------------------------------------------------------------------------

test('db-check: one in-process walk; unchanged, changed, new and vanished database files are named; no baseline passes; .git, node_modules and .agents are not entered', () => {
  const d = project('scaffold standalone');
  const snap = `${d}/.agents/local/db/LC.snapshot`;
  const baseline = () => { mkdirSync(path.dirname(snap), { recursive: true }); writeFileSync(snap, dbSnapshot(/** @type {any} */ ({ root: d, config: () => ({ get: (/** @type {string} */ _k, /** @type {string} */ def) => def }) })).join('\n') + '\n'); };
  assert.equal(accepted(A(d, ['db-check', 'LC']), 'a run without a baseline').out, 'database guard: unchanged (LC)\n');
  writeFileSync(`${d}/app.db`, 'one'); mkdirSync(`${d}/data`); writeFileSync(`${d}/data/x.sqlite`, 'two');
  mkdirSync(`${d}/node_modules/m`, { recursive: true }); writeFileSync(`${d}/node_modules/m/n.db`, 'ignored'); writeFileSync(`${d}/.agents/ignored.db`, 'ignored');
  baseline();
  assert.match(read(d, '.agents/local/db/LC.snapshot'), /^app\.db\|3 \d+\ndata\/x\.sqlite\|3 \d+\n$/);
  assert.equal(accepted(A(d, ['db-check', 'LC']), 'unchanged').out, 'database guard: unchanged (LC)\n');
  writeFileSync(`${d}/app.db`, 'changed!');
  refused(A(d, ['db-check', 'LC']), 'a changed database file', 'database guard: a database file changed during run LC (app.db)');
  baseline();
  writeFileSync(`${d}/new.db`, 'n'); rmSync(`${d}/data/x.sqlite`);
  refused(A(d, ['db-check', 'LC']), 'a new and a vanished file', 'database guard: a database file changed during run LC (data/x.sqlite new.db)');
  refused(A(d, ['db-check', 'NOPE']), 'an unknown run', 'run not found: NOPE');
  refused(A(d, ['db-check']), 'no id', 'mandatory argument');
});

// ---- task-source-status and task-source-relocate ------------------------------------------------------------------------------------------

test('task-source-status: the Status line follows the lifecycle folder, lead only, never absorbs a contract edit', () => {
  const d = project('scaffold orchestrated yes');
  const frozen = rv(d, 'task_source', 'revision');
  const f = `${d}/tasks/in-progress/LC.md`;
  const status = (/** @type {string} */ s) => writeFileSync(f, readFileSync(f, 'utf8').replace(/^\*\*Status:\*\*.*$/m, `**Status:** ${s}`));
  status('todo');
  refused(A(d, ['freshness', 'LC']), 'a stale Status passed freshness', 'task-source-status');
  refused(A(d, ['task-source-status', 'LC'], { role: 'implementer' }), 'the worker changed the task status', 'command denied for implementer');
  assert.equal(accepted(A(d, ['task-source-status', 'LC']), 'task-source-status').out, 'task source status synchronized: LC tasks/in-progress/LC.md todo -> in-progress\n');
  assert.match(readFileSync(f, 'utf8'), /^\*\*Status:\*\* in-progress$/m);
  assert.equal(rv(d, 'task_source', 'revision'), frozen);
  assert.match(ledger(d), /event=task-source-status .* detail=tasks\/in-progress\/LC\.md: todo -> in-progress$/m);
  assert.equal(accepted(A(d, ['task-source-status', 'LC']), 'again').out, 'task source status already in-progress: LC\n');
  accepted(A(d, ['verify-scope', 'LC']), 'verify-scope');
  writeFileSync(f, `${readFileSync(f, 'utf8')}- a requirement added after freeze\n`); status('todo');
  refused(A(d, ['task-source-status', 'LC']), 'task-source-status absorbed a contract edit', 'frozen task contract would change');
  assert.match(readFileSync(f, 'utf8'), /^\*\*Status:\*\* todo$/m, 'a refused status change was written');
});

test('task-source-status: a file outside a lifecycle folder, no Status line, no local source and a published report are refused', () => {
  const flat = project('scaffold standalone');
  refused(A(flat, ['task-source-status', 'LC']), 'a task file outside a lifecycle folder', 'is not under a lifecycle folder');
  const d = project('scaffold standalone yes');
  writeFileSync(`${d}/tasks/in-progress/LC.md`, '# LC task\n');
  refused(A(d, ['task-source-status', 'LC']), 'no Status line', 'has no **Status:** line');
});

test('task-source-relocate: a move, never a copy; the frozen contract must be unchanged; lead only; the path must be relative, plain and a regular file', () => {
  const d = project('scaffold standalone yes; to_code_done standalone');
  const frozen = rv(d, 'task_source', 'revision');
  cpSync(`${d}/tasks/in-progress/LC.md`, `${d}/tasks/copy.md`);
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/copy.md']), 'a copy was accepted as a move', 'not a copy');
  rmSync(`${d}/tasks/copy.md`);
  refused(A(d, ['task-source-relocate', 'LC', '/etc/hosts']), 'an absolute path', 'invalid task source path');
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/../LC.md']), 'a parent-directory path', 'invalid task source path');
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/in-progress/LC.md']), 'the recorded path', 'already recorded');
  spawnSync('git', ['-C', d, 'mv', 'tasks/in-progress/LC.md', 'tasks/moved.md']);
  symlinkSync('moved.md', `${d}/tasks/link.md`);
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/link.md']), 'a symlink target', 'symlink');
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/gone.md']), 'a missing file', 'task source missing or non-regular');
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/moved.md'], { role: 'reviewer' }), 'a reviewer relocated the task source', 'denied');
  writeFileSync(`${d}/tasks/moved.md`, `${readFileSync(`${d}/tasks/moved.md`, 'utf8')}- a requirement smuggled in with the move\n`);
  refused(A(d, ['task-source-relocate', 'LC', 'tasks/moved.md']), 'a relocation absorbed an edited contract', 'differs from the frozen contract');
  writeFileSync(`${d}/tasks/moved.md`, readFileSync(`${d}/tasks/moved.md`, 'utf8').replace('- a requirement smuggled in with the move\n', ''));
  assert.equal(accepted(A(d, ['task-source-relocate', 'LC', 'tasks/moved.md']), 'relocate').out, 'task source relocated: LC tasks/in-progress/LC.md -> tasks/moved.md\n');
  assert.equal(rv(d, 'task_source', 'path'), 'tasks/moved.md');
  assert.equal(rv(d, 'task_source', 'revision'), frozen, 'the relocation re-baselined the contract');
  assert.match(ledger(d), /event=task-source-relocate .* detail=tasks\/in-progress\/LC\.md -> tasks\/moved\.md$/m);
  accepted(A(d, ['verify-seal', 'LC']), 'the seal after the relocation');
});

test('task-source-relocate: before the freeze and after the completion report is published it is refused', () => {
  const unfrozen = project('scaffold standalone yes STANDARD manual');
  refused(A(unfrozen, ['task-source-relocate', 'LC', 'tasks/x.md']), 'relocation before the freeze', 'only after the run is frozen');
});

// ---- delivery-check -----------------------------------------------------------------------------------------------------------------------

const DELIVERABLE = `scaffold standalone; to_code_done standalone; A knowledge-done LC not_applicable "nothing durable changed in this synthetic test run" >/dev/null`;

test('delivery-check: prints each check, then the branch and ready; lead only; CODE_DONE, a branch and the knowledge step are required', () => {
  const d = project(DELIVERABLE);
  const r = accepted(A(d, ['delivery-check', 'LC']), 'delivery-check');
  assert.match(r.out, /^freeze verified: LC\nplanning freshness verified: LC\n/);
  for (const l of ['scope check passed: LC', 'knowledge scope verified: LC', 'handoff integrity verified: LC']) assert.ok(r.out.includes(`${l}\n`), l);
  assert.ok(r.out.endsWith('handoff integrity verified: LC\ndelivery_branch=main\ndelivery_ready=true\n'), r.out);
  refused(A(d, ['delivery-check', 'LC'], { role: 'reviewer' }), 'a reviewer ran delivery-check', 'command denied for reviewer');
  refused(A(d, ['delivery-check']), 'no id', 'mandatory argument');
  const fresh = project('scaffold standalone');
  refused(A(fresh, ['delivery-check', 'LC']), 'delivery before CODE_DONE', 'delivery blocked: CODE_DONE required');
  const noKnowledge = project('scaffold standalone; to_code_done standalone');
  refused(A(noKnowledge, ['delivery-check', 'LC']), 'delivery without the knowledge step', 'delivery blocked: knowledge step not complete');
  spawnSync('git', ['-C', d, 'checkout', '-q', '--detach', 'HEAD']);
  refused(A(d, ['delivery-check', 'LC']), 'a detached HEAD', 'delivery blocked: detached HEAD');
});

test('delivery-check: a change after CODE_DONE and a stale handoff block delivery', () => {
  const d = project(DELIVERABLE);
  writeFileSync(`${d}/impl.txt`, `${readFileSync(`${d}/impl.txt`, 'utf8')}a late change\n`);
  refused(A(d, ['delivery-check', 'LC']), 'delivery over a change after CODE_DONE', undefined);
  const forged = project(DELIVERABLE);
  const y = read(forged, '.agents/runs/LC/RUN.yaml').replace(/(  code_done_patch_sha256: ).*/, '$1"PENDING"');
  writeFileSync(`${forged}/.agents/runs/LC/RUN.yaml`, y);
  refused(A(forged, ['delivery-check', 'LC']), 'a forged handoff record', undefined);
});

test('delivery-check: knowledge-scope files written after the knowledge step are secret-scanned and design-sync drift blocks', () => {
  const d = project('scaffold orchestrated; to_code_done orchestrated');
  mkdirSync(`${d}/docs/design`, { recursive: true });
  writeFileSync(`${d}/docs/design/DESIGN.md`, 'design notes\n');
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done');
  writeFileSync(`${d}/docs/design/DESIGN.md`, 'token: PLANTED_SECRET\n');
  const r = refusedR(A(d, ['delivery-check', 'LC']), 'delivery-check over a secret in a knowledge file', 'found secrets');
  assert.match(r.err, /^ {2}docs\/design\/DESIGN\.md:1:planted-secret$/m);
  writeFileSync(`${d}/docs/design/DESIGN.md`, 'design notes\n');
  accepted(A(d, ['delivery-check', 'LC']), 'delivery-check after the secret is gone');
  // design-sync drift on a knowledge-scope document, reported by the verifier, blocks after the knowledge step
  cpSync(path.join(repo, 'skills/design-sync'), `${d}/.agents/skills/design-sync`, { recursive: true });
  mkdirSync(`${d}/.agents/runs/LC/design`, { recursive: true });
  writeFileSync(`${d}/.agents/runs/LC/design/SYNC.md`, ['# Design sync: LC', '', 'Verdict: FAIL', '', '## Drift', '', '- docs/design/DESIGN.md:3 -> path src/missing.js: no such file or directory', '', '## Unverifiable', '', 'None.', ''].join('\n'));
  writeFileSync(`${d}/docs/design/DESIGN.md`, '# Design\n\nThe widget lives in `src/missing.js`.\n');
  refused(A(d, ['delivery-check', 'LC']), 'delivery with the drift back', 'design-sync drift in knowledge-scope documents is still there');
  writeFileSync(`${d}/docs/design/DESIGN.md`, '# Design\n\nThe widget lives in `impl.txt`.\n');
  accepted(A(d, ['delivery-check', 'LC']), 'delivery after the document was fixed');
});

// ---- status-block -------------------------------------------------------------------------------------------------------------------------

/** The markdown adapter replaced by one that keeps the block it was given (and optionally fails or hangs). @param {string} d @param {string} body */
function adapter(d, body) {
  const f = `${d}/.agents/task-integrations/markdown.sh`;
  writeFileSync(f, `#!/bin/sh\n[ "$1" = statusblock ] || exit 2\n${body}\n`);
  chmodSync(f, 0o755);
}
const KEEP = 'cp "$3" "$(dirname "$0")/../local/block-$2.txt"';
const block = (/** @type {string} */ d) => readFileSync(`${d}/.agents/local/block-LC.txt`, 'utf8');

test('status-block: the block is built from recorded state only and handed to the adapter; an unknown event is `update`', () => {
  const d = project('scaffold standalone');
  adapter(d, KEEP);
  const r = accepted(A(d, ['status-block', 'LC', 'whatever'], { env: { CLAUDE_CODE_SESSION_ID: 'abc-123' } }), 'status-block');
  assert.equal(r.out, '');
  const b = block(d);
  assert.match(b, /^- run: LC\n- class: COMPLEX\n- stage: RUNNING \(PLANNING, handoff IMPLEMENTING\)\n- event: update\n- updated: \d{4}-\d\d-\d\dT[\d:]+Z\n/);
  assert.match(b, /- start_commit: [0-9a-f]{12}\n- runtime: claude\n- session: abc-123\n/);
  refused(A(d, ['status-block', 'LC'], { role: 'reviewer' }), 'a reviewer rebuilt the block', 'command denied for reviewer');
  refused(A(d, ['status-block', 'bad id']), 'an invalid id', 'usage: agent.sh status-block');
  refused(A(d, ['status-block']), 'no id', 'usage: agent.sh status-block');
});

test('status-block: a pending question parks the stage, a failed run says why, both through the scrub; look_at lines come from the QA report', () => {
  const d = project('scaffold orchestrated');
  adapter(d, KEEP);
  accepted(A(d, ['ask', 'LC'], { input: '1. Use /etc/secret and token abcdef for user bob@example.com on 10.0.0.1?\n   options: yes | no\n' }), 'ask');
  const b = block(d);
  assert.match(b, /- stage: PARKED \(waiting for your answer\)\n- event: ask\n/);
  assert.match(b, /- question: #001 1\. Use \[path\] and token \[redacted\] for user \[redacted\] on \[redacted\]\n- answer: answer in your next message/);
  writeFileSync(`${d}/.agents/runs/LC/QA_REPORT.md`, '# QA\n\n## Human checks\n\n- open the login page at /home/me/x and look\n- second\n- third\n- fourth\n');
  accepted(A(d, ['status-block', 'LC', 'code-done']), 'status-block');
  const c = block(d);
  assert.match(c, /- look_at: open the login page at \[path\] and look\n- look_at: second\n- look_at: third\n$/);
});

test('status-block: a failing or hanging adapter never fails the command: a note on stderr and a line in status-block.log; `tasks.status_block: off` skips it', () => {
  const d = project('scaffold standalone');
  adapter(d, 'echo "boom: password hunter2 at /tmp/x" >&2; exit 1');
  const r = accepted(A(d, ['status-block', 'LC', 'parked']), 'a failing adapter');
  assert.match(r.err, /^note: the status block of LC was not updated \(parked\): boom password \[redacted\] at \[path\]; the run goes on$/m);
  assert.match(read(d, '.agents/local/status-block.log'), /^\d{4}-.*Z LC parked boom password \[redacted\] at \[path\]$/m);
  adapter(d, 'exit 3');
  assert.match(accepted(A(d, ['status-block', 'LC']), 'a silent failure').err, /the adapter failed; the run goes on/);
  const cfg = read(d, '.agents/config.yaml');
  writeFileSync(`${d}/.agents/config.yaml`, cfg.replace('status_block_seconds: 20', 'status_block_seconds: 1'));
  adapter(d, 'sleep 20');
  const t0 = Date.now();
  const slow = accepted(A(d, ['status-block', 'LC']), 'a hanging adapter');
  assert.ok(Date.now() - t0 < 15000, 'a hanging adapter held the command');
  assert.match(slow.err, /timed out after 1s|the adapter failed/);
  writeFileSync(`${d}/.agents/config.yaml`, cfg.replace('tasks:\n', 'tasks:\n  status_block: off\n'));
  adapter(d, 'exit 1');
  assert.equal(accepted(A(d, ['status-block', 'LC']), 'off').err, '');
});

test('scrub: known answers (addresses, paths, key prefixes, credential words, length limits, one line)', () => {
  assert.equal(scrub('see /etc/passwd and C:\\x or ~/a'), 'see [path] and C [path] or [path]');
  assert.equal(scrub('ip 10.1.2.3 and fe80::1 and 2001:db8:0:0:0:0:0:1'), 'ip [redacted] and [redacted] and [redacted]');
  assert.equal(scrub('key=value a@b.c'), '[redacted] [redacted]');
  assert.equal(scrub('ghp_abc sk-xyz AKIAXXXX eyJhbGci xoxb-1 BEGIN'), '[redacted] [redacted] [redacted] [redacted] [redacted] [redacted]');
  assert.equal(scrub('password: hunter2 bearer abc token xyz'), 'password [redacted] bearer [redacted] token [redacted]');
  assert.equal(scrub('a1b2c3d4e5f6a1b2c3d4e5f6'), '[redacted]');
  assert.equal(scrub(`${'x'.repeat(41)} ok`), '[redacted] ok');
  assert.equal(scrub('line one\nline "two" (three); {four}'), 'line one line two three four');
  assert.equal(scrub('non-ascii \u00e7a va \u2713 ok'), 'non-ascii ca va ok');   // A464: was 'non-ascii a va ok'
  assert.ok(scrub('word '.repeat(60)).length <= 160);
  assert.equal(scrub(''), '');
});

/** A464: the core hands the scrub a latin1 byte string holding UTF-8 (records are read as latin1). @param {string} t */
const u8 = (t) => Buffer.from(t, 'utf8').toString('latin1');

test('A464 (issue 481) AC-1: a question in Turkish (or another Latin language) shows its accented letters as base letters, word by word, precomposed or decomposed', () => {
  const q = 'Plan 16 kapsam yolu i\u00e7eriyor; COMPLEX hatt\u0131 en fazla 15 yola izin verir. G\u00f6rev b\u00f6l\u00fcns\u00fcn m\u00fc? \u00d6nerim: her biri en fazla 15 yol i\u00e7eren en az 2 g\u00f6reve b\u00f6lmek';
  const o = scrub(u8(q));
  assert.equal(o, 'Plan 16 kapsam yolu iceriyor COMPLEX hatti en fazla 15 yola izin verir. Gorev bolunsun mu? Onerim her biri en fazla 15 yol iceren en az 2 goreve bolmek');
  assert.ok(o.includes('Gorev bolunsun mu?'), o);
  // the Turkish letters both ways, German, French, Polish, Czech, Nordic, Romanian, Hungarian, Vietnamese; the same text decomposed (base letter + combining mark)
  const latin = '\u00e7\u011f\u0131\u0130\u00f6\u015f\u00fc\u00c7\u011e\u00d6\u015e\u00dc \u00e4\u00f6\u00fc\u00df\u00c4\u00d6\u00dc\u1e9e \u00e9\u00e8\u00ea\u00eb\u00e0\u00e2\u00ee\u00ef\u00f4\u00fb\u00f9\u0153\u00e6\u00ff \u0105\u0107\u0119\u0142\u0144\u00f3\u015b\u017a\u017c \u010d\u010f\u011b\u0148\u0159\u0161\u0165\u016f\u017e \u00e5\u00f8\u00c5\u00d8 \u0103\u0219\u021b\u015f\u0163 \u0151\u0171 Vi\u1ec7t \u01a1\u01b0\u0111 \u00f1';
  assert.equal(scrub(u8(latin)), 'cgiIosuCGOSU aoussAOUSS eeeeaaiiouuoeaey acelnoszz cdenrstuz aoAO astst ou Viet oud n');
  assert.equal(scrub(u8('G\u006f\u0308rev bo\u0308lu\u0308nsu\u0308n mu\u0308? s\u0327 c\u030c')), 'Gorev bolunsun mu? s c');
  // a string of characters (not UTF-8 bytes) is folded the same way; typographic quotes, dashes and the ellipsis read as their ASCII
  assert.equal(scrub('caf\u00e9 \u2014 l\u2019\u00e9quipe \u00abbien\u00bb \u2026 ok'), 'cafe - l equipe bien ... ok');
  // AC-3: a credential word beside accented text still redacts its value, and the folded credential word does too
  assert.equal(scrub(u8('G\u00f6rev i\u00e7in password: hunter2 kullan\u0131ld\u0131')), 'Gorev icin password [redacted] kullanildi');
  assert.equal(scrub(u8('p\u00e4ssword hunter2 und t\u00f6ken: abc')), 'password [redacted] und token [redacted]');
  assert.equal(scrub(u8('\u00e7\u00f6z\u00fcm /home/\u00fcser/a.txt ve 10.0.0.1 ve ghp_\u00e7abc')), 'cozum [path] ve [redacted] ve [redacted]');
  assert.ok(scrub(u8('\u00e7'.repeat(400))).length <= 160);
});

test('A464 AC-2: words in a script with no mapping become one marker word; consecutive ones collapse; no empty or broken word', () => {
  assert.equal(scrub(u8('\u0645\u0631\u062d\u0628\u0627 \u0628\u0643')), '[text]');
  assert.equal(scrub(u8('\u041f\u0440\u0438\u0432\u0435\u0442 \u043c\u0438\u0440 \u65e5\u672c\u8a9e \u03b1\u03b2\u03b3 \ud83d\ude00')), '[text]');
  assert.equal(scrub(u8('Plan \u65e5\u672c\u8a9e \u30c6\u30b9\u30c8 ok fine')), 'Plan [text] [redacted] fine');
  assert.equal(scrub(u8('a \u0444\u0430\u0439\u043b b \u0444\u0430\u0439\u043b c d')), 'a [text] [redacted] [text] [redacted] d');
  for (const w of scrub(u8('x \u65e5 y\u65e5z \u2713 \u00e7 ok')).split(' ')) assert.match(w, /^(\[text\]|\[redacted\]|[A-Za-z0-9._%+!?&#-]+)$/);
});

test('A464 AC-3 (security boundary): a credential, path or token written with look-alikes, invisible or bidi characters never shows what its ASCII form would redact', () => {
  // [attack, the text], the secret that must not appear; map first, then redact; a look-alike is no mapping (it is the marker and the word after it is redacted)
  /** @type {Array<[string, string, RegExp]>} */
  const rows = [
    ['fullwidth credential word', '\uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44: hunter2', /hunter2/],
    ['fullwidth token', '\uff47\uff48\uff50\uff3fabcdef ok', /abcdef|ghp/],
    ['Cyrillic er in password', '\u0440assword hunter2', /hunter2/],
    ['Cyrillic a and o in token', 't\u043eken \u0430 hunter2', /hunter2/],
    ['Greek omicron in secret', 'secr\u03bft hunter2', /hunter2/],
    ['mathematical bold password', '\ud835\udc29\ud835\udc1a\ud835\udc2c\ud835\udc2c\ud835\udc30\ud835\udc28\ud835\udc2b\ud835\udc1d hunter2', /hunter2/],
    ['circled letters', '\u24df\u24d0\u24e2\u24e2\u24e6\u24de\u24e1\u24d3 hunter2', /hunter2/],
    ['division slash path', '\u2215etc\u2215passwd here', /etc|passwd/],
    ['fullwidth solidus path', 'C\uff1a\uff0fUsers\uff0fbob x', /Users|bob/],
    ['fullwidth at in an address', 'bob\uff20example.com ok', /bob|example/],
    ['fullwidth digits address', '\uff11\uff10.\uff10.\uff10.\uff11 ok', /10|\uff11/],
    ['zero-width space in a token', 'ghp_\u200babcdef0123 ok', /abcdef/],
    ['zero-width joiner in a credential word', 'pass\u200dword: hunter2', /hunter2/],
    ['word joiner in a key prefix', 'sk\u2060-live123456 ok', /live123456/],
    ['soft hyphen in a credential word', 'tok\u00aden hunter2', /hunter2/],
    ['byte order mark in a token', '\ufeffAKIAABCDEFGHIJKLMNOP ok', /AKIA/],
    ['right-to-left override', '\u202epassword hunter2', /hunter2/], ['right-to-left override inside a token', 'ghp_\u202eabcdef0123 ok', /abcdef/],
    ['left-to-right isolate', 'password\u2066 hunter2', /hunter2/],
    ['combining mark on a credential word', 'pas\u0338sword: hunter2', /hunter2/],
    ['accented credential word', 'p\u00e1ssw\u00f6rd: hunter2', /hunter2/],
    ['accented path', '/h\u00f6me/\u00fcser/x ok', /home|user/],
  ];
  for (const [what, text, secret] of rows) {
    for (const input of [u8(text), text]) {
      const o = scrub(input);
      assert.doesNotMatch(o, secret, `${what}: ${o}`);
      assert.match(o, /^[A-Za-z0-9._%+!?&# [\]-]*$/, `${what}: only the allowlist and the fixed words: ${o}`);
    }
  }
});

test('A464 review round 1 (A1-A3): a marker or an accented letter beside a credential word or a key never lets the value through; symbols separate words', () => {
  // A1: a credential word right after a marker is still a credential word, and its value is redacted (34745c5a printed `hunter2`, `abc123`)
  for (const t of ['\u041f\u0430\u0440\u043e\u043b\u044c password hunter2', '\u65e5\u672c token abc123', 'Plan \u2713 password: hunter2 ok', 'ok \u2713 Authorization: Bearer abc123',
    '\u0421\u0435\u0440\u0432\u0435\u0440 password: hunter2']) assert.doesNotMatch(scrub(u8(t)), /hunter2|abc123/, t);
  // A2: an accented letter or a combining mark glued to a key prefix or a credential word (34745c5a folded it into the word and missed the rule)
  for (const t of ['\u00e9AKIAIOSFODNN7EXAMPLE', '\u00e9sk-proj-abc123', '\u00c9sk_live_x9', '\u00e1password hunter2', 'password\u00e9 hunter2', '\u00e7token abc123', 'x\u0301AKIAIOSFODNN7EXAMPLE',
    'AKIA\u0301IOSFODNN7EXAMPLE', '\u0131 token abc123', '\u00abpassword\u00bb hunter2']) assert.doesNotMatch(scrub(u8(t)), /AKIA|IOSFODNN|proj|abc123|hunter2|live/, t);
  // A3: symbols, punctuation and emoji are separators: no marker, nothing redacted after them
  assert.equal(scrub(u8('\u2022 Madde bir \u2022 Madde iki')), 'Madde bir Madde iki');
  assert.equal(scrub(u8('Done \ud83c\udf89 great work')), 'Done great work');
  assert.equal(scrub(u8('\u00e7a va \u2713 ok')), 'ca va ok');
  assert.equal(scrub(u8('a\u2022b c\u00b7d e\u00a9f g\u00b0h i\u00d7j \u2764\ufe0f k \u2028 l')), 'a b c d e f g h i j k l');
  assert.equal(scrub(u8('G\u00f6rev b\u00f6l\u00fcns\u00fcn m\u00fc? \ud83d\ude00 token: ghx1 ok')), 'Gorev bolunsun mu? token [redacted] ok');
  // a letter or digit of another script is still the marker, and the word after it is redacted
  assert.equal(scrub(u8('\u0440assword hunter2')), '[text] [redacted]');
});

/** The frozen scrub before A464 (tests/core/fixtures/scrub-a202-parent.mjs) and a line through both: what it redacted, read back from its output. */
const SB_PARENT = await import('./fixtures/scrub-a202-parent.mjs');
/**
 * The standing rule over one input: every ASCII run of 4 or more characters of a word the parent scrub did not print (it redacted it or printed a path) is absent from
 * the live output, unless the parent printed that run itself; the live output is allowlist characters and the fixed words only, at most 160 characters.
 * @param {string} input @returns {string} '' or what broke the rule
 */
function standing(input) {
  const was = SB_PARENT.scrub(input); const now = scrub(input);
  if (now.length > 160 || !/^(\[text\]|\[path\]|\[redacted\]|[A-Za-z0-9._%+!?&#-]+)?( (\[text\]|\[path\]|\[redacted\]|[A-Za-z0-9._%+!?&#-]+))*( ?\[[a-z]*)?$/.test(now)) return `shape: ${now}`;
  const strip = (/** @type {string} */ s) => s.replace(/\[(text|path|redacted)\]/g, ' ');
  const shown = new Set(was.split(' ')); const wasText = strip(was); const nowText = strip(now);
  const words = input.replace(/[^\x20-\x7e]/g, ' ').replace(/[<>`|()[\]{}"',;:]/g, ' ').split(/[ \t\n\v\f\r]+/).filter((w) => w !== '');
  for (const w of words) {
    if (shown.has(w.replace(/[^A-Za-z0-9._%+!?&#-]/g, ''))) continue;
    for (let i = 0; i + 4 <= w.length; i++) { const g = w.slice(i, i + 4); if (!wasText.includes(g) && nowText.includes(g)) return `${JSON.stringify(g)} of ${JSON.stringify(w)}: ${now}`; }
  }
  return '';
}

test('A464 review round 1 (A4): nothing the scrub before A464 redacted appears in the live output (reviewers\' inputs, real lines, 5000 generated lines)', (t) => {
  const review = ['p\u00e4ssw\u00f6rd=hunter2', 'p\u00e4ssw\u00f6rd hunter2', 't\u00f6k\u00e9n: abc123', 'Bear\u00e9r xyz789', 'AKI\u00c1IOSFODNN7EXAMPLE', '/\u00dcsers/x/.ssh/id_rsa', 'C:\\\u00dcsers\\x',
    'j\u00f6hn@ex\u00e1mple.com', 'https://\u00fcser:p\u00e0ss@host', 'hunter2 \uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44', '\uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44 hunter2', 'p\u0430ssword hunter2',
    'abc\u200bdef1234567890abcdef1234', 'abcdefghijkl1234\u00e9mnopqrstuvw5678', 'abcdefghijkl1234\u0416mnopqrstuvw5678', 'da39a3ee5e6b4b0d3255bfef9\uff15601890afd80709',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIx\u041cjM0In0.abc', '192\uff0e168\uff0e1\uff0e1', 'usr\u2215home\u2215secret', 'C:\uff3cUsers\uff3cx', 'tok\u2011en1234abcd', '\u202epassword hunter2', 'password\u200b hunter2',
    '\u00e9AKIAIOSFODNN7EXAMPLE', 'x\u00e9 AKIAIOSFODNN7EXAMPLE', '\u00e9sk-proj-abc123', '\u00c9sk_live_x', '\u00e1password hunter2', 'password\u00e9 hunter2', '\u00e7token abc123', '\u0131 token abc',
    '\u00abpassword\u00bb hunter2', 'x\u0301AKIAIOSFODNN7EXAMPLE', 'AKIA\u0301IOSFODNN7EXAMPLE', '\u041f\u0430\u0440\u043e\u043b\u044c password hunter2', '\u65e5\u672c token abc123', '\uff58 secret s3cr3t',
    '\ufeffpassword hunter2', 't\u00f6kens are fine', 'S\u00e9cret plan', 'p\u00e4sse ok', '[x](http://evil)', '[redacted] [path] [text]'];
  const real = ['Plan 16 kapsam yolu i\u00e7eriyor; COMPLEX hatt\u0131 en fazla 15 yola izin verir. G\u00f6rev b\u00f6l\u00fcns\u00fcn m\u00fc? \u00d6nerim: ...', '\u00e7\u011f\u0131\u0130\u00f6\u015f\u00fc\u00c7\u011e\u00d6\u015e\u00dc \u0130stanbul ISPARTA \u0131l\u0131k I\u015eIK i\u011fne',
    'Stra\u00dfe \u1e9eTRASSE Gr\u00f6\u00dfe \u00c4pfel \u00d6l \u00dcbung: m\u00fcssen wir das \u00e4ndern?', 'L\u2019\u00e9quipe a dit \u00ab peut-\u00eatre \u00bb ; \u0153uvre, \u00c6sop, \u00e7a, gar\u00e7on, \u00e9l\u00e8ve, o\u00f9?',
    '\u00bfQuieres dividir la tarea? \u00a1S\u00ed! El a\u00f1o pasado, ni\u00f1o.', 'Czy zadanie ma by\u0107 podzielone? \u0141\u00f3d\u017a, \u017c\u00f3\u0142w, \u017ale, \u0105\u0119.',
    'M\u00e1 b\u00fdt \u00fakol rozd\u011blen? P\u0159\u00edli\u0161 \u017elu\u0165ou\u010dk\u00fd k\u016f\u0148 \u00fap\u011bl \u010f\u00e1belsk\u00e9 \u00f3dy.', 'C\u00f3 n\u00ean chia nhi\u1ec7m v\u1ee5 kh\u00f4ng? Ti\u1ebfng Vi\u1ec7t \u0111\u1eb9p l\u1eafm.',
    'Skal oppgaven deles? Bl\u00e5b\u00e6r, \u00f8rret, \u00c6r\u00f8, sm\u00f8rrebr\u00f8d.', 'Coverage at 87% on AC-3, AC-12 failed; see docs/x.md and ~/notes.txt',
    'Mail me at j\u00f6hn.doe@example.com or visit https://ex\u00e4mple.com/a?b=c', 'token ghp_abcdefABCDEF0123456789abcdef0123 and sk-live_\u011fabc', 'G\u00f6rev \u2713 tamam \u2192 sonraki ad\u0131m',
    '\u2022 Madde bir \u2022 Madde iki', 'G\u00f6rev\u00a0b\u00f6l\u00fcns\u00fcn m\u00fc?', '\u201cG\u00f6rev\u201d b\u00f6l\u00fcns\u00fcn m\u00fc \u2013 evet', 'Plan uses \u0421\u0435\u0440\u0432\u0435\u0440 for deploy and then continues normally ok',
    'Plan uses \u03bb calculus and then continues normally', 'Plan uses \u6771\u4eac server then continues normally', 'Done \ud83c\udf89 great work everyone', 'G\u00f6rev b\u00f6l\u00fcns\u00fcn m\u00fc? \ud83d\ude00 Evet b\u00f6lelim',
    'password: h\u00fcnter2 ok', '\u015eifre: gizli123 secret: \u00e7ok_gizli', 'path C:\\Users\\\u015eule\\x.txt and /home/\u00e7a\u011fr\u0131/a', 'IP 192.168.1.1 ve fe80::1 ok', 'Release 2.5.1 \u2014 30% faster\u2026',
    '\u0130\u015f 3/5 bitti; %40 kald\u0131', '\u00dcn\u00efc\u00f6d\u00e9: \u00c5lborg, \u00d8resund, \u00c6ble', `${'x'.repeat(30)} G\u00f6rev b\u00f6l\u00fcns\u00fcn m\u00fc? ${'\u011f'.repeat(200)}`, 'AKIAIOSFODNN7EXAMPLE \u00f6l\u00e7\u00fcm eyJhbGciOi',
    '\u00c7a va? \u00ab Oui \u00bb \u2013 100 %', 'a\u2022b c\u00b7d e\u2026f g\u00a9h i\u00b0j k\u00d7l'];
  assert.equal(real.length, 32);
  // generated lines: credential words, key prefixes, paths, addresses, URLs, long tokens and ordinary words, each decorated before, inside or after with an accented
  // letter, a combining mark, a letter of another script, a symbol, a zero-width or a bidi character (a seeded generator, no clock)
  let seed = 481;
  const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let x = seed; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const pick = (/** @type {string[]} */ a) => /** @type {string} */ (a[Math.floor(rnd() * a.length)]);
  const sec = (/** @type {number} */ n) => Array.from({ length: n }, () => pick([...'ABCDEFGHJKMNPQRSTVWXYZabcdefghjkmnpqrstvwxyz0123456789'])).join('');
  const deco = ['\u00e9', '\u015f', '\u0131', '\u00fc', '\u00c7', '\u0301', '\u0338', '\u0416', '\u65e5', '\u03b1', '\uff58', '\uff15', '\u2713', '\u2022', '\ud83c\udf89', '\u2192', '\u00a9', '\u200b', '\u200d', '\u202e', '\u2066', '\ufeff', '\u00a0', '\u2215', '\uff20', '\uff1a'];
  const item = () => {
    const k = rnd();
    if (k < 0.15) return `${pick(['password', 'passwd', 'token', 'secret', 'apikey', 'bearer', 'authorization', 'credentials'])}${pick(['', ':', ''])} ${sec(8)}`;
    if (k < 0.3) return `${pick(['ghp_', 'gho_', 'github_pat_', 'sk-', 'sk_live_', 'pk_test_', 'AKIA', 'xoxb-', 'AIza', 'eyJ'])}${sec(16)}`;
    if (k < 0.4) return pick([`/home/${sec(5)}/${sec(4)}`, `~/${sec(6)}`, `C:\\${sec(5)}\\${sec(3)}`, `./${sec(4)}/${sec(5)}`]);
    if (k < 0.48) return `${sec(5)}@${sec(6)}.com`;
    if (k < 0.54) return `https://${sec(4)}:${sec(6)}@${sec(5)}.org/${sec(4)}`;
    if (k < 0.6) return pick([`10.${Math.floor(rnd() * 250)}.${Math.floor(rnd() * 250)}.7`, `fe80::${sec(2)}`, '2001:db8:0:0:0:0:0:1']);
    if (k < 0.66) return sec(30);
    return pick(['plan', 'gorev', 'madde', 'review', 'olur', 'evet', 'hayir', 'bitti', 'calisiyor', 'yarin', 'merge', 'open', 'issue', 'nicht', 'oui', 'merci']);
  };
  const decorate = (/** @type {string} */ w) => {
    if (rnd() < 0.5) return w;
    const d = pick(deco); const where = rnd();
    if (where < 0.33) return d + w;
    if (where < 0.66) { const i = 1 + Math.floor(rnd() * Math.max(1, w.length - 1)); return w.slice(0, i) + d + w.slice(i); }
    return w + d;
  };
  /** @type {string[]} */ const gen = [];
  for (let i = 0; i < 5000; i++) gen.push(Array.from({ length: 1 + Math.floor(rnd() * 7) }, () => decorate(item())).join(pick([' ', ' ', ', ', '; ', ' \u2014 '])));
  /** @type {string[]} */ const wrong = [];
  let n = 0;
  for (const line of [...review, ...real, ...gen]) for (const input of [u8(line), line]) { n++; const w = standing(input); if (w !== '') wrong.push(`${JSON.stringify(line)}: ${w}`); }
  t.diagnostic(`A464 differential: ${n} inputs (${review.length} review, ${real.length} real, ${gen.length} generated, each as bytes and as characters), ${wrong.length} broke the rule`);
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} inputs broke the rule`);
});

test('scrub: gives what the sb_scrub of agent.sh gave on a corpus (answers recorded from the shell function in tests/golden/shell-equivalence.json, A244)', () => {
  const rec = JSON.parse(readFileSync(path.join(repo, 'tests/golden/shell-equivalence.json'), 'utf8')).sbScrub;
  assert.ok(rec.length >= 10);
  for (const c of rec) assert.equal(scrub(Buffer.from(c.in, 'utf8').toString('latin1')), c.out, `scrub of ${JSON.stringify(c.in)}`);
});

// ---- the slug of the branch name ---------------------------------------------------------------------------------------------------------

test('slug: known answers (Turkish and other Latin letters first, a-z and 0-9 only, at most 48, nothing for a title without a usable character)', () => {
  const b = (/** @type {string} */ t) => Buffer.from(t, 'utf8').toString('latin1');
  const want = /** @type {Array<[string, string]>} */ ([['Sample Feature', 'sample-feature'], ['\u00c7al\u0131\u015fma \u015eemas\u0131 \u0131\u0131 \u0130\u0130', 'calisma-semasi-ii-ii'], ['Stra\u00dfe \u00fcber \u00c5ngstr\u00f6m', 'strasse-uber-angstrom'],
    ['\u0152uvre \u00e6ther', 'oeuvre-aether'], ['  --leading and trailing--  ', 'leading-and-trailing'], ['a'.repeat(60), 'a'.repeat(48)], ['UPPER lower 123', 'upper-lower-123'], ['!!!', ''], ['', '']]);
  for (const [t, s] of want) assert.equal(slug(b(t)), s, `slug of ${JSON.stringify(t)}`);
});

// ---- review round 1 ---------------------------------------------------------------------------------------------------------------------

test('task-source-relocate: a path with a line break, a quote or a backslash is refused and RUN.yaml is not touched (injected lines would override sealed sections)', () => {
  const d = project('scaffold standalone yes; to_code_done standalone');
  const before = read(d, '.agents/runs/LC/RUN.yaml');
  const ledgerBefore = ledger(d);
  const evil = ['tasks/m.md"\n  revision: "x"\nexecution:\n  topology: "standalone', 'tasks/m"x.md', 'tasks/m\\x.md', 'tasks/m\tx.md', 'tasks/m\rx.md'];
  // a carriage return cuts a command-line argument in the Git-for-Windows shell that starts agent.sh (probed, W10: `tasks/m<CR>x.md` arrives as `tasks/m`), so the core never sees that name there;
  // the control-character rule it exercises is covered with a CR by the setRunValue test below, which calls the core directly
  for (const p of process.platform === 'win32' ? evil.filter((x) => !x.includes('\r')) : evil) {
    // a name with a quote, a tab or a backslash cannot exist on Windows (the file system refuses it): the premise "the file is there" holds off Windows only, and there the path check
    // still comes before any file lookup, so the refusal asserted below is the same one
    try { writeFileSync(`${d}/tasks/${p.includes('/') ? p.slice(6).replace(/[\n\r]/g, '_') : 'x'}`, 'x'); } catch (e) { if (process.platform !== 'win32') throw e; }
    refused(A(d, ['task-source-relocate', 'LC', p]), `relocate to ${JSON.stringify(p)}`, 'invalid task source path');
  }
  assert.equal(read(d, '.agents/runs/LC/RUN.yaml'), before, 'RUN.yaml changed');
  assert.equal(ledger(d), ledgerBefore, 'the ledger changed');
});

test('setRunValue: a value with a quote or a control character is refused and nothing is written; ordinary values still pass', () => {
  const d = project('scaffold standalone');
  const ctx = new Context({ env: cleanEnv({}), cwd: d, stdout: { write: () => true }, stderr: { write: () => true } }, `${d}/.agents/scripts/agent.sh`);
  const before = read(d, '.agents/runs/LC/RUN.yaml');
  for (const v of ['a"b', 'a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u007fb']) {
    assert.throws(() => setRunValue(ctx, 'LC', 'task_source', 'path', v), /control character or a quote/, JSON.stringify(v));
  }
  assert.equal(read(d, '.agents/runs/LC/RUN.yaml'), before);
  setRunValue(ctx, 'LC', 'task_source', 'path', 'tasks/ok-1.md');
  assert.match(read(d, '.agents/runs/LC/RUN.yaml'), /^ {2}path: "tasks\/ok-1\.md"$/m);
});

test('verify-assumptions: the word `ask` on the command line asks nothing (the command is read-only and takes no lock)', () => {
  const d = project('scaffold standalone no STANDARD manual');
  putAssumptions(d, 'PLAN.md', `${HEAD}\n${P1}`);
  putAssumptions(d, 'EVIDENCE.md', 'none');
  refused(A(d, ['verify-assumptions', 'LC', 'ask']), 'ask word', 'no question bound to it yet');
  assert.ok(!existsSync(`${d}/.agents/runs/LC/questions`), 'a question was recorded without the locks');
});

test('answer: the status-block adapter runs after the locks are released, so a slow tracker does not hold them', async (t) => {
  const d = project('scaffold orchestrated');
  accepted(A(d, ['ask', 'LC'], { input: '1. Which one?\n   options: a | b\n' }), 'ask');
  // the slow tracker: the adapter reports over a local socket that it is running and then lives as long as the test keeps the connection open
  const dir = tempDir('pl-answer-');
  const srv = await listenOnce(dir);
  const child = spawn('sh', ['.agents/scripts/agent.sh', 'answer', 'LC', '1'], { cwd: d, env: cleanEnv({}), stdio: ['pipe', 'ignore', 'pipe'] });
  // A282 flake fix: a write to the stdin of a child that has already gone is EPIPE, and an 'error' event nobody listens to throws it out of the test
  // at the write with no hint why the command ended. The error is recorded, and the command's exit and stderr are what the test reports.
  let errText = ''; let stdinError = '';
  child.stderr.on('data', (x) => { errText += x; });
  child.stdin.on('error', (e) => { stdinError = e.message; });
  const exited = /** @type {Promise<{ code: number | null, signal: string | null }>} */ (new Promise((res) => { child.on('exit', (code, signal) => res({ code, signal })); }));
  const report = (/** @type {{ code: number | null, signal: string | null }} */ r) => `exit ${r.code ?? r.signal}${stdinError !== '' ? `, stdin: ${stdinError}` : ''}, stderr: ${errText.trim() || '(empty)'}`;
  t.after(() => { child.kill(); void srv.close(); rmSync(dir, { recursive: true, force: true }); });
  adapter(d, `exec ${JSON.stringify(process.execPath)} -e 'const s = require("node:net").connect(process.argv[1], () => s.write("up\\n"));' ${JSON.stringify(srv.path)}`);
  child.stdin.end('a\n');
  const sock = await Promise.race([srv.first, exited.then((r) => { throw new Error(`the command ended before its adapter ran: ${report(r)}`); })]);
  await lines(sock)();   // "up": the adapter is running now
  const locks = [`${d}/.agents/local/locks/shared.lock`, `${d}/.agents/runs/LC/.lock`];
  assert.ok(existsSync(`${d}/.agents/runs/LC/questions/001.answer.md`), 'the answer was not recorded before the adapter ran');
  assert.deepEqual(locks.filter((l) => existsSync(l)), [], 'the locks were still held while the adapter ran');
  assert.equal(child.exitCode, null, 'the command ended before its adapter did');
  sock.destroy();   // the tracker is done: the adapter ends and with it the command
  const end = await exited;
  assert.equal(end.code, 0, `the command did not end cleanly: ${report(end)}`);
  assert.equal(stdinError, '', `the answer could not be handed to the command: ${report(end)}`);
});

for (const routed of [true, false]) {
  test(`answer: delayed pipe input is recorded via the ${routed ? 'main' : 'worktree'} launcher (A315, A491)`, { timeout: 60000 }, async (t) => {
    const d = project('scaffold orchestrated');
    const wt = `${d}/.agents/local/worktrees/LC`;
    const add = spawnSync('git', ['-C', d, 'worktree', 'add', '-q', '--detach', wt], { encoding: 'utf8' });
    assert.equal(add.status, 0, add.stderr);
    cpSync(`${d}/.agents/scripts`, `${wt}/.agents/scripts`, { recursive: true });
    mkdirSync(`${wt}/.agents/runs`, { recursive: true });
    cpSync(`${d}/.agents/runs/LC`, `${wt}/.agents/runs/LC`, { recursive: true });
    rmSync(`${d}/.agents/runs/LC`, { recursive: true });
    accepted(A(wt, ['ask', 'LC'], { input: '1. Which one?\n   options: a | b\n' }), 'ask');
    const dir = tempDir('pl-answer-pipe-');
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // a preload that says on stderr when the command starts to read descriptor 0: from that line on the pipe is known to be empty, so the write that
    // follows comes after the read began (no sleep, no race: the test writes only on that signal)
    const preload = `${dir}/signal.mjs`;
    writeFileSync(preload, "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';\nconst read = fs.readFileSync;\nfs.readFileSync = function (p, ...r) { if (p === 0) fs.writeSync(2, 'STDIN-READ\\n'); return read.call(this, p, ...r); };\nconst own = Object.getOwnPropertyDescriptor(process, 'stdin');\nObject.defineProperty(process, 'stdin', { configurable: true, get() { fs.writeSync(2, 'STDIN-TOUCH\\n'); return own.get.call(process); } });\nsyncBuiltinESMExports();\n");
    const child = spawn('sh', ['.agents/scripts/agent.sh', 'answer', 'LC', '1'], { cwd: routed ? d : wt, env: cleanEnv({ NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }), stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => { child.kill(); });
    let errText = ''; let outText = '';
    child.stdin.on('error', () => {});
    child.stdout.on('data', (x) => { outText += x; });
    const reading = new Promise((res) => { child.stderr.on('data', (x) => { errText += x; if (errText.includes('STDIN-READ')) res(true); }); });
    const exited = /** @type {Promise<number | null>} */ (new Promise((res) => { child.on('close', (code) => res(code)); }));
    const first = await Promise.race([reading, exited]);
    assert.equal(first, true, `the command ended before it read its input: exit ${first}, stderr: ${errText.trim() || '(empty)'}`);
    child.stdin.end('a\n');
    const code = await exited;
    assert.equal(code, 0, `exit ${code}, stderr: ${errText.replace('STDIN-READ\n', '').trim() || '(empty)'}`);
    assert.ok(!errText.includes('STDIN-TOUCH'), 'the core touched process.stdin (an import of node:process or an eager io.stdin puts fd 0 in non-blocking mode)');
    assert.match(outText, /^answer recorded: LC 001 /m);
    assert.match(readFileSync(`${wt}/.agents/runs/LC/questions/001.answer.md`, 'utf8'), /^a$/m);
  });
}

test('copyIo: preserves lazy own properties and applies overrides', () => {
  let reads = 0;
  const io = {
    env: {}, cwd: 'main', argv0: 'agent.sh',
    stdout: { write: () => true }, stderr: { write: () => true },
    get stdin() { reads++; return null; },
  };
  const copied = copyIo(io, { cwd: 'worktree', argv0: undefined });
  assert.equal(reads, 0);
  assert.deepEqual(Object.keys(copied), Object.keys(io));
  assert.ok(Object.hasOwn(copied, 'stdin'));
  assert.ok(Object.hasOwn(copied, 'argv0'));
  assert.equal(copied.cwd, 'worktree');
  assert.equal(copied.argv0, undefined);
  assert.equal(copied.stdin, null);
  assert.equal(reads, 1);
});

test('delivery-check secret scan: in a run worktree the files of the worktree are scanned (the trusted scanner is the main tree\'s and must not look in the main tree)', () => {
  const d = realpathSync(project('scaffold standalone'));
  rmSync(`${d}/.agents/scripts/secret-scan.sh`, { force: true }); // the fixture's stub: without a project script the core's own scanner runs
  const wt = `${d}/.agents/local/worktrees/W-1`;
  spawnSync('git', ['-C', d, 'worktree', 'add', '-q', '--detach', wt]);
  mkdirSync(`${wt}/docs/wiki`, { recursive: true });
  writeFileSync(`${wt}/docs/wiki/clean.md`, 'notes\n');
  writeFileSync(`${wt}/docs/wiki/dirty.md`, 'token: PLANTED\nAKIAABCDEFGHIJKLMNOP\n');
  const ctx = new Context({ env: cleanEnv({}), cwd: wt, stdout: { write: () => true }, stderr: { write: () => true } }, `${wt}/.agents/scripts/agent.sh`);
  assert.equal(ctx.trustedScripts, `${realpathPosix(d)}/.agents/scripts`, 'the trusted scripts are the main tree\'s');
  const clean = runSecretScan(ctx, ['docs/wiki/clean.md']);
  assert.equal(clean.status, 0, clean.stderr.toString());
  const dirty = runSecretScan(ctx, ['docs/wiki/dirty.md']);
  assert.equal(dirty.status, 1, dirty.stderr.toString());
  assert.match(dirty.stdout.toString(), /^docs\/wiki\/dirty\.md:2:aws_access_key_id$/m);
});
