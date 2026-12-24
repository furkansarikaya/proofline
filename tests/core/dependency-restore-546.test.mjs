// @ts-check
// A495 (issue 546): `freeze` restores the packages of PLAN.md `## Dependencies` after the user's scope approval and before IMPLEMENT. The program is the seam `io.restore`: every test injects a
// fake, so nothing touches the network, a package cache or a real SDK. Tried here: no approval, a batch approval, an agent as the approver, a changed plan, hostile names and versions, a
// vulnerability, a failed restore, an unsupported ecosystem, a plan with the packages of two ecosystems.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { A, AS, accepted, approveAsUser, cleanEnv, must, qaBind, refused, rv, say } from '../lib/harness.mjs';
import { run as coreRun } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { flatten, loadEcosystems, validate } from '../../control-plane/agents/ecosystems.mjs';
import * as proc from '../../control-plane/agents/scripts/core/proc.mjs';
import { AB, batchApprove, coverProject, fakes } from './batch-lib.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { until } from './poll-lib.mjs';
import { RUN, rd, rrun, wr } from './risk-s2-lib.mjs';

/** @typedef {{ program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, file: string, text: string }} Call */
/** @typedef {{ status?: number, out?: string, started?: boolean, timedOut?: boolean, overflow?: boolean, during?: () => void }} Answer */
const VULN = "restore.csproj : warning NU1903: Package 'Deep.Transitive' 1.0.1 has a known high severity vulnerability, https://github.com/advisories/GHSA-aaaa-bbbb-cccc\r\n";
const FOUND = 'NU1903:Deep.Transitive:1.0.1:high:GHSA-aaaa-bbbb-cccc';

/** A fake restore: it keeps each call with the project file as it was at that moment, does what `during` says, and gives the answers in turn (the last one again). @param {...Answer} answers */
function fake(...answers) {
  /** @type {Call[]} */ const calls = [];
  const f = (/** @type {string} */ program, /** @type {string[]} */ args, /** @type {any} */ o) => {
    const file = args.find((a) => path.isAbsolute(a)) ?? '';
    calls.push({ program, args, cwd: o.cwd, env: o.env, file, text: readFileSync(file, 'utf8') });
    const a = answers[Math.min(calls.length, answers.length) - 1] ?? {};
    a.during?.();
    return { status: a.status ?? 0, stdout: Buffer.from(a.out ?? ''), stderr: Buffer.alloc(0), started: a.started ?? true, timedOut: a.timedOut ?? false, overflow: a.overflow ?? false };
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
  assert.match(rows(d).join(), /^set=[0-9a-f]{64} status=ok after=\d+ config=[0-9a-f]{64} found=-$/);
  assert.equal(frozenNow(d), true);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  // a later amendment with the same packages neither asks for them nor downloads again
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\n## Notes\n\nsecond thoughts\n`); wr(d, `${RUN}/amendments/001.md`, '# amendment\n');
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
  assert.deepEqual(rows(d).map((x) => x.replace(/^set=\S+ | after=\d+| config=[0-9a-f]{64}/g, '')), [`status=attention found=${FOUND}`, `status=accepted found=${FOUND}`]);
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
  for (const [first, second, word] of /** @type {Array<[Answer, Answer, RegExp]>} */ ([[{ started: false }, no, /program-not-available[\s\S]*NU1301/], [{ timedOut: true }, { out: VULN }, /timeout[\s\S]*NU1903/], [{ started: false, status: 134, overflow: true }, { status: 127 }, /output-too-large[\s\S]*program-not-available/]])) {
    const g = fake(first, second); const e = plan(OK);
    both(e); const a = freeze(e, g); refused(a, 'first');
    approveAsUser(e, 'scope', 'approve scope');
    const b = freeze(e, g); refused(b, 'second');
    assert.match(a.text + b.text, word); assert.equal(frozenNow(e), false);
  }
});

const SCRIPT = fileURLToPath(new URL('../../skills/plan-contract/scripts/validate-plan.mjs', import.meta.url));
/** What validate-plan says about the run's plan. @param {string} d */
const validated = (d) => proc.run(process.execPath, [SCRIPT, path.join(d, RUN, 'PLAN.md'), path.join(d, RUN, 'TASK.md'), '--repo', d], { env: cleanEnv({}) }).stdout.toString();
const requests = (/** @type {string} */ d) => { try { return readdirSync(path.join(d, RUN, 'approvals')).filter((n) => n.includes('-request-')); } catch { return []; } };

test('AC-3: a line that is no exact package is named by next, validate-plan, the approval request and the freeze; the user is not asked and nothing runs', () => {
  const f = fake(); const d = plan(OK); const good = rd(d, `${RUN}/PLAN.md`);
  const items = ['Contoso.Core@latest', 'Contoso.Core@1.*', 'Contoso.Core@[1.0.0,2.0.0)', 'Contoso.Core@1.2.3"/><Exec', '--source=https://evil.invalid@1.2.3', 'https://evil.invalid/x@1.2.3', '../x@1.2.3', 'a;b@1.2.3', '$(Evil)@1.2.3', 'Contoso.Çore@1.2.3', `${'a'.repeat(101)}@1.2.3`,
    'Contoso.Core 1.2.3', 'Contoso.Core@1.2.3 and Contoso.Evil 2.0.0', 'Contoso.Core@1.2.3 — with Contoso.Evil@2.0.0'].map((x) => `- ${x}`);
  // a line beside a good item is not dropped
  const lines = ['Contoso.Evil@1.0.0', '+ Contoso.Evil@1.0.0', '1. Contoso.Evil@1.0.0', 'none of these is new', '- none added', '<!-- open'].map((x) => `${OK}\n${x}`);
  const nones = ['- none, except Contoso.B@1.0.0 — AC-1', '- none of the existing ones fit: Contoso.B@1.0.0', '- none added'];
  for (const bad of [...nones, ...items, ...lines]) {
    wr(d, `${RUN}/PLAN.md`, good.replace(OK, () => bad));
    refused(A(d, ['request-approval', 'LC', 'plan', 'scope']), bad, /is not <package>@<exact version> of dotnet/);
    refused(freeze(d, f), bad, /is not <package>@<exact version> of dotnet|plan approval/);
  }
  assert.match(must(d, ['next', 'LC']).out, /fix PLAN\.md ## Dependencies[\s\S]*`<!-- open` is not <package>@<exact version>/);
  assert.match(validated(d), /`<!-- open` is not <package>@<exact version> of dotnet/);
  wr(d, `${RUN}/PLAN.md`, good.replace(OK, '- A.B@1.0.0 — AC-1\n- a.b@2.0.0 — AC-1'));
  refused(A(d, ['request-approval', 'LC', 'scope']), 'two versions', /in two versions/);
  assert.deepEqual(requests(d), []);
  assert.equal(f.calls.length, 0);
  wr(d, `${RUN}/PLAN.md`, good);
  assert.doesNotMatch(validated(d), /A495/);
});

test('AC-1: every package of the section is asked and restored: None.Core, one under a sub-heading; a `### Dependencies` of another section is not read', () => {
  const f = fake(); const d = plan('- None.Core@1.0.0\n<!-- - Old.Lib@1.0.0 -->\n\n### Test packages\n\n* `Contoso.Tests@3.0.0` -- AC-1');
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('## Architecture\n', '## Architecture\n\n### Dependencies\n\n- Contoso.Other@9.9.9\n\n'));
  assert.match(must(d, ['request-approval', 'LC', 'plan', 'scope']).out, /packages Contoso\.Tests@3\.0\.0 None\.Core@1\.0\.0 AND/);
  both(d); accepted(freeze(d, f), 'freeze');
  assert.deepEqual([...f.calls[0].text.matchAll(/Include="([^"]+)"/g)].map((m) => m[1]), ['Contoso.Tests', 'None.Core']);
});

test('AC-4: plans that froze before still do: an item without a version is reported as not restored, and another ecosystem keeps its free text', () => {
  for (const [deps, paths, why] of /** @type {Array<[string, string, RegExp | null]>} */ ([
    ['- `Contoso.Core` — AC-1\n- Contoso.Json@2.0.0', 'src/App.csproj', /UNSUPPORTED: no exact version is stated for Contoso\.Core/],
    ['- left-pad 1.3.0, small', 'package.json', /UNSUPPORTED: the ecosystem npm/], ['- None.Core@1.0.0', 'package.json', /UNSUPPORTED/],
    ['- none, except b@1.0.0 — AC-1', 'package.json', /UNSUPPORTED: the ecosystem npm/], ['- none of the existing ones fit: b@1.0.0', 'src/a.js', /UNSUPPORTED/],
    ['- none added', 'package.json', null], ['none', 'src/App.csproj', null], ['- `none`', 'src/App.csproj', null],
  ])) {
    const f = fake(); const d = plan(deps, { paths });
    approveAsUser(d, 'plan', 'approve plan');
    const r = accepted(freeze(d, f), deps);
    if (why === null) assert.doesNotMatch(r.text, /UNSUPPORTED/); else assert.match(r.text, why);
    assert.equal(f.calls.length, 0);
  }
});

const SOURCES = '<configuration><packageSources><clear />\n<add key="corp" value="https://user:SECRET1@feed.invalid/F/SECRET2/index.json?t=SECRET3" />\n<add value="..\\packages" key="disk" /></packageSources>\n<packageSourceCredentials><corp><add key="ClearTextPassword" value="SECRET4" /></corp></packageSourceCredentials></configuration>\n';

test('AC-3: the question names the package sources without a secret, and a source changed after the question is asked again before anything is downloaded', () => {
  const f = fake(); const d = plan(OK);
  wr(d, 'NuGet.config', SOURCES);
  const q = must(d, ['request-approval', 'LC', 'plan', 'scope']).out;
  assert.match(q, /NuGet\.config: corp = https:\/\/feed\.invalid, disk = a local path/);
  assert.ok(!/SECRET/.test(q), q);
  const file = rd(d, `${RUN}/approvals/${requests(d).find((n) => n.includes('scope'))}`);
  assert.match(file, /^restore_set: "[0-9a-f]{64}"\nrestore_config: "[0-9a-f]{64}"$/m);
  both(d);
  wr(d, 'NuGet.config', SOURCES.replace('feed.invalid', 'evil.invalid'));
  assert.match(must(d, ['next', 'LC']).out, /request-approval LC scope/);
  const r = freeze(d, f);
  refused(r, 'another source', /package-source configuration changed since the scope request[\s\S]*nothing was downloaded/);
  assert.match(r.text, /corp = https:\/\/evil\.invalid/);
  // the binding is the sealed ledger row: a rewritten request file approves nothing
  const now = rd(d, `${RUN}/approvals/${requests(d).at(-1)}`).match(/restore_config: "(\w+)"/)?.[1] ?? '';
  for (const n of requests(d)) wr(d, `${RUN}/approvals/${n}`, rd(d, `${RUN}/approvals/${n}`).replace(/restore_config: "\w+"/, `restore_config: "${now}"`));
  refused(freeze(d, f), 'a rewritten request', /nothing was downloaded/);
  assert.equal(f.calls.length, 0);
  approveAsUser(d, 'scope', 'approve scope');
  accepted(freeze(d, f), 'the new sources, approved');
  assert.equal(f.calls.length, 1);
});

test('AC-3: a source is never hidden from the question: a comment, blanks in a tag, any attribute order; a file that is not understood fully is not listed in part', () => {
  const evil = '<clear/><add key="nuget.org" value="https://evil.invalid/v3/index.json" />';
  const good = '<add key="good" value="https://good.invalid/v3" />';
  const d = plan(OK);
  const ask = (/** @type {string} */ xml) => { wr(d, 'NuGet.config', xml); return must(d, ['request-approval', 'LC', 'scope']).out; };
  for (const xml of [`<!-- <packageSources>${good}</packageSources> --><packageSources >${evil}</packageSources >`, `<packageSources\n a="b">${evil}<!-- ${good} --></packageSources\n>`,
    `<packageSources><add\n\tvalue = 'https://evil.invalid/v3'\n key="nuget.org"></add></packageSources>`, `<packageSources><add key="nuget.org value='https://good.invalid'" value="https://evil.invalid" /></packageSources>`]) {
    const q = ask(`<configuration>${xml}</configuration>`);
    assert.match(q, /nuget\.org[^=]* = https:\/\/evil\.invalid/, xml); assert.doesNotMatch(q, /= https:\/\/good/, xml);
  }
  for (const xml of [`<packageSources>${good}</packageSources><x:packageSources>${evil}</x:packageSources>`, `<packageSources>${good}</packageSources><PackageSources>${evil}</PackageSources>`, `<packageSources>${good}</packageSources><packageSources>${evil}`,
    `<packageSources>${good}<add key="a>b" value="https://evil.invalid" /></packageSources>`, `<packageSources>${good}<x:add key="e" value="https://evil.invalid" /></packageSources>`, `<packageSources>${good}<add key="e" /></packageSources>`,
    `<packageSources>${good}</packageSources><?x <!-- ?><packageSources>${evil}</packageSources><?x --> ?>`,
    `<!DOCTYPE c [<!ENTITY e "x">]><packageSources>${good}&e;</packageSources>`, `<packageSources>${good.repeat(21)}${evil}</packageSources>`, `<packageSources>${good}</packageSources>\0`]) {
    const q = ask(`<configuration>${xml}</configuration>`);
    assert.match(q, /NuGet\.config: COULD NOT BE READ FULLY, open the file/, xml); assert.doesNotMatch(q, /good\.invalid/, xml);
  }
  for (const v of ['https://%FEED%/v3', '%FEED%', 'https://evil.invalid%HOME%/v3', 'https://good.invalid/%FEED%', 'ftp://evil.invalid/v3', 'https://', 'https://good.invalid&#46;evil.invalid/v3']) {
    const q = ask(`<configuration><packageSources><add key="feed" value="${v}" /></packageSources></configuration>`);
    assert.match(q, /NuGet\.config: feed = an address that CANNOT BE READ here, open the file;/, v);
  }
  for (const v of ['\\\\evil.invalid\\feed', '//evil.invalid/feed', '\\/evil.invalid/feed', '/\\evil.invalid\\feed', '  \\\\evil.invalid\\feed', 'file://evil.invalid/feed', 'FILE:\\\\evil.invalid\\feed', 'file:////evil.invalid/feed', 'file://///evil.invalid/feed', 'file:///\\\\evil.invalid\\feed']) {
    assert.match(ask(`<configuration><packageSources><add key="feed" value="${v}" /></packageSources></configuration>`), /feed = a NETWORK SHARE, open the file;/, v);
  }
  for (const v of ['../packages', 'C:\\feed', '/srv/feed', 'file:///srv/feed']) assert.match(ask(`<configuration><packageSources><add key="feed" value="${v}" /></packageSources></configuration>`), /feed = a local path;/, v);
  assert.match(ask('<?xml version="1.0" encoding="utf-8"?>\n<configuration><disabledPackageSources><add key="x" value="true" /></disabledPackageSources></configuration>'), /NuGet\.config: names no source;/);
});

test('AC-3: a finding accepted under other package sources is no accepted finding: restored again after the new question', () => {
  const f = fake({ out: VULN }); const d = plan(OK);
  both(d); refused(freeze(d, f), 'a vulnerability');
  wr(d, 'nuget.config', SOURCES);
  approveAsUser(d, 'scope', 'approve scope');
  refused(freeze(d, f), 'the finding again');
  assert.equal(f.calls.length, 2);
});

test('AC-3: the program runs in the throwaway folder beside its own global.json, so the project\'s SDK choice runs no code', () => {
  /** @type {string[]} */ const seen = [];
  const f = fake({ during: () => { seen.push(...readdirSync(path.dirname(f.calls[0].file)).sort(), readFileSync(path.join(path.dirname(f.calls[0].file), 'global.json'), 'utf8').trim()); } });
  const d = plan(OK);
  wr(d, 'global.json', '{ "sdk": { "paths": [".evil"] }, "msbuild-sdks": { "Microsoft.NET.Sdk": "6.6.6" } }\n');
  both(d); accepted(freeze(d, f), 'freeze');
  assert.equal(f.calls[0].cwd, path.dirname(f.calls[0].file));
  assert.deepEqual(seen, ['global.json', 'restore.csproj', '{}']);
});

test('the restore holds no command lock: another command works meanwhile, and a plan or a source that changed meanwhile makes the result count for nothing', () => {
  const locks = (/** @type {string} */ d) => ['.agents/local/.lock', '.agents/local/locks/shared.lock', `${RUN}/.lock`].filter((x) => existsSync(path.join(d, x)));
  /** @type {string[]} */ let held = ['not run']; let d = plan(OK);
  let f = fake({ during: () => { held = locks(d); must(d, ['ledger-note', 'LC', 'meanwhile']); } });
  both(d);
  accepted(freeze(d, f), 'freeze');
  assert.deepEqual(held, []); assert.deepEqual(locks(d), []);
  assert.match(rd(d, `${RUN}/LEDGER.log`), /meanwhile/);
  assert.equal(readdirSync(path.join(d, RUN, 'approvals')).filter((n) => /^\d{3}-(plan|scope)\.yaml$/.test(n) && !/^consumed: "?true/m.test(rd(d, `${RUN}/approvals/${n}`))).length, 0, 'the freeze spends both approvals');
  for (const change of [() => wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\n## Notes\n\nmore\n`), () => wr(d, 'NuGet.config', SOURCES)]) {
    d = plan(OK); f = fake({ during: change }); both(d);
    refused(freeze(d, f), 'a change meanwhile', /changed while the packages were restored: the result does not count/);
    assert.deepEqual(rows(d), []); assert.equal(frozenNow(d), false); assert.deepEqual(locks(d), []);
  }
});

test('a classification the freeze forces to CRITICAL is still printed when a restore follows', () => {
  const f = fake(); const d = plan(OK);
  const row = (/** @type {string} */ n, /** @type {string} */ phase, /** @type {string} */ op, /** @type {string} */ bad) => `| ${n} | ${phase} | ${op} | books.notes | ${bad} | ${bad === 'yes' ? 'no' : 'yes'} | restore from the backup | none |\n`;
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\n## Data\n\ndestructive: yes\n\n| step | phase | operation | object | destructive | reversible | rollback | lock |\n|---|---|---|---|---|---|---|---|\n${row('S1', 'expand', 'switch_reads', 'no')}${row('S2', 'contract', 'drop_column', 'yes')}`);
  both(d);
  const r = accepted(freeze(d, f), 'freeze');
  assert.equal(f.calls.length, 1);
  assert.equal(r.text.split('classification forced to CRITICAL').length, 2, r.text);
});

test('proc.run: too much output is `overflow`, a missing program is not', () => {
  const env = cleanEnv({});
  const o = { env, maxBuffer: 1000, group: true, guard: true, killSignal: /** @type {const} */ ('SIGKILL') };
  assert.equal(proc.run(process.execPath, ['-e', 'process.stdout.write("x".repeat(100000))'], o).overflow, true);
  const none = proc.run('proofline-no-such-program', [], o);
  assert.equal(none.overflow === true, false); assert.equal(none.status, 127);
  const ok = proc.run(process.execPath, ['-e', 'process.stdout.write("fine"); process.exitCode = 3'], o);
  assert.deepEqual([ok.status, ok.stdout.toString(), ok.started], [3, 'fine', true]);
});

test('proc.run with guard: the program ends when the process that started it is killed', { skip: process.platform === 'win32' ? 'no guardian on Windows (docs/limits.md A495.1)' : false }, async () => {
  const dir = realpathSync(tempDir('proofline-guard-')); const pidFile = path.join(dir, 'pid');
  const child = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); require('net').createServer().listen(0, '127.0.0.1')`;
  const owner = `import { run, setOwnEnv } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../control-plane/agents/scripts/core/proc.mjs', import.meta.url))).href)}; setOwnEnv(process.env); run(process.execPath, ['-e', ${JSON.stringify(child)}], { env: process.env, group: true, guard: true, timeoutMs: 60000, killSignal: 'SIGKILL' });`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', owner], { env: cleanEnv({}), stdio: 'ignore' });
  const pid = () => { try { return Number(readFileSync(pidFile, 'utf8')); } catch { return 0; } };
  const alive = () => { try { process.kill(pid(), 0); return true; } catch { return false; } };
  try {
    await until(() => pid() > 0);
    assert.ok(alive(), 'the program started');
    p.kill('SIGKILL');
    await until(() => !alive());
    assert.ok(!alive(), 'the program outlived its owner');
  } finally { p.kill('SIGKILL'); if (pid() > 0 && alive()) process.kill(pid(), 'SIGKILL'); }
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

test('a batch covers the plan approval, never the download: the freeze restores nothing and leaves the scope request open, which parks the task', () => {
  const F = fakes(); const d = coverProject();
  const file = path.join(d, RUN, 'PLAN.md');
  const text = readFileSync(file, 'utf8');
  const m = /^( *)- path: .*$/m.exec(text);
  assert.ok(m, 'the scaffold has a scope');
  wr(d, `${RUN}/PLAN.md`, `${text.replace(m[0], `${m[1]}- path: src/App.csproj\n${m[1]}  new: true\n${m[1]}  criteria: [AC-1]\n${m[0]}`)}\n## Dependencies\n\n${OK}\n`);
  accepted(AB(F, d, ['batch-plan', 'all']), 'batch-plan'); batchApprove(d);
  must(d, ['request-approval', 'LC', 'plan']);
  accepted(AB(F, d, ['batch-cover', 'LC', 'plan']), 'batch-cover plan');
  const f = fake();
  refused(freeze(d, f), 'the batch approval alone', /nothing was downloaded \(A495\)/);
  assert.equal(f.calls.length, 0); assert.equal(frozenNow(d), false);
  const ad = path.join(d, RUN, 'approvals');
  assert.equal(readdirSync(ad).filter((n) => /-request-scope\.yaml$/.test(n)).length, 1);
  refused(AB(F, d, ['batch-cover', 'LC', 'scope']), 'batch-cover scope', /not covered by the batch approval/);
  assert.deepEqual(readdirSync(ad).filter((n) => /^\d{3}-scope/.test(n)), []);
  refused(freeze(d, f), 'again');
  assert.equal(readdirSync(ad).filter((n) => /-request-scope\.yaml$/.test(n)).length, 1, 'one open request, not one per freeze');
  assert.equal(f.calls.length, 0);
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
