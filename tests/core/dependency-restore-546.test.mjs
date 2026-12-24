// @ts-check
// A495 (issue 546): `freeze` restores the packages of PLAN.md `## Dependencies` after the user's scope approval and before IMPLEMENT. The program is the seam `io.restore`: every test injects a
// fake, so nothing touches the network, a package cache or a real SDK. Tried here: no approval, a batch approval, an agent as the approver, a changed plan, hostile names and versions, a
// vulnerability, a failed restore, an unsupported ecosystem, a plan with the packages of two ecosystems.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, approveAsUser, cleanEnv, must, qaBind, refused, rv, say } from '../lib/harness.mjs';
import { run as coreRun } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { flatten, loadEcosystems, validate } from '../../control-plane/agents/ecosystems.mjs';
import { RUN, rd, rrun, wr } from './risk-s2-lib.mjs';

/** @typedef {{ program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, file: string, text: string }} Call */
/** @typedef {{ status?: number, out?: string, started?: boolean, timedOut?: boolean }} Answer */
const VULN = "restore.csproj : warning NU1903: Package 'Deep.Transitive' 1.0.1 has a known high severity vulnerability, https://github.com/advisories/GHSA-aaaa-bbbb-cccc\r\n";
const FOUND = 'NU1903:Deep.Transitive:1.0.1:high:GHSA-aaaa-bbbb-cccc';

/** A fake restore: it keeps each call with the project file as it was at that moment, and gives the answers in turn (the last one again). @param {...Answer} answers */
function fake(...answers) {
  /** @type {Call[]} */ const calls = [];
  const f = (/** @type {string} */ program, /** @type {string[]} */ args, /** @type {any} */ o) => {
    const file = args.find((a) => path.isAbsolute(a)) ?? '';
    calls.push({ program, args, cwd: o.cwd, env: o.env, file, text: readFileSync(file, 'utf8') });
    const a = answers[Math.min(calls.length, answers.length) - 1] ?? {};
    return { status: a.status ?? 0, stdout: Buffer.from(a.out ?? ''), stderr: Buffer.alloc(0), started: a.started ?? true, timedOut: a.timedOut ?? false };
  };
  return Object.assign(f, { calls });
}
/** One command of the control plane in this process, with the fake restore. @param {string} d @param {string[]} args @param {ReturnType<typeof fake>} restore */
function core(d, args, restore) {
  qaBind(d, 'LC');
  /** @type {Buffer[]} */ const out = [];
  const before = process.cwd();
  const w = { write: (/** @type {Buffer} */ b) => out.push(b) };
  let status;
  try {
    process.chdir(d);
    status = coreRun(args, { env: /** @type {NodeJS.ProcessEnv} */ (cleanEnv({})), cwd: d, stdout: w, stderr: w, scriptPath: path.join(d, '.agents/scripts/agent.sh'), restore });
  } finally { process.chdir(before); }
  const text = Buffer.concat(out).toString('utf8');
  return { status, out: text, err: '', text };
}
const freeze = (/** @type {string} */ d, /** @type {ReturnType<typeof fake>} */ f) => core(d, ['freeze', 'LC'], f);
/** A run whose plan names DEPS and whose scope adds PATHS. @param {string} deps @param {{ cls?: string, paths?: string }} [o] */
const plan = (deps, o = {}) => rrun(o.cls ?? 'COMPLEX', o.paths ?? 'src/App.csproj', `\n## Dependencies\n\n${deps}\n`);
const rows = (/** @type {string} */ d) => rd(d, `${RUN}/LEDGER.log`).split('\n').filter((l) => / event=dependency-restore /.test(l)).map((l) => l.slice(l.indexOf(' detail=') + 8));
const frozenNow = (/** @type {string} */ d) => /^ {2}plan_sha256: "[0-9a-f]{64}"/m.test(rd(d, `${RUN}/RUN.yaml`));
const both = (/** @type {string} */ d) => { approveAsUser(d, 'plan', 'approve plan'); approveAsUser(d, 'scope', 'approve scope'); };
const OK = '- Contoso.Core@1.2.3 — AC-1\n- `Contoso.Json@2.0.0-rc.1` — AC-1';

test('AC-3: without the scope approval nothing is restored: no approval, a plan approval alone, an approval of another PLAN.md, an approval an agent typed', () => {
  const f = fake(); const d = plan(OK);
  refused(freeze(d, f), 'no approval', /plan approval and the scope approval/);
  const q = accepted(A(d, ['request-approval', 'LC', 'plan', 'scope']), 'request').out;
  assert.match(q, /approving also DOWNLOADS the dotnet packages Contoso\.Core@1\.2\.3 Contoso\.Json@2\.0\.0-rc\.1 AND EVERY PACKAGE THEY DEPEND ON \(transitive packages, not listed here\)/);
  refused(A(d, ['approve', 'LC', 'scope']), 'an approval without a message of the user');
  refused(AS(d, 'implementer', ['approve', 'LC', 'scope']), 'an approval by a role');
  say(d, 'approve plan'); accepted(A(d, ['approve', 'LC', 'plan']), 'plan');
  refused(freeze(d, f), 'the plan approval alone', /nothing was downloaded \(A495\)/);
  approveAsUser(d, 'scope', 'approve scope');
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('Contoso.Core@1.2.3', 'Contoso.Evil@1.2.3'));
  approveAsUser(d, 'plan', 'approve plan');
  refused(freeze(d, f), 'the scope approval of the earlier plan', /nothing was downloaded \(A495\)/);
  assert.equal(f.calls.length, 0);
  assert.equal(frozenNow(d), false);
  assert.deepEqual(rows(d), []);
});

test('AC-1: after the approval the freeze restores exactly the named packages in a throwaway project outside the project tree, once, and only then can IMPLEMENT start', () => {
  const f = fake(); const d = plan(OK);
  assert.match(must(d, ['next', 'LC']).out, /request-approval LC plan scope/);
  both(d);
  const r = accepted(freeze(d, f), 'freeze');
  assert.match(r.text, /dependencies: restored; no known vulnerability was reported/);
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c.program, 'dotnet');
  assert.deepEqual(c.args, ['restore', c.file, '-noAutoResponse']);
  assert.ok(path.relative(d, c.file).startsWith('..') || path.isAbsolute(path.relative(d, c.file)), c.file);
  assert.equal(existsSync(path.dirname(c.file)), false, 'the throwaway folder is removed');
  assert.deepEqual([...c.text.matchAll(/<PackageReference [^>]*>/g)].map((m) => m[0]), ['<PackageReference Include="Contoso.Core" Version="[1.2.3]" />', '<PackageReference Include="Contoso.Json" Version="[2.0.0-rc.1]" />']);
  for (const p of ['BuildProps', 'BuildTargets', 'PackagesProps']) assert.match(c.text, new RegExp(`<ImportDirectory${p}>false<`));
  assert.equal(path.basename(String(c.env.RestoreRootConfigDirectory)), path.basename(d));
  assert.match(c.text, /<TargetFrameworks>net\$\(BundledNETCoreAppTargetFrameworkVersion\)</);
  assert.match(rows(d).join(), /^set=[0-9a-f]{64} status=ok after=\d+ found=-$/);
  assert.equal(frozenNow(d), true);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  // a later amendment with the same packages neither asks for them nor downloads again
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\nsecond thoughts\n`); wr(d, `${RUN}/amendments/001.md`, '# amendment\n');
  approveAsUser(d, 'plan', 'approve plan');
  accepted(core(d, ['refreeze', 'LC', '001.md'], f), 'refreeze');
  assert.equal(f.calls.length, 1);
  // an amendment with another package needs its own approval
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`).replace('Contoso.Core@1.2.3', 'Contoso.Core@1.2.4')}`); wr(d, `${RUN}/amendments/002.md`, '# amendment\n');
  approveAsUser(d, 'plan', 'approve plan');
  refused(core(d, ['refreeze', 'LC', '002.md'], f), 'a new version', /nothing was downloaded \(A495\)/);
  assert.equal(f.calls.length, 1);
});

test('AC-1: the project file in scope, or the inherited file above it, gives the target; a value that is not a plain target never reaches the throwaway project', () => {
  for (const [file, text, want] of /** @type {Array<[string, string, string]>} */ ([
    ['src/App.csproj', '<Project><PropertyGroup><TargetFrameworks>net8.0;netstandard2.0;$(Evil);net8.0"/></TargetFrameworks></PropertyGroup></Project>', 'net8.0;netstandard2.0'],
    ['Directory.Build.props', '<Project><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>', 'net9.0'],
  ])) {
    const f = fake(); const d = plan(OK, { cls: 'STANDARD' });
    wr(d, file, text);
    if (file === 'src/App.csproj') wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('src/App.csproj\n    new: true', 'src/App.csproj'));
    if (rv(d, 'execution', 'autonomy') !== 'autonomous') approveAsUser(d, 'plan', 'approve plan');
    approveAsUser(d, 'scope', 'approve scope');
    accepted(freeze(d, f), file);
    assert.match(f.calls[0].text, new RegExp(`<TargetFrameworks>${want}</TargetFrameworks>`));
  }
});

test('AC-2: a reported vulnerability stops the freeze, spends the approval and is in the next question; only a NEW approval goes on, without a second download', () => {
  const f = fake({ out: VULN + VULN }); const d = plan(OK);
  both(d);
  const r = freeze(d, f);
  refused(r, 'a vulnerability', /reported known vulnerabilities or an incomplete check: NU1903:Deep\.Transitive:1\.0\.1:high:GHSA-aaaa-bbbb-cccc\. The plan is not frozen/);
  assert.match(r.text, /Approve scope for LC\?[\s\S]*KNOWN VULNERABILITIES or an incomplete check: NU1903:Deep\.Transitive/);
  assert.equal(frozenNow(d), false);
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'IMPLEMENT before the answer');
  refused(freeze(d, f), 'the spent approval', /nothing was downloaded/);
  refused(A(d, ['approve', 'LC', 'scope']), 'the old message does not answer the new question');
  assert.equal(f.calls.length, 1);
  say(d, 'approve scope'); accepted(A(d, ['approve', 'LC', 'scope']), 'the new approval');
  accepted(freeze(d, f), 'accepted by the user');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(rows(d).map((x) => x.replace(/^set=\S+ | after=\d+/g, '')), [`status=attention found=${FOUND}`, `status=accepted found=${FOUND}`]);
});

test('AC-2: another version after the finding is a new plan: approved again, restored again', () => {
  const f = fake({ out: VULN }, {}); const d = plan(OK);
  both(d); refused(freeze(d, f), 'a vulnerability');
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('Contoso.Core@1.2.3', 'Contoso.Core@1.3.0'));
  refused(freeze(d, f), 'the changed plan', /plan approval and the scope approval/);
  assert.equal(f.calls.length, 1);
  both(d); accepted(freeze(d, f), 'the changed plan, approved');
  assert.match(f.calls[1].text, /Include="Contoso\.Core" Version="\[1\.3\.0\]"/);
});

test('a failed restore is no silent pass: asked again, tried once more under the new approval, and only the same failure again goes on, with a warning', () => {
  const no = { status: 1, out: 'restore.csproj : error NU1301: Unable to load the service index for source https://user:SECRET@feed.invalid/index.json\n' };
  const f = fake(no); const d = plan(OK);
  both(d);
  const r = freeze(d, f);
  refused(r, 'no network', /the dependency restore failed: NU1301\. The plan is not frozen/);
  assert.ok(!r.text.includes('SECRET'), 'the raw output of the program is not printed');
  approveAsUser(d, 'scope', 'approve scope');
  assert.match(accepted(freeze(d, f), 'the same failure again').text, /warning: the dependency restore failed again \(NU1301\)/);
  assert.equal(f.calls.length, 2);
  // another result on the second try is a new question
  for (const [first, second, word] of /** @type {Array<[Answer, Answer, RegExp]>} */ ([[{ started: false }, no, /program-not-available[\s\S]*NU1301/], [{ timedOut: true }, { out: VULN }, /timeout[\s\S]*NU1903/]])) {
    const g = fake(first, second); const e = plan(OK);
    both(e); const a = freeze(e, g); refused(a, 'first');
    approveAsUser(e, 'scope', 'approve scope');
    const b = freeze(e, g); refused(b, 'second');
    assert.match(a.text + b.text, word); assert.equal(frozenNow(e), false);
  }
});

test('AC-3: a name or a version outside the strict grammar never reaches a command, approved or not', () => {
  const f = fake(); const d = plan(OK); const good = rd(d, `${RUN}/PLAN.md`);
  for (const bad of ['Contoso.Core', 'Contoso.Core@latest', 'Contoso.Core@1.*', 'Contoso.Core@[1.0.0,2.0.0)', 'Contoso.Core@1.2.3"/><Exec', '--source=https://evil.invalid@1.2.3', 'https://evil.invalid/x@1.2.3', '../x@1.2.3', 'a;b@1.2.3', '$(Evil)@1.2.3', 'Contoso.Çore@1.2.3', `${'a'.repeat(101)}@1.2.3`]) {
    wr(d, `${RUN}/PLAN.md`, good.replace(OK, () => `- ${bad} — AC-1`));
    if (/Exec|--source/.test(bad)) both(d);   // the grammar holds with the user's approval of that very text too
    refused(freeze(d, f), bad, /is not <package>@<exact version> of dotnet/);
  }
  wr(d, `${RUN}/PLAN.md`, good.replace(OK, '- A.B@1.0.0 — AC-1\n- a.b@2.0.0 — AC-1'));
  refused(freeze(d, f), 'two versions', /in two versions/);
  assert.equal(f.calls.length, 0);
});

test('AC-4: an ecosystem without a restore definition, two ecosystems, or no manifest in scope is reported UNSUPPORTED in the question, at the freeze and in the ledger; nothing runs', () => {
  for (const [paths, why, eco] of /** @type {Array<[string, RegExp, string]>} */ ([
    ['package.json', /the ecosystem npm has no restore definition/, 'npm'],
    ['package.json src/App.csproj', /more than one ecosystem \(dotnet, npm\)/, 'dotnet+npm'],
    ['src/a.js', /names no dependency manifest/, '-'],
  ])) {
    const f = fake(); const d = plan('- left-pad@1.3.0 — AC-1', { paths });
    const q = must(d, ['request-approval', 'LC', 'plan']).out;
    assert.match(q, /dependency restore UNSUPPORTED/); assert.match(q, why);
    say(d, 'approve plan'); must(d, ['approve', 'LC', 'plan']);
    const r = accepted(freeze(d, f), paths);
    assert.match(r.text, /warning: dependency restore UNSUPPORTED/); assert.match(r.text, why);
    assert.deepEqual(rows(d), [`status=unsupported eco=${eco}`]);
    assert.equal(f.calls.length, 0);
  }
  const f = fake(); const d = plan('none');
  approveAsUser(d, 'plan', 'approve plan');
  assert.ok(!accepted(freeze(d, f), 'none').text.includes('UNSUPPORTED'));
  assert.deepEqual(rows(d), []);
});

test('a batch covers the plan approval, never the download: the scope request stays open, which parks the task', () => {
  const d = plan(OK);
  must(d, ['request-approval', 'LC', 'plan', 'scope']);
  refused(A(d, ['batch-cover', 'LC', 'scope']), 'batch-cover scope', /not covered by the batch approval/);
  assert.deepEqual(readdirSync(path.join(d, RUN, 'approvals')).filter((n) => /^\d{3}-scope/.test(n)), []);
});

test('the restore data: valid as shipped; a definition with an unknown key, an unanchored grammar or no {file} is refused', () => {
  const data = () => structuredClone(loadEcosystems());
  assert.deepEqual(validate(data()), []);
  assert.deepEqual([...new Set(flatten(data()).filter((r) => r[1].startsWith('restore.')).map((r) => r[0]))], ['dotnet']);
  for (const [edit, why] of /** @type {Array<[(r: any) => void, RegExp]>} */ ([
    [(r) => { r.shell = 'x'; }, /restore needs exactly/], [(r) => { r.package_name = '/[a-z]+/'; }, /must be anchored/], [(r) => { r.args = ['restore']; }, /one \{file\}/],
    [(r) => { r.program = 'a b'; }, /plain names/], [(r) => { r.vulnerable = '/(a+)+/'; }, /can backtrack/],
  ])) {
    const x = data(); edit(x.ecosystems.find((/** @type {any} */ e) => e.restore).restore);
    assert.match(validate(x).join('\n'), why);
  }
});
