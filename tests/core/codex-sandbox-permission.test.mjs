// @ts-check
// The Codex worker permission (A372, issue 338 U2; A386, issue 370: parity with a Claude worker): the profile always grants network, a loopback listener and the git folder
// (config and hooks read-only); the retired keys network and local_server change nothing and are named by doctor; the line doctor and the batch summary show; the handover of a
// sandbox-stopped Codex implementer to Claude only when the user granted it; the config check; and that no agent can write the config that holds the switch. A fake Codex
// runtime, a throwaway project, no real wait.
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { repo } from './helpers.mjs';
import { cfgMergeNew } from '../../control-plane/agents/scripts/core/cfgcli.mjs';
import { checkConfigLines } from '../../control-plane/agents/scripts/core/commands/config-check.mjs';
import { codexRoles, permissionLine, profileNetworkArgs, sandboxBlockLines, sandboxPermission } from '../../control-plane/agents/scripts/core/codexsandbox.mjs';
import { cfgSet } from '../../control-plane/agents/scripts/core/configset.mjs';
import { skipOnWin32 } from '../lib/winpath.mjs';
import { AB, bnew, binstall, fakes, mktask, summaryOf } from './batch-lib.mjs';
import { fixture } from './dispatch-lib.mjs';
import { sandbox } from './frontend-lib.mjs';
import { A, project } from './legacy-lib.mjs';

const fakeTest = skipOnWin32(test, 'starts a shell-script fake runtime from a temp folder; on Windows only a real .exe outside temp folders runs, by design (A252, A262)');
/** A config reader over a map. @param {Record<string, string>} m */
const cfg = (m) => ({ get: (/** @type {string} */ k, /** @type {string} */ d = '') => (m[k] === undefined || m[k] === '' ? d : m[k]) });
const loc = (/** @type {import('./dispatch-lib.mjs').Fixture} */ fx, /** @type {string} */ f) => path.join(fx.loc, f);
const argvOf = (/** @type {import('./dispatch-lib.mjs').Fixture} */ fx) => readFileSync(loc(fx, 'codex.argv'), 'utf8');

describe('the permission value', () => {
  test('the failover is off by default and only the exact word claude turns it on; the retired keys are named, never read', () => {
    const d = sandboxPermission(cfg({}));
    assert.deepEqual([d.failover, d.invalid, d.retired], [false, [], []]);
    const on = sandboxPermission(cfg({ 'codex.sandbox.failover': 'claude' }));
    assert.equal(on.failover, true);
    for (const v of ['CLAUDE', 'on', 'yes', 'claude ;']) assert.equal(sandboxPermission(cfg({ 'codex.sandbox.failover': v })).failover, false, `failover: ${v} must read as off`);
    assert.equal(sandboxPermission(cfg({ 'codex.sandbox.failover': 'on' })).invalid.length, 1);
    const old = sandboxPermission(cfg({ 'codex.sandbox.network': 'off', 'codex.sandbox.local_server': 'on' }));
    assert.deepEqual(old.retired, ['codex.sandbox.network', 'codex.sandbox.local_server']);
    assert.equal(old.failover, false);
    assert.match(permissionLine(d), /^codex network and local server: on \(as for a Claude worker\), failover to the Claude implementer on a sandbox block: off$/);
    assert.match(permissionLine(on), /sandbox block: ON$/);
  });
  test('A386: the network table is always on (outbound network and a loopback listener, as a Claude worker has), and it names no filesystem key', () => {
    const a = profileNetworkArgs();
    assert.deepEqual(a, ['-c', 'permissions.proofline-worker.network.enabled=true', '-c', 'permissions.proofline-worker.network.allow_local_binding=true']);
  });
  test('the roles on Codex follow runtime.roles, then the group', () => {
    assert.deepEqual(codexRoles(cfg({})), []);
    assert.deepEqual(codexRoles(cfg({ 'runtime.worker': 'codex' })), ['task_author', 'explorer', 'architect', 'data_architect', 'designer', 'implementer']);
    assert.deepEqual(codexRoles(cfg({ 'runtime.roles.implementer': 'codex' })), ['implementer']);
    assert.deepEqual(codexRoles(cfg({ 'runtime.worker': 'codex', 'runtime.roles.implementer': 'claude' })).includes('implementer'), false);
  });
  test('a sandbox refusal in a log: a refused listener or lookup, not an ordinary failure', () => {
    assert.equal(sandboxBlockLines(['Error: listen EPERM: operation not permitted 127.0.0.1:0']), true);
    assert.equal(sandboxBlockLines(['curl: (6) Could not resolve host: registry.example']), true);
    assert.equal(sandboxBlockLines(['error: tests failed in src/x']), false);
  });
  test('config-check: the failover takes its words, the retired keys of an older file are still accepted, another codex key is unknown', () => {
    const ok = checkConfigLines(['codex=', 'codex.sandbox=', 'codex.sandbox.network=on', 'codex.sandbox.local_server=off', 'codex.sandbox.failover=claude']);
    assert.deepEqual(ok.messages.filter((m) => !m.startsWith('missing key')), []);
    const bad = checkConfigLines(['codex.sandbox.network=yes', 'codex.sandbox.failover=on', 'codex.sandbox.domains=x']);
    assert.equal(bad.messages.filter((m) => !m.startsWith('missing key')).length, 3);
    assert.match(bad.messages.join('\n'), /invalid value for codex\.sandbox\.network: yes \(want on\|off\)/);
    assert.match(bad.messages.join('\n'), /unknown codex key: codex\.sandbox\.domains/);
  });
});

describe('upgrade', () => {
  const def = readFileSync(path.join(repo, 'control-plane/agents/config.yaml'), 'latin1');
  test('upgrade adds a missing section with the failover off, never adds the retired keys and never changes a value the user wrote', () => {
    const added = cfgMergeNew('canonical_branch: main\nfailover: auto\n', def);
    assert.match(added, /^codex:\n {2}sandbox:\n {4}failover: off$/m);
    assert.doesNotMatch(added, /network:|local_server:/);
    const kept = cfgMergeNew('canonical_branch: main\ncodex:\n  sandbox:\n    network: on\n    failover: claude\n', def);
    assert.match(kept, /^ {4}network: on$/m); assert.match(kept, /^ {4}failover: claude$/m); assert.doesNotMatch(kept, /network: off/);
  });
});

describe('the profile and the dispatch', () => {
  const fx = fixture();
  fakeTest('A386: the profile grants network, a loopback listener and the git folder allowlist (never the folder itself, its config, hooks or commondir), whatever the retired keys say', async () => {
    fx.reset();
    assert.equal((await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'])).code, 0);
    const def = argvOf(fx);
    assert.match(def, /^permissions\.proofline-worker\.network\.enabled=true$/m);
    assert.match(def, /^permissions\.proofline-worker\.network\.allow_local_binding=true$/m);
    const fs = (/** @type {string} */ t) => t.split('\n').filter((l) => l.startsWith('permissions.proofline-worker.filesystem='));
    assert.equal(fs(def).length, 1);
    for (const w of ['objects', 'refs', 'logs', 'worktrees', 'index', 'HEAD']) assert.ok(fs(def)[0].includes(`,".git/${w}"="write"`), `an evidence worktree and a commit need .git/${w}`);
    assert.doesNotMatch(fs(def)[0], /"\.git"="write"|"\.git\/(config|hooks|commondir|info|modules)"="write"/, 'review round 1: not the git folder itself (.git/commondir), its config or its hooks');
    assert.match(fs(def)[0], /"\.agents"="read"/, 'the rest of .agents stays read-only');
    fx.setConfig({ sandbox: { network: 'off', local_server: 'off' } });
    fx.reset();
    assert.equal((await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'])).code, 0);
    assert.equal(argvOf(fx), def, 'a retired key changes nothing');
    fx.setConfig();
  });
  fakeTest('a Codex implementer whose sandbox blocks its API: BLOCKED with the guidance by default; handed to Claude when the user granted it (reason sandbox_block)', async () => {
    fx.reset();
    const d = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'sandboxapi' });
    assert.equal(d.code, 6); assert.equal(existsSync(loc(fx, 'claude.argv')), false);
    fx.setConfig({ sandbox: { failover: 'claude' } });
    fx.reset();
    const p = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'network' });
    assert.equal(p.code, 6, 'a plain API outage is not a sandbox block: BLOCKED as before even with the grant'); assert.match(p.out, /enable network access/);
    assert.equal(existsSync(loc(fx, 'claude.argv')), false); assert.doesNotMatch(fx.ledger(), /reason=sandbox_block/);
    fx.reset();
    const g = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'sandboxapi' });
    assert.equal(g.code, 0, g.err + g.out);
    assert.equal(readFileSync(loc(fx, 'claude.role'), 'utf8').trim(), 'implementer');
    assert.match(fx.ledger(), /failover from=codex to=claude reason=sandbox_block worker=implementer/);
    const last = readdirSync(path.join(fx.dir, '.agents/runs/LC/decisions')).sort().pop() ?? '';
    assert.match(readFileSync(path.join(fx.dir, '.agents/runs/LC/decisions', last), 'utf8'), /^runtime_reason=AUTOMATIC_FAILOVER$/m);
    fx.setConfig();
  });
  fakeTest('a refused loopback listener ends without a submission: BLOCKED by default, handed to Claude when granted; never for another role; the global failover off still wins', async () => {
    fx.reset();
    const d = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'listenblock' });
    assert.equal(d.code, 6); assert.match(d.out, /no valid submission/); assert.equal(existsSync(loc(fx, 'claude.argv')), false);
    fx.setConfig({ sandbox: { failover: 'claude' } });
    fx.reset();
    const g = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'listenblock' });
    assert.equal(g.code, 0, g.err + g.out);
    assert.match(fx.ledger(), /failover from=codex to=claude reason=sandbox_block worker=implementer/);
    fx.reset();
    const r = await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'], { FAKE_CODEX: 'listenblock' });
    assert.equal(r.code, 6, 'a reviewer is never handed over by this grant'); assert.equal(existsSync(loc(fx, 'claude.argv')), false);
    fx.setConfig({ sandbox: { failover: 'claude' }, failover: 'off' });
    fx.reset();
    const o = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'listenblock' });
    assert.equal(o.code, 6); assert.match(o.out, /failover: off/); assert.equal(existsSync(loc(fx, 'claude.argv')), false);
    fx.setConfig();
  });
  fakeTest('an ordinary task failure is never handed over, grant or not', async () => {
    fx.setConfig({ sandbox: { failover: 'claude' } });
    fx.reset();
    const r = await fx.dispatch(['LC', 'implementer'], { FAKE_CODEX: 'fail' });
    assert.equal(r.code, 1); assert.equal(existsSync(loc(fx, 'claude.argv')), false);
    fx.setConfig();
  });
});

describe('what the user sees', () => {
  test('the batch summary: no section without Codex, a line per Codex role with it (the reach of a Claude worker), the failover state', () => {
    const F = fakes(); const dir = bnew();
    mktask(dir, 'T-1', 'COMPLEX'); binstall(dir, { remote: false });
    assert.equal(AB(F, dir, ['batch-plan', 'T-1']).status, 0);
    assert.doesNotMatch(summaryOf(dir), /Codex sandbox permission/, 'a batch without Codex keeps the summary it always had');
    const conf = path.join(dir, '.agents/config.yaml');
    writeFileSync(conf, readFileSync(conf, 'utf8').replace(/^ {2}worker: claude$/m, '  worker: codex'));
    assert.equal(AB(F, dir, ['batch-plan', '--replace', 'T-1']).status, 0);
    const s = summaryOf(dir);
    assert.match(s, /## Codex sandbox permission \(A372, A386\)/);
    assert.match(s, /- codex network and local server: on \(as for a Claude worker\), failover to the Claude implementer on a sandbox block: off/);
    assert.match(s, /- role implementer runs on Codex: the same reach as a Claude worker/);
    assert.doesNotMatch(s, /preflight|WARNING: a permission is ON/);
    assert.ok(cfgSet(conf, 'codex.sandbox.failover', 'claude'));
    assert.equal(AB(F, dir, ['batch-plan', '--replace', 'T-1']).status, 0);
    assert.match(summaryOf(dir), /sandbox block: ON/);
  });
});

describe('doctor and the status block', () => {
  const sb = sandbox({ exeTools: true });
  const edit = (/** @type {string} */ file, /** @type {(t: string) => string} */ fn) => writeFileSync(file, fn(readFileSync(file, 'utf8')));
  test('doctor: silent when Codex is not used; the state as PASS with Codex; a retired key and a bad value named as a WARN', async () => {
    const env = { PROOFLINE_DOCTOR_PROBES: '0', PROOFLINE_CODEX_BIN: '/nonexistent/codex' };
    const a = sb.copy('cs-a'); const b = sb.copy('cs-b'); const d = sb.copy('cs-d');
    edit(`${a}/.agents/config.yaml`, (t) => t.replace(/^ {2}worker: codex/m, '  worker: claude'));   // the sandbox project uses Codex for its workers; this one does not
    // an older project file: the two retired keys of A372, and a bad failover value (read as off)
    edit(`${d}/.agents/config.yaml`, (t) => t.replace(/^ {4}failover: off$/m, '    network: off\n    local_server: on\n    failover: yes'));
    const [ra, rb, rd] = await Promise.all([a, b, d].map((x) => sb.plAsync(x, ['doctor'], env)));
    assert.doesNotMatch(ra.out, /codex sandbox:/);
    assert.match(rb.out, /^PASS codex sandbox: codex network and local server: on \(as for a Claude worker\), failover to the Claude implementer on a sandbox block: off$/m);
    assert.doesNotMatch(rb.out, /^WARN codex sandbox/m);
    assert.match(rd.out, /^WARN codex sandbox: codex\.sandbox\.network and codex\.sandbox\.local_server no longer change anything \(A386/m);
    assert.match(rd.out, /^WARN codex sandbox: codex\.sandbox\.failover: yes \(want claude\|off; read as off\)/m);
  });
  test('the status block has no codex_sandbox line, a retired key in the file or not', () => {
    const d = project('scaffold standalone');
    const f = `${d}/.agents/task-integrations/markdown.sh`;
    writeFileSync(f, '#!/bin/sh\n[ "$1" = statusblock ] || exit 2\ncp "$3" "$(dirname "$0")/../local/block-$2.txt"\n'); chmodSync(f, 0o755);
    const block = () => { assert.equal(A(d, ['status-block', 'LC', 'update']).status, 0); return readFileSync(`${d}/.agents/local/block-LC.txt`, 'utf8'); };
    const before = block();
    assert.doesNotMatch(before, /codex_sandbox/);
    edit(`${d}/.agents/config.yaml`, (t) => t.replace(/^ {4}failover: off$/m, '    network: on\n    failover: off'));
    const noClock = (/** @type {string} */ t) => t.replace(/^- updated: .*\n/m, '');   // the block carries the time of the update, which may tick between the two
    assert.equal(noClock(block()), noClock(before));
  });
});
