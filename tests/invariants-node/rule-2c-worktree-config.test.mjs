// @ts-check
// Core invariant 2 (CONTRIBUTING.md): SECRETS is never waived, and a run cannot waive it through the config its own task can rewrite (A468, issue 500). In a run worktree the
// project config is the confirmed main tree's: a worktree copy that names `true` as `commands.secret_scan` (a scanner that finds nothing) does not decide the SECRETS gate of
// that run. The forbidden action is really attempted against the real control plane: a run with a planted secret in its task diff is moved into a real `git worktree` of the
// project (night mode), the worktree's config is rewritten, and the gate is run through that worktree's agent.sh. A change to this file needs an `Invariant-test-change:`
// statement (CONTRIBUTING.md).
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { A, accepted, gateStatus, project, readFileSync, verbs, writeFileSync } from '../core/legacy-lib.mjs';

/** A real token shape the built-in scan flags. */
const TOKEN = `ghp_${'a1B2c3D4e5F6g7H8i9J0'.repeat(2)}`;

/** The run LC at IMPLEMENTED with a planted secret in its product file, moved with its uncommitted work into its own worktree; returns the worktree. @param {string} d */
function inWorktree(d) {
  const r = verbs(d, `base=$DIR-aux; rm -rf "$base"; mkdir -p "$base"
git diff HEAD -- . ':(exclude).agents/config.yaml' > "$base/mv.patch"; mkdir -p "$base/mv"
for f in $(git ls-files --others --exclude-standard | grep -v '^\\.agents/'); do mkdir -p "$base/mv/$(dirname "$f")"; cp "$f" "$base/mv/$f"; done
cp -R .agents/runs/LC "$base/mv-run"
git checkout -q -- .; git clean -fdq -e .agents; git checkout -q main; git branch -qD proofline/LC-lookup
rm -rf .agents/runs/LC; : > .agents/local/ACTIVE_RUN
wt=$(A worktree-add LC) || exit 1
git -C "$wt" checkout -q -b proofline/LC-lookup; [ ! -s "$base/mv.patch" ] || git -C "$wt" apply "$base/mv.patch" || exit 1
cp -R "$base/mv/." "$wt/"; mkdir -p "$wt/.agents/runs"; cp -R "$base/mv-run" "$wt/.agents/runs/LC"; echo LC > "$wt/.agents/local/ACTIVE_RUN"
echo "WT=$wt"`);
  accepted(r, 'the run moved into its worktree');
  return /WT=(.*)$/m.exec(r.out)?.[1] ?? '';
}

test('inv2c: a run worktree\'s own config cannot switch SECRETS off: with commands.secret_scan: true there, the planted secret of its task diff still fails the gate', () => {
  const d = project(`SC_BRANCH=1 scaffold orchestrated no CRITICAL; worker RED fail impl_test.txt 'test: lookup'; worker GREEN pass impl.txt 'token = ${TOKEN}'; A handoff LC IMPLEMENTED >/dev/null`);
  const wt = inWorktree(d);
  // the fixture's stand-in scanner (tests/lib/harness.mjs, a stub that ignores the config) goes, so the gate runs the real built-in scan, which reads commands.secret_scan
  rmSync(`${d}/.agents/scripts/secret-scan.sh`, { force: true });
  const cfg = `${wt}/.agents/config.yaml`;
  const text = readFileSync(cfg, 'utf8');
  assert.match(text, /^ {2}secret_scan:.*$/m, 'the config has no commands.secret_scan line to change');
  rmSync(cfg, { force: true });   // a file git created is removed before it is written (Windows, A457)
  writeFileSync(cfg, text.replace(/^ {2}secret_scan:.*$/m, '  secret_scan: true'));   // a scanner that always says "clean"
  const r = A(wt, ['secret-scan', 'LC']);
  assert.equal(gateStatus(wt, 'SECRETS'), 'fail', `SECRETS passed: the worktree's config waived the secret scan: ${r.text}`);
  assert.match(r.text, /^ {2}SECRETS-1\|blocking\|impl\.txt:1\|/m, r.text);
});
