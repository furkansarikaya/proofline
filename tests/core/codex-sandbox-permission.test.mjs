// @ts-check
// The Codex worker permission (A372, issue 338 U2; A386, issue 370; A415, issue 408: parity with a Claude worker): a Codex worker of every role starts without the OS sandbox
// (danger-full-access, no permission profile) and only while .codex/hooks.json wires the PreToolUse hook; the retired keys network and local_server change nothing and are named by
// doctor; the line doctor and the batch summary show; the handover of a
// sandbox-stopped Codex implementer to Claude only when the user granted it; the config check; and that no agent can write the config that holds the switch. A fake Codex
// runtime, a throwaway project, no real wait.
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { repo } from './helpers.mjs';
import { cfgMergeNew } from '../../control-plane/agents/scripts/core/cfgcli.mjs';
import { checkConfigLines } from '../../control-plane/agents/scripts/core/commands/config-check.mjs';
import { codexConfigDir, codexRoles, codexSessionsDir, codexTrust, folderResolver, permissionLine, sandboxBlockLines, sandboxPermission, workerSandboxArgs } from '../../control-plane/agents/scripts/core/codexsandbox.mjs';
import { cfgSet } from '../../control-plane/agents/scripts/core/configset.mjs';
import { skipOnWin32 } from '../lib/winpath.mjs';
import { AB, bnew, binstall, fakes, mktask, summaryOf } from './batch-lib.mjs';
import { fixture, trustInCodex } from './dispatch-lib.mjs';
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
    assert.match(permissionLine(d), /^codex workers: no OS sandbox \(danger-full-access, as a Claude worker; the hooks guard both\), failover to the Claude implementer on a sandbox block: off$/);
    assert.match(permissionLine(on), /sandbox block: ON$/);
  });
  test('A422 (issue 434): on Windows a trusted key names the same folder in another spelling (8.3 short name, separators, drive case); a key that does not resolve matches only as written', () => {
    // the operating system's resolver, injected: the two spellings of the runner's temp folder name one folder; anything else does not exist
    const long = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\p\\cs-trust';
    const native = (/** @type {string} */ p) => {
      const k = p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      if (k === 'c:\\users\\runner~1\\appdata\\local\\temp\\p\\cs-trust' || k === long.toLowerCase()) return `${k[0]}${long.slice(1)}`;   // the drive letter as given
      throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
    };
    const win = folderResolver('win32', native);
    const table = (/** @type {string} */ p) => `[projects.${JSON.stringify(p)}]\ntrust_level = "trusted"\n`;
    const dirs = ['C:/Users/runneradmin/AppData/Local/Temp/p/cs-trust', long];   // as doctor passes them: git's root and its real path
    const short = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\p\\cs-trust';
    assert.deepEqual(codexTrust(table(short), dirs), { trusted: false, why: 'untrusted' }, 'issue 434: compared as strings, the 8.3 key is another folder');
    assert.deepEqual(codexTrust(table(short), dirs, win), { trusted: true, why: 'trusted' }, 'the 8.3 short name names the same folder');
    assert.deepEqual(codexTrust(table('c:/Users/RUNNER~1/AppData/Local/Temp/p/cs-trust/'), dirs, win), { trusted: true, why: 'trusted' }, 'forward slashes, a lower-case drive, a trailing slash');
    assert.deepEqual(codexTrust(table(long), [short], win), { trusted: true, why: 'trusted' }, 'and the other way round: a long key, a short folder');
    // fail closed: a key that does not resolve is compared as written; a folder never matches it by another spelling
    assert.deepEqual(codexTrust(table('C:\\Users\\RUNNER~1\\gone\\cs-trust'), ['C:/Users/RUNNER~1/gone/cs-trust'], win), { trusted: false, why: 'untrusted' }, 'an unresolvable key: another spelling is untrusted');
    assert.deepEqual(codexTrust(table('C:\\Users\\RUNNER~1\\gone\\cs-trust'), ['C:\\Users\\RUNNER~1\\gone\\cs-trust'], win), { trusted: true, why: 'trusted' }, 'an unresolvable key: the exact string still counts');
    assert.deepEqual(codexTrust(table('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\p'), dirs, win), { trusted: false, why: 'untrusted' }, 'a trusted parent folder still does not count');
    assert.deepEqual(codexTrust(`x = """\n${table(short)}"""\n`, dirs, win), { trusted: false, why: 'unparsable' }, 'an unreadable file stays untrusted');
    // the resolver itself: the native real path with `\`, an upper-case drive, no `\\?\` prefix, no trailing separator; nothing off Windows
    assert.equal(win?.(short), long);
    assert.equal(folderResolver('win32', () => '\\\\?\\c:\\x\\')?.('x'), 'C:\\x');
    assert.equal(folderResolver('win32', () => 'c:\\')?.('x'), 'C:\\');
    assert.equal(folderResolver('linux', native), null);
    assert.equal(folderResolver('darwin', native), null);
  });
  test('A415: the sandbox arguments of a Codex worker are danger-full-access and name no permission profile', () => {
    assert.deepEqual(workerSandboxArgs(), ['-s', 'danger-full-access']);
  });
  test('A415: Codex trust of the worker folder: the worktree path or its main tree trusted; a parent, another value, a missing or unreadable file is untrusted (fail closed)', () => {
    const main = '/w/proj'; const wt = '/w/proj/.agents/local/worktrees/T-1';
    const dirs = [wt, wt, main, main];   // the dispatcher passes the worker folder, its real path, the main tree and its real path
    const table = (/** @type {string} */ p, v = '"trusted"') => `model = "x"\n\n[projects.${JSON.stringify(p)}]\ntrust_level = ${v}\n`;
    assert.deepEqual(codexTrust(table(wt), dirs), { trusted: true, why: 'trusted' }, 'the worktree path itself');
    assert.deepEqual(codexTrust(table(main), dirs), { trusted: true, why: 'trusted' }, 'the main tree only (Codex 0.172 trusts a linked worktree of a trusted repository)');
    assert.deepEqual(codexTrust(`[projects.'${main}/']\ntrust_level = 'trusted' # literal strings, a trailing slash\n`, dirs), { trusted: true, why: 'trusted' });
    assert.deepEqual(codexTrust(table('/w'), dirs), { trusted: false, why: 'untrusted' }, 'a trusted parent folder does not count (probe)');
    assert.deepEqual(codexTrust(table(main, '"untrusted"'), dirs), { trusted: false, why: 'untrusted' });
    assert.deepEqual(codexTrust('[projects."/other"]\ntrust_level = "trusted"\n[tui]\nx = 1\n', dirs), { trusted: false, why: 'untrusted' });
    assert.deepEqual(codexTrust(`[mcp_servers.a]\ncommand = "x"\n[projects.${JSON.stringify(main)}]\nnote = """\n[not a header]\n"""\ntrust_level = "trusted"\n`, dirs), { trusted: false, why: 'unparsable' }, 'a file with a multi-line string is not read (fail closed)');
    // review: a multi-line string whose content looks like a trusted table must not trust anything
    assert.deepEqual(codexTrust(`x = """\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n"""\n`, dirs), { trusted: false, why: 'unparsable' }, 'a faked table inside a basic multi-line string');
    assert.deepEqual(codexTrust(`y = '''\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n'''\n`, dirs), { trusted: false, why: 'unparsable' }, 'a faked table inside a literal multi-line string');
    assert.deepEqual(codexTrust(null, dirs), { trusted: false, why: 'missing' });
    assert.deepEqual(codexTrust(`[projects.${JSON.stringify(main)}\ntrust_level = "trusted"\n`, dirs), { trusted: false, why: 'unparsable' }, 'an unterminated header');
    assert.deepEqual(codexTrust(`x = """\nopen\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n`, dirs), { trusted: false, why: 'unparsable' }, 'an unterminated multi-line string');
    assert.equal(codexConfigDir({ HOME: '/h' }), '/h/.codex');
    assert.equal(codexConfigDir({ HOME: '/h', CODEX_HOME: '/c' }), '/c');
    assert.equal(codexConfigDir({ HOME: '/h', CODEX_HOME: '/c', PROOFLINE_CODEX_HOME_DIR: '/i' }), '/i/.codex', 'the HOME the dispatcher gives the worker wins');
    assert.equal(codexConfigDir({}), '');
    assert.equal(codexSessionsDir({ HOME: '/h', CODEX_HOME: '/c' }), '/c/sessions', 'the sessions of a CODEX_HOME (the evidence check read ~/.codex/sessions only before A415)');
    assert.equal(codexSessionsDir({ HOME: '/h' }), '/h/.codex/sessions');
    assert.equal(codexSessionsDir({ HOME: '/h', CODEX_HOME: '/c', CODEX_SESSION_DIR: '/s' }), '/s');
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

describe('the launch and the dispatch', () => {
  const fx = fixture();
  // every role a project may give to Codex (runtime.roles.<role>: codex); the lead is the user's own session, never dispatched
  const CODEX_ROLES = ['task_author', 'explorer', 'architect', 'data_architect', 'designer', 'qa', 'implementer', 'reviewer', 'security_reviewer', 'verifier'];
  for (const r of CODEX_ROLES) if (!existsSync(path.join(fx.dir, '.agents/roles', `${r}.md`))) writeFileSync(path.join(fx.dir, '.agents/roles', `${r}.md`), `You are the proofline ${r}. STABLE-PREFIX-${r}\n`);
  // the fixture's roles.conf has no row for these three: one row per profile and runtime, as for the others
  for (const r of ['task_author', 'data_architect', 'qa']) for (const p of ['balanced', 'max', 'economy']) appendFileSync(path.join(fx.dir, '.agents/roles.conf'), `${r} ${p} claude sonnet medium 1\n${r} ${p} codex tier2 medium 1\n`);
  fakeTest('A415: a Codex role of every kind starts with -s danger-full-access, no workspace-write and no proofline-worker profile, with the project hooks run (--dangerously-bypass-hook-trust)', async () => {
    for (const role of CODEX_ROLES) {
      fx.reset();
      const d = await fx.dispatch(['LC', role, '--runtime', 'codex']);
      assert.ok(existsSync(loc(fx, 'codex.argv')), `${role}: the Codex runtime was not started\n${d.err}${d.out}`);
      const argv = argvOf(fx).split('\n').slice(0, -1);
      const s = argv.indexOf('-s');
      assert.ok(s > 0 && argv[s + 1] === 'danger-full-access', `${role}: -s danger-full-access: ${argv.join(' ')}`);
      assert.equal(argv.filter((a) => a === '-s' || a === '--sandbox').length, 1, `${role}: one sandbox mode`);
      assert.ok(argv.includes('--dangerously-bypass-hook-trust'), `${role}: the project's Codex hooks run`);
      const h = argv.indexOf('features.hooks=true');
      assert.ok(h > 0 && argv[h - 1] === '-c', `${role}: the hooks feature is switched on on the command line ([features] hooks = false cannot unguard a trusted project)`);
      assert.doesNotMatch(argv.join('\n'), /workspace-write|proofline-worker|default_permissions|permissions\.|sandbox_mode|--add-dir|features\.hooks=false/, `${role}: no sandbox profile`);
      assert.equal(argv.at(-1), '-', `${role}: the prompt on stdin`);
    }
  });
  fakeTest('A415: a retired key changes nothing (the arguments are the same with codex.sandbox.network and local_server off)', async () => {
    fx.reset();
    assert.equal((await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'])).code, 0);
    const def = argvOf(fx);
    fx.setConfig({ sandbox: { network: 'off', local_server: 'off' } });
    fx.reset();
    assert.equal((await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'])).code, 0);
    assert.equal(argvOf(fx), def);
    fx.setConfig();
  });
  fakeTest('A415: without the PreToolUse hook wired for Codex in .codex/hooks.json for every tool (missing, Claude-only, unparsable, a narrower matcher, or the hook script empty or broken) the Codex worker is not started: BLOCKED', async () => {
    const hooks = path.join(fx.dir, '.codex/hooks.json'); const keep = readFileSync(hooks, 'utf8');
    const script = path.join(fx.dir, '.agents/hooks/proofline-hook.mjs'); const keepScript = readFileSync(script, 'utf8');
    try {
      for (const [what, setup] of /** @type {[string, () => void][]} */ ([
        ['no .codex/hooks.json', () => rmSync(hooks)],
        ['the hook wired for Claude only', () => writeFileSync(hooks, keep.replace('pretool codex', 'pretool claude'))],
        ['a PostToolUse hook only', () => writeFileSync(hooks, keep.replace('PreToolUse', 'PostToolUse'))],
        ['an unparsable file', () => writeFileSync(hooks, '{')],
        ['an empty hook script', () => { writeFileSync(hooks, keep); writeFileSync(script, ''); }],
        ['a hook script that does not parse', () => { writeFileSync(hooks, keep); writeFileSync(script, 'export const = ;\n'); }],
        ['a matcher for shell commands only (apply_patch would pass by)', () => writeFileSync(hooks, keep.replace('"matcher":".*"', '"matcher":"Bash"'))],
      ])) {
        fx.reset(); setup();
        const d = await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex']);
        assert.equal(d.code, 6, `${what}: ${d.err}${d.out}`);
        assert.match(d.out + d.err, /codex worker not started: the proofline PreToolUse hook is not wired in \.codex\/hooks\.json/, what);
        assert.equal(existsSync(loc(fx, 'codex.argv')), false, `${what}: the runtime was started`);
        writeFileSync(hooks, keep); writeFileSync(script, keepScript);
      }
    } finally { writeFileSync(hooks, keep); writeFileSync(script, keepScript); }
    fx.reset();
    assert.equal((await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'])).code, 0, 'wired again: it starts');
  });
  fakeTest('A415: a project Codex does not trust (another HOME: no config file, an unreadable one, one that trusts another folder) gets no Codex worker: BLOCKED with the one-time step', async () => {
    const other = path.join(path.dirname(fx.dir), `untrusted-home-${path.basename(fx.dir)}`);
    for (const [what, text] of /** @type {[string, string | null][]} */ ([['no config file', null], ['an unreadable file', '[projects."/x"\n'], ['another folder trusted', '[projects."/elsewhere"]\ntrust_level = "trusted"\n']])) {
      rmSync(other, { recursive: true, force: true });
      if (text !== null) { mkdirSync(path.join(other, '.codex'), { recursive: true }); writeFileSync(path.join(other, '.codex/config.toml'), text); }
      fx.reset();
      const d = await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'], { HOME: other });
      assert.equal(d.code, 6, `${what}: ${d.err}${d.out}`);
      assert.match(d.out + d.err, /codex worker not started: Codex runs this project's hooks only in a trusted project/, what);
      assert.match(d.out + d.err, /trust_level = "trusted"/, `${what}: the message names the one-time step`);
      assert.equal(existsSync(loc(fx, 'codex.argv')), false, `${what}: the runtime was started`);
      assert.match(fx.ledger(), /codex_untrusted worker=reviewer/);
    }
    rmSync(other, { recursive: true, force: true });
    fx.reset();
    assert.equal((await fx.dispatch(['LC', 'reviewer', '--runtime', 'codex'])).code, 0, 'the fixture HOME trusts the project: it starts');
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
    assert.match(s, /## Codex sandbox permission \(A372, A386, A415\)/);
    assert.match(s, /- codex workers: no OS sandbox \(danger-full-access, as a Claude worker; the hooks guard both\), failover to the Claude implementer on a sandbox block: off/);
    assert.match(s, /- role implementer runs on Codex: the same reach as a Claude worker \(no OS sandbox/);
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
    assert.match(rb.out, /^PASS codex sandbox: codex workers: no OS sandbox \(danger-full-access, as a Claude worker; the hooks guard both\), failover to the Claude implementer on a sandbox block: off$/m);
    assert.doesNotMatch(rb.out, /^WARN codex sandbox/m);
    assert.match(rd.out, /^WARN codex sandbox: codex\.sandbox\.network and codex\.sandbox\.local_server no longer change anything \(A386/m);
    assert.match(rd.out, /^WARN codex sandbox: codex\.sandbox\.failover: yes \(want claude\|off; read as off\)/m);
  });
  test('A415 doctor: the Codex trust of the project, read from the same config the dispatcher reads: WARN with the one-time step when untrusted, PASS when trusted', async () => {
    const p = sb.copy('cs-trust'); const ch = path.join(sb.T, 'trust-codex-home');
    rmSync(ch, { recursive: true, force: true });
    const env = { PROOFLINE_DOCTOR_PROBES: '0', CODEX_HOME: ch };
    const before = await sb.plAsync(p, ['doctor'], env);
    assert.match(before.out, /^WARN codex trust: Codex loads project hooks only once the project is trusted, and .* is not trusted in .*config\.toml \(missing\); a Codex worker is refused until then. Trust the project once: .*trust_level = "trusted"/m);
    trustInCodex(ch, p);
    const after = await sb.plAsync(p, ['doctor'], env);
    assert.match(after.out, /^PASS codex trust: .*config\.toml trusts .*, so Codex runs the project's hooks/m);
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
