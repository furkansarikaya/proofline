// @ts-check
// T3 port (texts and navigation; the same recorded-once replay as port-t2-replay.test.mjs, the T3 scenarios only). Original header: T2 port of the moved-command assertions of the legacy suites (gates-test, risk-test, lifecycle-test, cifix-test, deliver-test, ...): every call of a
// moved read-only command that a legacy scenario made was recorded ONCE from the shell with the project as it was before the call
// (tests/fixtures/port-t2/trace/<suite>__<scenario>.json.gz). Here the Node core answers the same call on the same project and must give the recorded
// stdout, stderr and exit status. Nothing runs or compares with the shell at test time. The recorded text is the expected value.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { T3_TRACES, loadTrace, node, replayer, traceDir } from './port-t2-lib.mjs';
import { posix } from '../lib/winpath.mjs';

const only = process.env.PORT_T2_ONLY;
const names = readdirSync(traceDir).filter((f) => f.endsWith('.json.gz')).map((f) => f.slice(0, -8)).filter((n) => T3_TRACES.includes(n) && (!only || n.includes(only))).sort();

/** The text with the volatile parts of the project spelled the same on both sides. @param {string} s @param {string} base */
const mask = (s, base) => (base === '' ? s : s.split(base).join('<BASE>'));

/**
 * S with every spelling of the project folder ROOT the product can print replaced by `<ROOT>`, and a path under it in native form (`<ROOT>\\.agents\\...`) given forward slashes. A470: on
 * Windows the A454 stop names the worktree as the core's root (`path` form, backslashes) and the main tree as `realpathPosix` gives it (forward slashes, the long name that
 * `realpathSync.native` expands from a short 8.3 one such as `RUNNER~1`), while ROOT is the JS `realpathSync` form: so the root as given, its real native form, and both in posix form.
 * Off Windows all four are ROOT itself and no native separator follows it. @param {string} s @param {string} root
 */
const maskRoot = (s, root) => {
  const native = realpathSync.native(root);
  for (const r of [...new Set([root, native, posix(root), posix(native)])].sort((a, b) => b.length - a.length)) s = s.split(r).join('<ROOT>');
  return s.replace(/<ROOT>((?:\\[^\\\s()]+)+)/g, (_m, rest) => `<ROOT>${rest.split('\\').join('/')}`);
};

/**
 * Calls whose recorded answer a later decision changed on purpose, with the answer now required. A468 (issue 500): the replay restores a run worktree folder as plain files (no
 * `git worktree` behind it), and a command served there reads the project config from the confirmed main tree, so it stops with the A454 message instead of answering.
 * @type {Record<string, RegExp>}
 */
const CHANGED = {
  'batch-test__sc_park_skip_continue call 4': /^proofline: <ROOT>\/\.agents\/local\/worktrees\/T-1 lies in a run worktree folder .*its main tree could not be confirmed: git in <ROOT> does not list/,
};

test('restored dispatch markers use a PID outside the Linux allocation range', () => {
  const tr = loadTrace('timeouts-test__warn_line');
  const marker = '.agents/runs/LC/dispatch/001-reviewer-claude.running';
  const state = Object.keys(tr.states).find((key) => marker in tr.states[key].files);
  assert.ok(state, 'recording contains a dispatch marker');
  const root = replayer(tr).state(state);
  const pid = Number(/^pid=(\d+)$/m.exec(readFileSync(path.join(root, marker), 'latin1'))?.[1]);
  assert.ok(pid > 4194304 && pid <= 2147483647, `restored PID ${pid}`);
});

// No describe concurrency: a test body is synchronous (spawnSync), so concurrency 4 only queued the stamped starts of 4 tests behind each other and a reported duration was up to 4 tests long (A304, A311, A345).
describe('T3 legacy scenarios, texts and navigation', () => {
  for (const name of names) {
    test(name, () => {
      const tr = loadTrace(name);
      const rp = replayer(tr);
      /** @type {Map<string, string>} */ const roots = new Map();
      let i = 0;
      for (const c of tr.calls) {
        i++;
        const baseSha = tr.states[c.state].baseSha;
        let root = roots.get(c.state);
        // a dispatch marker whose process was alive when the shell answered cannot be reproduced later (the pid is gone): the answer then names it
        if (/in[ _]flight[= ].*\(pid /.test(c.out)) continue;
        const label = `${name} call ${i}: ${c.role ? `AGENT_ROLE=${c.role} ` : ''}${c.args.join(' ')}`;
        // each call sees the project as it was before it; a call that changed the project (freshness, next) must not leak into the next one
        root = rp.state(c.state); roots.set(c.state, root);
        const got = node(root, c.args, { env: c.role ? { AGENT_ROLE: c.role } : {} });
        const changed = CHANGED[`${name} call ${i}`];
        if (changed !== undefined) { assert.equal(got.code, 1, label); assert.match(maskRoot(got.err, root), changed, label); continue; }
        assert.deepEqual({ out: mask(got.out, rp.shaOf(c.state)), err: mask(got.err, rp.shaOf(c.state)), code: got.code },
          { out: mask(c.out, baseSha), err: mask(c.err, baseSha), code: c.code }, label);
      }
    });
  }
});
