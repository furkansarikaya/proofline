// @ts-check
// A495/A499: `freeze` restores the packages of PLAN.md `## Dependencies` after the user's approval and before IMPLEMENT. The program is the seam `io.restore`: every test injects a
// fake, so nothing touches the network, a package cache or a real SDK. Tried here: no approval, a batch approval, an agent as the approver, a changed plan, hostile names and versions, a
// vulnerability, a failed restore, an unsupported ecosystem, a plan with the packages of two ecosystems.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { A, AS, accepted, cleanEnv, must, refused, say } from '../lib/harness.mjs';
import { flatten, loadEcosystems, validate } from '../../control-plane/agents/ecosystems.mjs';
import * as proc from '../../control-plane/agents/scripts/core/proc.mjs';
import { AB, batchApprove, coverProject, fakes } from './batch-lib.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { once } from 'node:events';
import { RUN, rd, wr } from './risk-s2-lib.mjs';

import { approve, ask, core, fake, FOUND, freeze, frozenNow, OK, plan, rows, VULN } from './dependency-restore-lib.mjs';

test('AC-3: a supervised download requires the user’s bound plan approval', () => {
  const f = fake(); const d = plan(OK);
  refused(freeze(d, f), 'no approval', /your plan approval/);
  const q = ask(d, 'plan').out;
  assert.match(q, /approving also DOWNLOADS the dotnet packages Contoso\.Core@1\.2\.3 Contoso\.Json@2\.0\.0-rc\.1 AND EVERY PACKAGE THEY DEPEND ON/);
  refused(A(d, ['approve', 'LC', 'plan']), 'an approval without a message of the user');
  refused(AS(d, 'implementer', ['approve', 'LC', 'plan']), 'an approval by a role');
  const request = requests(d).at(-1);
  const bound = /^bound: "(\w+)"/m.exec(rd(d, `${RUN}/approvals/${request}`))?.[1];
  const forged = `${RUN}/approvals/009-plan.yaml`;
  wr(d, forged, `kind: "plan"\nbound: "${bound}"\nsource: "prompt_capture"\nanswered_by: "user"\nrequest: "${request}"\nconsumed: "false"\n`);
  refused(freeze(d, f), 'a planted approval file', /nothing was downloaded/);
  rmSync(path.join(d, forged));
  say(d, 'approve plan'); accepted(A(d, ['approve', 'LC', 'plan']), 'plan');
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('Contoso.Core@1.2.3', 'Contoso.Evil@1.2.3'));
  refused(freeze(d, f), 'the plan approval of the earlier plan', /nothing was downloaded/);
  assert.equal(f.calls.length, 0);
  assert.equal(frozenNow(d), false);
  assert.deepEqual(rows(d), []);
});

test('AC-1: after the approval the freeze restores exactly the named packages in a throwaway project outside the project tree, once, and only then can IMPLEMENT start', () => {
  const f = fake(); const d = plan(OK);
  assert.match(accepted(core(d, ['next', 'LC'], fake()), 'next').out, /request-approval LC plan/);
  approve(d);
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
  approve(d);
  accepted(core(d, ['refreeze', 'LC', '001.md'], f), 'refreeze');
  assert.equal(f.calls.length, 1);
  // an amendment with another package needs its own approval
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`).replace('Contoso.Core@1.2.3', 'Contoso.Core@1.2.4')}`); wr(d, `${RUN}/amendments/002.md`, '# amendment\n');
  refused(core(d, ['refreeze', 'LC', '002.md'], f), 'a new version', /nothing was downloaded \(A499\)/);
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
    const step = accepted(core(d, ['next', 'LC'], f), 'next').text;
    approve(d, step.includes('request-approval LC scope') ? 'scope' : 'plan');
    accepted(freeze(d, f), file);
    assert.match(f.calls[0].text, new RegExp(`<TargetFrameworks>${want}</TargetFrameworks>`));
  }
});

test('AC-2: a reported vulnerability stops the freeze, spends the approval and is in the next question; only a NEW approval goes on, without a second download', () => {
  const f = fake({ out: VULN + VULN }); const d = plan(OK);
  approve(d);
  const r = freeze(d, f);
  refused(r, 'a vulnerability', /reported known vulnerabilities or an incomplete check: NU1903:Deep\.Transitive:1\.0\.1:high:GHSA-aaaa-bbbb-cccc\. The plan is not frozen/);
  assert.match(r.text, /Approve plan for LC\?[\s\S]*KNOWN VULNERABILITIES or an incomplete check: NU1903:Deep\.Transitive/);
  assert.equal(frozenNow(d), false);
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'IMPLEMENT before the answer');
  refused(freeze(d, f), 'the spent approval', /nothing was downloaded/);
  refused(A(d, ['approve', 'LC', 'plan']), 'the old message does not answer the new question');
  assert.equal(f.calls.length, 1);
  say(d, 'approve plan'); accepted(A(d, ['approve', 'LC', 'plan']), 'the new approval');
  accepted(freeze(d, f), 'accepted by the user');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(rows(d).map((x) => x.replace(/^set=\S+ | after=\d+| config=[0-9a-f]{64}/g, '')), [`status=attention found=${FOUND}`, `status=accepted found=${FOUND}`]);
});

test('AC-2: another version after the finding is a new plan: approved again, restored again', () => {
  const f = fake({ out: VULN }, {}); const d = plan(OK);
  approve(d); refused(freeze(d, f), 'a vulnerability');
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('Contoso.Core@1.2.3', 'Contoso.Core@1.3.0'));
  refused(freeze(d, f), 'the changed plan', /your plan approval/);
  assert.equal(f.calls.length, 1);
  approve(d); accepted(freeze(d, f), 'the changed plan, approved');
  assert.match(f.calls[1].text, /Include="Contoso\.Core" Version="\[1\.3\.0\]"/);
});

test('a failed restore is no silent pass: asked again, tried once more under the new approval, and only the same failure again goes on, with a warning', () => {
  const no = { status: 1, out: 'restore.csproj : error NU1301: Unable to load the service index for source https://user:SECRET@feed.invalid/index.json\n' };
  const f = fake(no); const d = plan(OK);
  approve(d);
  const r = freeze(d, f);
  refused(r, 'no network', /the dependency restore failed: NU1301\. The plan is not frozen/);
  assert.ok(!r.text.includes('SECRET'), 'the raw output of the program is not printed');
  approve(d);
  assert.match(accepted(freeze(d, f), 'the same failure again').text, /warning: the dependency restore failed again \(NU1301\)/);
  assert.equal(f.calls.length, 2);
  // another result on the second try is a new question
  for (const [first, second, word] of /** @type {Array<[Answer, Answer, RegExp]>} */ ([[{ started: false }, no, /program-not-available[\s\S]*NU1301/], [{ timedOut: true }, { out: VULN }, /timeout[\s\S]*NU1903/], [{ started: false, status: 134, overflow: true }, { status: 127 }, /output-too-large[\s\S]*program-not-available/]])) {
    const g = fake(first, second); const e = plan(OK);
    approve(e); const a = freeze(e, g); refused(a, 'first');
    approve(e);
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
    refused(core(d, ['request-approval', 'LC', 'plan', 'scope'], f), bad, /is not <package>@<exact version> of dotnet/);
    refused(freeze(d, f), bad, /is not <package>@<exact version> of dotnet|plan approval/);
  }
  assert.match(accepted(core(d, ['next', 'LC'], f), 'next').out, /fix PLAN\.md ## Dependencies[\s\S]*`<!-- open` is not <package>@<exact version>/);
  assert.match(validated(d), /`<!-- open` is not <package>@<exact version> of dotnet/);
  wr(d, `${RUN}/PLAN.md`, good.replace(OK, '- A.B@1.0.0 — AC-1\n- a.b@2.0.0 — AC-1'));
  refused(core(d, ['request-approval', 'LC', 'scope'], f), 'two versions', /in two versions/);
  assert.deepEqual(requests(d), []);
  assert.deepEqual(f.probes, []);
  assert.equal(f.calls.length, 0);
  wr(d, `${RUN}/PLAN.md`, good);
  assert.doesNotMatch(validated(d), /A495/);
});

test('AC-1: every package of the section is asked and restored: None.Core, one under a sub-heading; a `### Dependencies` of another section is not read', () => {
  const f = fake(); const d = plan('- None.Core@1.0.0\n<!-- - Old.Lib@1.0.0 -->\n\n### Test packages\n\n* `Contoso.Tests@3.0.0` -- AC-1');
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('## Architecture\n', '## Architecture\n\n### Dependencies\n\n- Contoso.Other@9.9.9\n\n'));
  assert.match(ask(d, 'plan').out, /packages Contoso\.Tests@3\.0\.0 None\.Core@1\.0\.0 AND/);
  approve(d); accepted(freeze(d, f), 'freeze');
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
    approve(d);
    const r = accepted(freeze(d, f), deps);
    if (why === null) assert.doesNotMatch(r.text, /UNSUPPORTED/); else assert.match(r.text, why);
    assert.equal(f.calls.length, 0);
  }
});

const SOURCES = '<configuration><packageSources><clear />\n<add key="corp" value="https://user:SECRET1@feed.invalid/F/SECRET2/index.json?t=SECRET3" />\n<add value="..\\packages" key="disk" /></packageSources>\n<packageSourceCredentials><corp><add key="ClearTextPassword" value="SECRET4" /></corp></packageSourceCredentials></configuration>\n';

test('AC-3: the question names the package sources without a secret, and a source changed after the question is asked again before anything is downloaded', () => {
  const f = fake(); const d = plan(OK);
  wr(d, 'NuGet.config', SOURCES);
  const q = ask(d, 'plan').out;
  assert.match(q, /NuGet\.config: corp = https:\/\/feed\.invalid, disk = a local path/);
  assert.ok(!/SECRET/.test(q), q);
  const file = rd(d, `${RUN}/approvals/${requests(d).find((n) => n.includes('plan'))}`);
  assert.match(file, /^restore_set: "[0-9a-f]{64}"\nrestore_config: "[0-9a-f]{64}"$/m);
  approve(d);
  wr(d, 'NuGet.config', SOURCES.replace('feed.invalid', 'evil.invalid'));
  assert.match(accepted(core(d, ['next', 'LC'], fake()), 'next').out, /request-approval LC plan/);
  const r = freeze(d, f);
  refused(r, 'another source', /package-source configuration changed since the request[\s\S]*nothing was downloaded/);
  assert.match(r.text, /corp = https:\/\/evil\.invalid/);
  // the binding is the sealed ledger row: a rewritten request file approves nothing
  const now = rd(d, `${RUN}/approvals/${requests(d).at(-1)}`).match(/restore_config: "(\w+)"/)?.[1] ?? '';
  for (const n of requests(d)) wr(d, `${RUN}/approvals/${n}`, rd(d, `${RUN}/approvals/${n}`).replace(/restore_config: "\w+"/, `restore_config: "${now}"`));
  refused(freeze(d, f), 'a rewritten request', /nothing was downloaded/);
  assert.equal(f.calls.length, 0);
  approve(d);
  accepted(freeze(d, f), 'the new sources, approved');
  assert.equal(f.calls.length, 1);
});

test('AC-3: a source is never hidden from the question: a comment, blanks in a tag, any attribute order; a file that is not understood fully is not listed in part', () => {
  const evil = '<clear/><add key="nuget.org" value="https://evil.invalid/v3/index.json" />';
  const good = '<add key="good" value="https://good.invalid/v3" />';
  const d = plan(OK);
  const sourceQuestion = (/** @type {string} */ xml) => { wr(d, 'NuGet.config', xml); return ask(d, 'plan').out; };
  for (const xml of [`<!-- <packageSources>${good}</packageSources> --><packageSources >${evil}</packageSources >`, `<packageSources\n a="b">${evil}<!-- ${good} --></packageSources\n>`,
    `<packageSources><add\n\tvalue = 'https://evil.invalid/v3'\n key="nuget.org"></add></packageSources>`, `<packageSources><add key="nuget.org value='https://good.invalid'" value="https://evil.invalid" /></packageSources>`]) {
    const q = sourceQuestion(`<configuration>${xml}</configuration>`);
    assert.match(q, /nuget\.org[^=]* = https:\/\/evil\.invalid/, xml); assert.doesNotMatch(q, /= https:\/\/good/, xml);
  }
  for (const xml of [`<packageSources>${good}</packageSources><x:packageSources>${evil}</x:packageSources>`, `<packageSources>${good}</packageSources><PackageSources>${evil}</PackageSources>`, `<packageSources>${good}</packageSources><packageSources>${evil}`,
    `<packageSources>${good}<add key="a>b" value="https://evil.invalid" /></packageSources>`, `<packageSources>${good}<x:add key="e" value="https://evil.invalid" /></packageSources>`, `<packageSources>${good}<add key="e" /></packageSources>`,
    `<packageSources>${good}</packageSources><?x <!-- ?><packageSources>${evil}</packageSources><?x --> ?>`,
    `<!DOCTYPE c [<!ENTITY e "x">]><packageSources>${good}&e;</packageSources>`, `<packageSources>${good.repeat(21)}${evil}</packageSources>`, `<packageSources>${good}</packageSources>\0`]) {
    const q = sourceQuestion(`<configuration>${xml}</configuration>`);
    assert.match(q, /NuGet\.config: COULD NOT BE READ FULLY, open the file/, xml); assert.doesNotMatch(q, /good\.invalid/, xml);
  }
  for (const v of ['https://%FEED%/v3', '%FEED%', 'https://evil.invalid%HOME%/v3', 'https://good.invalid/%FEED%', 'ftp://evil.invalid/v3', 'https://', 'https://good.invalid&#46;evil.invalid/v3']) {
    const q = sourceQuestion(`<configuration><packageSources><add key="feed" value="${v}" /></packageSources></configuration>`);
    assert.match(q, /NuGet\.config: feed = an address that CANNOT BE READ here, open the file/, v);
  }
  for (const v of ['\\\\evil.invalid\\feed', '//evil.invalid/feed', '\\/evil.invalid/feed', '/\\evil.invalid\\feed', '  \\\\evil.invalid\\feed', 'file://evil.invalid/feed', 'FILE:\\\\evil.invalid\\feed', 'file:////evil.invalid/feed', 'file://///evil.invalid/feed', 'file:///\\\\evil.invalid\\feed']) {
    assert.match(sourceQuestion(`<configuration><packageSources><add key="feed" value="${v}" /></packageSources></configuration>`), /feed = a NETWORK SHARE, open the file/, v);
  }
  for (const v of ['../packages', 'C:\\feed', '/srv/feed', 'file:///srv/feed']) assert.match(sourceQuestion(`<configuration><packageSources><add key="feed" value="${v}" /></packageSources></configuration>`), /feed = a local path/, v);
  assert.match(sourceQuestion('<?xml version="1.0" encoding="utf-8"?>\n<configuration><disabledPackageSources><add key="x" value="true" /></disabledPackageSources></configuration>'), /NuGet\.config: names no source/);
});

test('AC-3: a finding accepted under other package sources is no accepted finding: restored again after the new question', () => {
  const f = fake({ out: VULN }); const d = plan(OK);
  approve(d); refused(freeze(d, f), 'a vulnerability');
  wr(d, 'nuget.config', SOURCES);
  approve(d);
  refused(freeze(d, f), 'the finding again');
  assert.equal(f.calls.length, 2);
});

test('AC-3: the program runs in the throwaway folder beside its own global.json, so the project\'s SDK choice runs no code', () => {
  /** @type {string[]} */ const seen = [];
  const f = fake({ during: () => { seen.push(...readdirSync(path.dirname(f.calls[0].file)).sort(), readFileSync(path.join(path.dirname(f.calls[0].file), 'global.json'), 'utf8').trim()); } });
  const d = plan(OK);
  wr(d, 'global.json', '{ "sdk": { "paths": [".evil"] }, "msbuild-sdks": { "Microsoft.NET.Sdk": "6.6.6" } }\n');
  approve(d); accepted(freeze(d, f), 'freeze');
  assert.equal(f.calls[0].cwd, path.dirname(f.calls[0].file));
  assert.deepEqual(seen, ['global.json', 'restore.csproj', '{}']);
});

test('the restore holds no command lock: another command works meanwhile, and a plan or a source that changed meanwhile makes the result count for nothing', () => {
  const locks = (/** @type {string} */ d) => ['.agents/local/.lock', '.agents/local/locks/shared.lock', `${RUN}/.lock`].filter((x) => existsSync(path.join(d, x)));
  /** @type {string[]} */ let held = ['not run']; let d = plan(OK);
  let f = fake({ during: () => { held = locks(d); must(d, ['ledger-note', 'LC', 'meanwhile']); } });
  approve(d);
  accepted(freeze(d, f), 'freeze');
  assert.deepEqual(held, []); assert.deepEqual(locks(d), []);
  assert.match(rd(d, `${RUN}/LEDGER.log`), /meanwhile/);
  assert.equal(readdirSync(path.join(d, RUN, 'approvals')).filter((n) => /^\d{3}-(plan|scope)\.yaml$/.test(n) && !/^consumed: "?true/m.test(rd(d, `${RUN}/approvals/${n}`))).length, 0, 'the freeze spends both approvals');
  for (const change of [() => wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\n## Notes\n\nmore\n`), () => wr(d, 'NuGet.config', SOURCES)]) {
    d = plan(OK); f = fake({ during: change }); approve(d);
    refused(freeze(d, f), 'a change meanwhile', /changed while the packages were restored: the result does not count/);
    assert.deepEqual(rows(d), []); assert.equal(frozenNow(d), false); assert.deepEqual(locks(d), []);
  }
});

test('a classification the freeze forces to CRITICAL is still printed when a restore follows', () => {
  const f = fake(); const d = plan(OK);
  const row = (/** @type {string} */ n, /** @type {string} */ phase, /** @type {string} */ op, /** @type {string} */ bad) => `| ${n} | ${phase} | ${op} | books.notes | ${bad} | ${bad === 'yes' ? 'no' : 'yes'} | restore from the backup | none |\n`;
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\n## Data\n\ndestructive: yes\n\n| step | phase | operation | object | destructive | reversible | rollback | lock |\n|---|---|---|---|---|---|---|---|\n${row('S1', 'expand', 'switch_reads', 'no')}${row('S2', 'contract', 'drop_column', 'yes')}`);
  approve(d);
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

test('proc.run with guard: the program ends when the process that started it is killed', { timeout: 15000, skip: process.platform === 'win32' ? 'no guardian on Windows (docs/limits.md A495.1)' : false }, async () => {
  const dir = realpathSync(tempDir('proofline-guard-'));
  const fifo = path.join(dir, 'ready');
  const hold = path.join(dir, 'hold');
  assert.equal(proc.run('mkfifo', [fifo, hold], { env: cleanEnv({}) }).status, 0);
  const child = `const fs = require('node:fs'); const fd = fs.openSync(${JSON.stringify(fifo)}, 'w'); fs.writeSync(fd, String(process.pid)); fs.openSync(${JSON.stringify(hold)}, 'r');`;
  const owner = `import { run, setOwnEnv } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../control-plane/agents/scripts/core/proc.mjs', import.meta.url))).href)}; setOwnEnv(process.env); run(process.execPath, ['-e', ${JSON.stringify(child)}], { env: process.env, group: true, guard: true, timeoutMs: 60000, killSignal: 'SIGKILL' });`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', owner], { env: cleanEnv({}), stdio: 'ignore' });
  const exited = once(p, 'exit');
  const pipe = createReadStream(fifo);
  const ended = once(pipe, 'end');
  let pid = 0;
  let closed = false;
  try {
    const [message] = await once(pipe, 'data');
    pid = Number(message);
    assert.ok(pid > 0, 'the guarded program started and opened the pipe');
    p.kill('SIGKILL');
    await ended;
    closed = true;
    assert.deepEqual(await exited, [null, 'SIGKILL']);
  } finally {
    if (!closed && pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ } }
    p.kill('SIGKILL');
    pipe.destroy();
  }
});

test('AC-4: an ecosystem without a restore definition, two ecosystems, or no manifest in scope is reported UNSUPPORTED in the question, at the freeze and in the ledger; nothing runs', () => {
  for (const [paths, why, eco] of /** @type {Array<[string, RegExp, string]>} */ ([
    ['package.json', /the ecosystem npm has no restore definition/, 'npm'],
    ['package.json src/App.csproj', /more than one ecosystem \(dotnet, npm\)/, 'dotnet+npm'],
    ['src/a.js', /names no dependency manifest/, '-'],
  ])) {
    const f = fake(); const d = plan('- left-pad@1.3.0 — AC-1', { paths });
    const q = accepted(core(d, ['request-approval', 'LC', 'plan'], f), 'request').out;
    assert.match(q, /dependency restore UNSUPPORTED/); assert.match(q, why);
    say(d, 'approve plan'); must(d, ['approve', 'LC', 'plan']);
    const r = accepted(freeze(d, f), paths);
    assert.match(r.text, /warning: dependency restore UNSUPPORTED/); assert.match(r.text, why);
    assert.deepEqual(rows(d), [`status=unsupported eco=${eco}`]);
    assert.deepEqual(f.probes, []);
    assert.equal(f.calls.length, 0);
  }
  const f = fake(); const d = plan('none');
  approve(d);
  assert.ok(!accepted(freeze(d, f), 'none').text.includes('UNSUPPORTED'));
  assert.deepEqual(rows(d), []);
});

test('a batch summary without sources cannot cover a download, and scope is never covered', () => {
  const F = fakes(); const d = coverProject();
  const text = rd(d, `${RUN}/PLAN.md`);
  const m = /^( *)- path: .*$/m.exec(text);
  assert.ok(m, 'the scaffold has a scope');
  wr(d, `${RUN}/PLAN.md`, `${text.replace(m[0], `${m[1]}- path: src/App.csproj\n${m[1]}  new: true\n${m[1]}  criteria: [AC-1]\n${m[0]}`)}\n## Dependencies\n\n${OK}\n`);
  accepted(AB(F, d, ['batch-plan', 'all']), 'batch-plan'); batchApprove(d);
  const f = fake();
  ask(d, 'plan');
  refused(core(d, ['batch-cover', 'LC', 'plan'], f), 'plan without source approval', /needs individual approval/);
  refused(freeze(d, f), 'batch approval alone', /nothing was downloaded/);
  refused(AB(F, d, ['batch-cover', 'LC', 'scope']), 'batch-cover scope', /not covered by the batch approval/);
  assert.equal(requests(d).length, 1, 'one open request');
  assert.equal(f.calls.length, 0); assert.equal(frozenNow(d), false);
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

test('mixed advisory and restore errors require a retry and show both token sets', () => {
  const d = plan(OK);
  const f = fake({ status: 1, out: VULN.replace('warning', 'error') + 'error NU1101: missing package' });
  approve(d);
  refused(freeze(d, f), 'mixed failure', /restore failed: .*NU1101.*NU1903/);
  assert.match(rows(d).join(), /status=failed /);
  approve(d);
  assert.match(accepted(freeze(d, f), 'retry the failed restore').text, /restore failed again/);
  assert.equal(f.calls.length, 2);
});

test('an unchecked retry keeps the earlier advisory in the ledger and next approval question', () => {
  const d = plan(OK);
  const f = fake({ status: 1, out: VULN + 'error NU1101: missing package' }, { out: 'warning NU1900: no advisories' });
  approve(d);
  refused(freeze(d, f), 'initial mixed failure', /NU1101.*NU1903/);
  approve(d);
  const retry = freeze(d, f);
  refused(retry, 'audit unavailable on retry', /NU1900/);
  assert.match(retry.text, /KNOWN VULNERABILITIES[^\n]*NU1900[^\n]*NU1903/);
  assert.match(rows(d).at(-1) ?? '', /status=attention .*found=NU1900,NU1903/);
  assert.equal(frozenNow(d), false);
});

test('advisory-only errors still ask about the finding without retrying the restore', () => {
  const d = plan(OK);
  const f = fake({ status: 1, out: VULN.replace('warning', 'error') });
  approve(d);
  refused(freeze(d, f), 'advisory error', /reported known vulnerabilities/);
  approve(d);
  accepted(freeze(d, f), 'accept the advisory');
  assert.equal(f.calls.length, 1);
});

test('advisory and failure token lists disclose how many tokens are omitted', () => {
  for (const status of [0, 1]) {
    const d = plan(OK);
    const out = Array.from({ length: 22 }, (_, i) => VULN.replace('Deep.Transitive', `Package${i}`)).join('');
    const f = fake({ status, out: out + (status ? 'error NU1101: missing' : '') });
    approve(d);
    refused(freeze(d, f), 'bounded tokens', status ? /and-3-more/ : /and-2-more/);
  }
});

test('the Turkish plan question names the packages, transitive downloads and sources', () => {
  const d = plan(OK);
  wr(d, `${RUN}/TASK.md`, `Language: tr\n${rd(d, `${RUN}/TASK.md`)}`);
  wr(d, 'NuGet.config', SOURCES);
  const question = ask(d, 'plan').out;
  assert.match(question, /LC için plan onaylansın mı/);
  assert.match(question, /BÜTÜN PAKETLERİ.*İNDİRİR.*Contoso\.Core@1\.2\.3.*feed\.invalid/);
});
