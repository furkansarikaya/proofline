// @ts-check
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { answerLetter } from '../../control-plane/agents/scripts/core/batch.mjs';
import { accepted, must, project, refused, say } from '../lib/harness.mjs';
import { AB, batchApprove, bnew, coverProject, fakes, mktask, summaryOf } from './batch-lib.mjs';
import { approve, core, fake, freeze, frozenNow, OK, plan, result, rows, VULN } from './dependency-restore-lib.mjs';
import { RUN, rd, wr } from './risk-s2-lib.mjs';

const SOURCE = 'https://packages.example.test/v3/index.json';
const config = (source = SOURCE) => `<configuration><packageSources><clear /><add key="project" value="${source}" /></packageSources></configuration>`;
const BATCH = '.agents/local/batch';
const ASSETS = 'obj/project.assets.json';

/** @param {{ local?: boolean, partial?: boolean, probe?: Parameters<typeof result>[0], stage?: Parameters<typeof result>[0], packageSource?: string, version?: string, incomplete?: boolean, duringStage?: () => void, duringCache?: () => void }} [o] */
function restoreIO(o = {}) {
  /** @type {{ phase: string, args: string[], sources: string[], config: string }[]} */ const calls = [];
  return Object.assign((/** @type {string} */ program, /** @type {string[]} */ args, /** @type {import('../../control-plane/agents/scripts/core/proc.mjs').ProcOptions} */ opt) => {
    assert.equal(program, 'dotnet');
    assert.ok(opt.cwd);
    if (args[0] === '--version') {
      assert.equal(readFileSync(path.join(opt.cwd, 'global.json'), 'utf8').trim(), '{}');
      return result({ out: o.version ?? '11.0.100\n' });
    }
    const sources = args.flatMap((v, i) => v === '--source' ? [args[i + 1]] : []);
    const configFile = args.indexOf('--configfile');
    const stage = args.find((v) => v.startsWith('-p:RestorePackagesPath='))?.split('=').slice(1).join('=');
    const offline = args.includes('-p:NuGetAudit=false');
    const phase = stage !== undefined ? 'stage' : offline ? (path.basename(sources[0]) === 'stage' ? 'cache' : 'probe') : 'interactive';
    const text = configFile < 0 ? '' : readFileSync(args[configFile + 1], 'utf8');
    calls.push({ phase, args, sources, config: text });
    if (phase === 'probe') {
      assert.equal(sources.length, 1);
      assert.equal(path.basename(sources[0]), 'empty');
      assert.equal(opt.timeoutMs, 60000);
      assert.ok(existsSync(sources[0]));
      if (!o.partial) wr(opt.cwd, ASSETS, JSON.stringify({ packageFolders: { [path.join(opt.cwd, 'cache')]: {}, [path.join(opt.cwd, 'fallback')]: {} } }));
      return result(o.probe ?? (o.local ? {} : { status: 1, out: 'error NU1101: Deep.Transitive' }));
    }
    if (stage !== undefined && (!o.local || o.packageSource !== undefined)) {
      for (const [name, version] of [['contoso.core', '1.2.3'], ['deep.transitive', '1.0.1']]) {
        wr(stage, `${name}/${version}/.nupkg.metadata`, JSON.stringify({ source: o.packageSource ?? SOURCE }));
      }
    }
    if (phase === 'stage') {
      if (o.incomplete && stage) wr(stage, 'missing/1.0.0/partial', '');
      o.duringStage?.();
    }
    if (phase === 'cache') o.duringCache?.();
    return result(phase === 'stage' ? o.stage : {});
  }, { calls });
}

test('AC-1 and AC-5: a cache-only autonomous freeze needs no approval and checks advisories before IMPLEMENT', () => {
  const d = plan(OK, { cls: 'STANDARD', paths: 'src/App.csproj NuGet.config' });
  wr(d, 'NuGet.config', config());
  wr(d, `${RUN}/PLAN.md`, rd(d, `${RUN}/PLAN.md`).replace('NuGet.config\n    new: true', 'NuGet.config'));
  const f = restoreIO({ local: true });
  assert.match(accepted(core(d, ['next', 'LC'], f), 'next').text, /agent.sh freeze LC/);
  assert.match(accepted(freeze(d, f), 'cache hit').text, /no known vulnerability was reported/);
  assert.deepEqual(f.calls.map(({ phase }) => phase), ['probe', 'probe', 'stage']);
  const stage = f.calls.at(-1);
  assert.ok(stage);
  assert.equal(path.basename(stage.sources[0]), 'empty');
  assert.match(stage.config, /<auditSources>/);
  assert.match(stage.config, /https:\/\/packages\.example\.test/);
  assert.ok(stage.args.some((a) => /RestoreAdditionalProjectFallbackFolders=.*cache.*fallback/.test(a)));
  assert.match(rows(d).join(), /status=ok /);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
});

test('AC-4: a missing transitive, a resolution warning, a timeout and a partial probe all require approval', () => {
  const d = plan(OK, { cls: 'STANDARD' });
  for (const probe of [{ status: 1, out: 'error NU1101: missing Deep.Transitive' }, { out: 'warning NU1603: a higher version was resolved' },
    { timedOut: true }, { overflow: true }]) {
    const f = restoreIO({ probe });
    assert.match(accepted(core(d, ['next', 'LC'], f), 'next').text, /reason=scope approval required before freeze/);
    refused(freeze(d, f), 'needs approval', /your scope approval/);
    assert.ok(f.calls.every(({ phase }) => phase === 'probe'));
  }
  const partial = restoreIO({ local: true, partial: true });
  refused(freeze(d, partial), 'zero exit without an assets file', /your scope approval/);
  assert.ok(partial.calls.every(({ phase }) => phase === 'probe'));
  approve(d, 'scope');
  const f = restoreIO();
  accepted(freeze(d, f), 'interactive download');
  assert.deepEqual(f.calls.map(({ phase }) => phase), ['probe', 'interactive']);
});

test('AC-5: a cached vulnerability stops IMPLEMENT and an unreachable advisory source is reported', () => {
  const d = plan(OK, { cls: 'STANDARD' });
  const f = restoreIO({ local: true, stage: { out: VULN } });
  const found = freeze(d, f);
  refused(found, 'vulnerability', /Approve scope for LC\?[\s\S]*NU1903:Deep\.Transitive/);
  refused(core(d, ['handoff', 'LC', 'IMPLEMENTING'], fake()), 'implementation before acceptance');
  say(d, 'approve scope');
  must(d, ['approve', 'LC', 'scope']);
  accepted(freeze(d, f), 'accept the finding');
  assert.equal(f.calls.filter((x) => x.phase === 'stage').length, 1);
  const e = plan(OK, { cls: 'STANDARD' });
  const g = restoreIO({ local: true, stage: { status: 1, out: 'error NU1301: offline' } });
  assert.match(accepted(freeze(e, g), 'offline advisories').text, /vulnerabilities could not be checked/);
  assert.match(rows(e).join(), /status=unchecked /);
});

/** @param {{ noDependency?: boolean, noSources?: boolean, autonomous?: boolean }} [o] */
function batch(o = {}) {
  const F = fakes();
  const d = coverProject('', o.autonomous ? 'standalone no STANDARD manual' : 'standalone no COMPLEX manual');
  const text = rd(d, `${RUN}/PLAN.md`);
  const m = /^( *)- path: .*$/m.exec(text);
  assert.ok(m);
  wr(d, `${RUN}/PLAN.md`, `${text.replace(m[0], `${m[1]}- path: src/App.csproj\n${m[1]}  new: true\n${m[1]}  criteria: [AC-1]\n${m[0]}`)}\n## Dependencies\n\n${OK}\n`);
  wr(d, 'App.csproj', '<Project />');
  wr(d, 'NuGet.config', config());
  if (!o.noDependency) wr(d, '.agents/tasks/LC.md', rd(d, '.agents/tasks/LC.md').replace('Fixture.', 'Fixture. New dependency: Contoso.Core.'));
  accepted(AB(F, d, ['batch-plan', 'all']), 'batch-plan');
  const summary = summaryOf(d);
  const q = /^- (Q\d+) \[batch, download\]/m.exec(summary)?.[1];
  assert.ok(q, summary);
  if (o.noSources) wr(d, `${BATCH}/SUMMARY.md`, summary.replace(/^- Package sources .*\n/m, ''));
  if (o.noSources) must(d, ['request-approval', '-', 'batch']);
  batchApprove(d);
  return { d, q, summary };
}

/** @param {string} d @param {string} text */
function answer(d, text) {
  const message = say(d, text);
  must(d, ['batch-answer']);
  return message;
}

/** @param {string} d @param {ReturnType<typeof restoreIO>} f */
function cover(d, f) {
  accepted(core(d, ['request-approval', 'LC', 'plan'], f), 'request');
  return core(d, ['batch-cover', 'LC', 'plan'], f);
}

test('AC-3: a typed batch yes covers the autonomous plan and reports direct and transitive packages', () => {
  const { d, q, summary } = batch({ autonomous: true });
  const golden = readFileSync(new URL('./golden/batch/download-560.txt', import.meta.url), 'utf8');
  const section = /## Package downloads[\s\S]*?(?=\n## Pre-flight questions)/.exec(summary)?.[0]?.replace(/[0-9a-f]{64}/g, '<digest>');
  assert.equal(section?.trimEnd(), golden.trimEnd());
  const f = restoreIO();
  assert.match(accepted(core(d, ['next', 'LC'], f), 'before yes').text, /request-approval LC scope/);
  answer(d, `${q} b`);
  assert.match(accepted(core(d, ['next', 'LC'], f), 'next').text, /request-approval LC plan/);
  accepted(cover(d, f), 'cover download');
  accepted(freeze(d, f), 'batch download');
  const staged = f.calls.find(({ phase }) => phase === 'stage');
  assert.deepEqual(staged?.sources, [SOURCE]);
  assert.equal(f.calls.filter(({ phase }) => phase === 'cache').length, 1);
  assert.ok(staged?.args.includes('--use-lock-file'));
  assert.ok(f.calls.find(({ phase }) => phase === 'cache')?.args.includes('--locked-mode'));
  assert.ok(!f.calls.some(({ phase }) => phase === 'interactive'));
  const status = must(d, ['batch-status']).out;
  assert.match(status, /LC: contoso\.core@1\.2\.3 \(https:\/\/packages\.example\.test\)/);
  assert.match(status, /LC: deep\.transitive@1\.0\.1 \(https:\/\/packages\.example\.test\)/);
  assert.match(rd(d, `${RUN}/LEDGER.log`), /event=dependency-download .* package=deep\.transitive version=1\.0\.1/);
});

test('AC-4: absent, no, recommended, missing, or changed prompt history cannot cover a batch download', () => {
  const { d, q } = batch();
  const f = restoreIO();
  refused(cover(d, f), 'absent', /needs individual approval/);
  for (const text of [`${q} a`, 'all recommended']) {
    answer(d, text);
    refused(core(d, ['batch-cover', 'LC', 'plan'], f), text, /needs individual approval/);
  }
  const msg = answer(d, `${q} b`);
  accepted(core(d, ['batch-cover', 'LC', 'plan'], f), 'typed b');
  rmSync(msg.history);
  refused(freeze(d, f), 'message removed after cover', /batch download answer/);
  refused(cover(d, f), 'missing history', /needs individual approval/);
  wr(path.dirname(msg.history), path.basename(msg.history), `${q} b \n`);
  refused(cover(d, f), 'changed bytes', /needs individual approval/);
  assert.ok(f.calls.every(({ phase }) => phase === 'probe'));
  assert.equal(frozenNow(d), false);
});

test('AC-4: an approved summary missing sources or followed by a source change cannot cover a download', () => {
  const missing = batch({ noSources: true });
  answer(missing.d, `${missing.q} b`);
  const f = restoreIO();
  refused(cover(missing.d, f), 'summary missing source line', /needs individual approval/);
  const changed = batch();
  answer(changed.d, `${changed.q} b`);
  accepted(cover(changed.d, f), 'original sources');
  wr(changed.d, 'NuGet.config', config(SOURCE.replace('/v3/', '/other/')));
  refused(freeze(changed.d, f), 'source changed since cover', /package-source configuration changed/);
  refused(cover(changed.d, f), 'source changed since question', /needs individual approval/);
  assert.ok(f.calls.every(({ phase }) => phase === 'probe'));
});

test('AC-3 and AC-4: findings, errors and unchecked audit park a batch without populating the cache or permitting a retry', () => {
  for (const [stage, why] of /** @type {const} */ ([
    [{ out: VULN }, /reported known vulnerabilities/],
    [{ status: 1, out: 'error NU1301: unreachable' }, /restore failed/],
    [{ out: 'warning NU1900: no advisories' }, /could not be checked/],
  ])) {
    const { d, q } = batch();
    answer(d, `${q} b`);
    const f = restoreIO({ stage });
    accepted(cover(d, f), 'covered');
    refused(freeze(d, f), 'parked', why);
    assert.match(must(d, ['batch-status']).out, /LC \| PARKED/);
    refused(cover(d, f), 'batch cannot accept prior failed stage or finding', /batchfailed: .*needs individual approval/);
    wr(d, 'NuGet.config', config(SOURCE.replace('/v3/', '/other/')));
    refused(cover(d, restoreIO({ local: true })), 'cache hit after config edit', /batchfailed: .*needs individual approval/);
    assert.equal(f.calls.filter(({ phase }) => phase === 'stage').length, 1);
    assert.equal(f.calls.filter(({ phase }) => phase === 'cache').length, 0);
  }
});

for (const [history, result] of /** @type {const} */ ([
  ['attention', { out: VULN }],
  ['failed', { status: 1, out: 'error NU1301: unreachable' }],
])) {
  test(`AC-4: a batch cannot cover a package set with an earlier ${history} row`, () => {
    const { d, q } = batch();
    approve(d);
    refused(freeze(d, fake(result)), 'earlier interactive restore');
    assert.match(rows(d).join(), new RegExp(`status=${history} `));
    assert.match(must(d, ['batch-status']).out, new RegExp(`LC \\| PARKED .*dependency restore ${history}: .*NU`));
    answer(d, `${q} b`);
    const f = restoreIO();
    refused(cover(d, f), 'batch cannot accept prior restore result', /needs individual approval/);
    assert.ok(f.calls.every(({ phase }) => phase === 'probe'));
  });
}

test('AC-3: a package from outside the approved sources never enters the package cache', () => {
  const { d, q } = batch();
  answer(d, `${q} b`);
  const f = restoreIO({ packageSource: 'https://other.example.test/v3/index.json' });
  accepted(cover(d, f), 'covered');
  refused(freeze(d, f), 'unexpected source', /stage-source-or-metadata-invalid/);
  assert.ok(!f.calls.some(({ phase }) => phase === 'cache'));
  const report = must(d, ['batch-status']).out;
  assert.match(report, /deep\.transitive@1\.0\.1.*https:\/\/other\.example\.test.*staged only.*rejected/);
  assert.match(report, /list incomplete/);
});

test('AC-3: a text-declared dependency parks before the run without yes, and deprun b can start it', () => {
  const d = bnew();
  const F = fakes();
  mktask(d, 'T-560', 'STANDARD');
  wr(d, '.agents/tasks/T-560.md', rd(d, '.agents/tasks/T-560.md').replace('Fixture.', 'New dependency: Contoso.Core.'));
  wr(d, 'App.csproj', '<Project />');
  accepted(AB(F, d, ['batch-plan', 'all']), 'plan conditional task');
  const summary = summaryOf(d);
  const q = /^- (Q\d+) \[T-560, deprun\]/m.exec(summary)?.[1];
  assert.ok(q);
  batchApprove(d);
  const report = must(d, ['batch-status']).out;
  assert.match(report, /T-560 \| PARKED .* runs only with answer b/);
  assert.ok(!existsSync(path.join(d, '.agents/runs/T-560')));
  const download = /^- (Q\d+) \[batch, download\]/m.exec(summary)?.[1];
  assert.ok(download);
  assert.match(summary, /\[T-560, deprun\] The task text declares a new dependency/);
  assert.match(summary, /park this task even if batch downloads are allowed/);
  assert.match(summary, /new dependency outside the approved batch download terms/);
  answer(d, `${q} a, ${download} b`);
  assert.match(accepted(core(d, ['batch-status'], fake()), 'status after a').out, /T-560 \| PARKED .*you answered .* with a: park this task/);
  answer(d, `${q} b`);
  assert.match(accepted(AB(F, d, ['batch-next']), 'deprun answer').text, /NEXT: run T-560/);
});

test('AC-1: a stage that contradicts the local probe requires approval before filling the cache', () => {
  const d = plan(OK, { cls: 'STANDARD' });
  const f = restoreIO({ local: true, packageSource: SOURCE });
  refused(freeze(d, f), 'unexpected stage contents', /download needs your scope approval/);
  assert.ok(!f.calls.some(({ phase }) => phase === 'cache' || phase === 'interactive'));
  assert.match(rows(d).join(), /status=download /);
});

test('AC-4: an in-class sibling refreeze cannot download on the earlier plan approval', () => {
  const sibling = 'tests/output.test.txt';
  const d = project({ cls: 'COMPLEX', topology: 'standalone', autonomy: 'manual', scopeNamed: sibling });
  const before = rd(d, `${RUN}/PLAN.md`).replace(/  - path: tests\/output\.test\.txt\n    criteria: \[AC-1\]\n[^\n]*\n/, '');
  const planText = before.replace('---\n# Plan', '  - path: src/App.csproj\n    new: true\n    criteria: [AC-1]\n---\n# Plan');
  wr(d, `${RUN}/PLAN.md`, `${planText}\n## Dependencies\n\n${OK}\n`);
  const f = restoreIO({ local: true });
  const question = accepted(core(d, ['request-approval', 'LC', 'plan'], f), 'request for the cache-only plan');
  assert.doesNotMatch(question.text, /DOWNLOADS/);
  say(d, 'approve plan');
  must(d, ['approve', 'LC', 'plan']);
  accepted(freeze(d, f), 'cache-only freeze');
  wr(d, 'NuGet.config', config());
  wr(d, `${RUN}/PLAN.md`, `${rd(d, `${RUN}/PLAN.md`)}\n## Sibling tests\n\n- \`${sibling}\`: pins the old output\n`);
  wr(d, `${RUN}/amendments/001.md`, '# amendment\n');
  const g = restoreIO();
  const r = core(d, ['refreeze', 'LC', '001.md', '--rebind-qa'], g);
  refused(r, 'the sibling consent never authorizes downloads', /your plan approval[\s\S]*nothing was downloaded/);
  assert.ok(g.calls.every(({ phase }) => phase === 'probe'));
});

test('a scope approval to download cannot accept a finding first seen after the cache fills', () => {
  const d = plan(OK, { cls: 'STANDARD' });
  approve(d, 'scope');
  const f = restoreIO({ local: true, stage: { out: VULN } });
  accepted(core(d, ['request-approval', 'LC', 'plan'], f), 'a newer request of another kind');
  const sequence = Math.max(...readdirSync(path.join(d, RUN, 'approvals')).map((name) => Number(name.slice(0, 3))).filter(Number.isFinite));
  refused(freeze(d, f), 'first finding', /NU1903/);
  refused(freeze(d, f), 'old approval cannot accept finding', /scope approval/);
  assert.match(rows(d).join(), new RegExp(`status=attention after=${sequence} `));
  assert.equal(frozenNow(d), false);
  say(d, 'approve scope');
  must(d, ['approve', 'LC', 'scope']);
  accepted(freeze(d, f), 'new approval accepts the finding');
});

test('an unchecked local audit after a config edit keeps the earlier autonomous finding open', () => {
  const d = plan(OK, { cls: 'STANDARD' });
  refused(freeze(d, restoreIO({ local: true, stage: { out: VULN } })), 'initial finding', /NU1903/);
  wr(d, 'NuGet.config', config());
  const f = restoreIO({ local: true, stage: { out: 'warning NU1900: no advisories' } });
  refused(freeze(d, f), 'unchecked after edit', /NU1903/);
  assert.deepEqual(f.calls.map(({ phase }) => phase), ['probe', 'stage']);
  assert.match(rows(d).join(), /status=unchecked .*NU1900/);
  refused(freeze(d, f), 'the unchecked row still cannot settle the finding', /scope approval/);
  assert.equal(frozenNow(d), false);
});

test('a supervised batch approval cannot freeze a cache hit with an unresolved finding after a config edit', () => {
  const { d, q } = batch();
  const f = restoreIO({ local: true, stage: { out: VULN } });
  answer(d, `${q} b`);
  accepted(cover(d, f), 'cache-only plan approval');
  // A different plan hash names the same packages and leaves the original batch approval open.
  const original = rd(d, `${RUN}/PLAN.md`);
  wr(d, `${RUN}/PLAN.md`, `${original}\n## Notes\n\nReworded plan.\n`);
  approve(d);
  refused(freeze(d, f), 'initial finding', /NU1903/);
  wr(d, `${RUN}/PLAN.md`, original);
  wr(d, 'NuGet.config', config(SOURCE.replace('/v3/', '/other/')));
  const offline = restoreIO({ local: true, stage: { out: 'warning NU1900: no advisories' } });
  refused(freeze(d, offline), 'earlier batch approval cannot freeze', /NU1903|needs individual approval/);
  refused(cover(d, offline), 'cache-only batch cover blocked', /attention.*NU1903/);
  assert.equal(frozenNow(d), false);
});

test('local audit reports SDKs that ignore auditSources and unreadable versions as unchecked', () => {
  for (const [version, why] of [['8.0.303', /audit.*9\.0\.100/], ['not a version', /version.*unavailable/]]) {
    const d = plan(OK, { cls: 'STANDARD' });
    const f = restoreIO({ local: true, version });
    assert.match(accepted(freeze(d, f), 'unchecked SDK').text, /vulnerabilities could not be checked/);
    assert.match(rows(d).join(), why);
    assert.deepEqual(f.calls.map(({ phase }) => phase), ['probe']);
  }
});

test('a local advisory blocks freeze even when the audit also fails', () => {
  const d = plan(OK, { cls: 'STANDARD' });
  const f = restoreIO({ local: true, stage: { status: 1, out: VULN + 'error NU1101: missing package' } });
  const blocked = freeze(d, f);
  refused(blocked, 'mixed local result', /reported known vulnerabilities.*NU1903/);
  assert.match(blocked.text, /KNOWN VULNERABILITIES.*NU1903/);
  assert.match(rows(d).join(), /status=attention .*NU1903/);
  assert.equal(frozenNow(d), false);
});

test('an incompatible SDK parks the batch before the download stage', () => {
  const { d, q } = batch();
  answer(d, `${q} b`);
  const f = restoreIO({ version: '8.0.303' });
  accepted(cover(d, f), 'covered');
  refused(freeze(d, f), 'unchecked SDK', /could not be checked.*audit-requires-sdk-9\.0\.100/);
  assert.match(must(d, ['batch-status']).out, /LC \| PARKED .*audit-requires-sdk-9\.0\.100/);
  assert.ok(f.calls.every(({ phase }) => phase === 'probe'));
  assert.equal(frozenNow(d), false);
});

for (const manual of [false, true]) {
  test(`individual approval and freeze ${manual ? 'preserve a manual park' : 'clear the pending restore park'}`, () => {
    const { d, q } = batch();
    answer(d, `${q} b`);
    const f = restoreIO({ stage: { out: VULN } });
    accepted(cover(d, f), 'covered');
    if (manual) must(d, ['batch-park', 'LC', 'Waiting for the lead']);
    refused(freeze(d, f), 'batch finding', /NU1903/);
    assert.match(must(d, ['batch-status']).out, /LC \| PARKED/);
    refused(cover(d, f), 'batch cannot accept the finding', /needs individual approval/);
    approve(d);
    accepted(freeze(d, fake()), 'individual retry');
    assert.equal(frozenNow(d), true);
    const status = must(d, ['batch-status']).out;
    assert.match(status, manual ? /LC \| PARKED .*Waiting for the lead/ : /LC \| pending \|/);
  });
}

test('a newer qualified yes withdraws batch consent even before batch-answer records it', () => {
  const { d, q } = batch();
  answer(d, `${q} b`);
  const f = restoreIO();
  accepted(cover(d, f), 'typed yes');
  const msg = say(d, `${q} yes, wait`);
  refused(freeze(d, f), 'withdrawn', /batch download answer/);
  const status = must(d, ['batch-status']).out;
  assert.match(status, /LC \| PARKED .*withdrawn/);
  assert.ok(status.includes(path.basename(msg.history)), status);
  assert.ok(f.calls.every(({ phase }) => phase === 'probe'));
});

test('download answers allow only a complete choice, optional courtesy or batch approval, and punctuation', () => {
  const question = ['Q1', 'batch', 'download', '', 'a) no [recommended]|b) yes', 'a'];
  for (const [message, expected] of [
    ['Q1 yes, Q2 b', 'b'], ['Q1: evet, approve batch', 'b'], ['Q1 yes please', 'b'], ['Q1: yes.', 'b'],
    ['Q1 yes, but do not download', ''], ["Q1 yes, but don't download", ''], ['Q1 yes, download nothing', ''], ['Q1 evet ama hayır', ''], ['Q1 yes and no', ''], ['Q1 ok', ''],
    ['Q1 yes but ask me first', ''], ['Q1 evet ama önce sor', ''], ['Q1 yes, only for GH-1', ''],
    ['Q1 yes except GH-2', ''], ['Q1 yes, wait', ''], ['Q1 yes, cancel that', ''], ['Q1 yes? what does it do', ''],
    ['yes except GH-2', ''], ['yes, wait', ''], ['yes, cancel that', ''], ['yes? what does it do', ''],
    ['Q1 yes?Q2 b', ''], ['Q1 b approve batch?', ''], ['Q1 option b', ''], ['Q1 b only for GH-1', ''],
    ['Q1 evet lütfen, batch onaylıyorum', 'b'], ['Q1 b, onayladim batch; Q2 a', 'b'], ['Q1 b, batch tamam', 'b'],
    ['Q1: no, do not download anything', ''], ['Q1 no please', 'a'], ['Q1 hayır', 'a'], ['Q1 hayir', 'a'],
    ['Q1 recommended', 'a'], ['Q1 önerilen, approve batch', 'a'], ['Q1 a, approve batch', 'a'],
  ]) {
    assert.equal(answerLetter(Buffer.from(message.toLowerCase()).toString('latin1'), false, question), expected, message);
  }
});

test('a b answer can be followed by approve batch with or without a comma', () => {
  const question = ['Q1', 'batch', 'download', '', 'a) no [recommended]|b) yes', 'a'];
  for (const message of ['Q1 b, approve batch', 'Q1 b approve batch']) {
    assert.equal(answerLetter(message.toLowerCase(), false, question), 'b', message);
  }
});

test('a forged b row cannot use the correct digest of an intact message answering a', () => {
  const { d, q } = batch();
  const msg = answer(d, `${q} a`);
  const file = `${BATCH}/answers.tsv`;
  const digest = createHash('sha256').update(readFileSync(msg.history)).digest('hex');
  const row = rd(d, file).trimEnd().split('\t');
  assert.equal(row[4], 'a');
  wr(d, file, [...row.slice(0, 4), 'b', row[5], path.basename(msg.history), digest].join('\t') + '\n');
  refused(cover(d, restoreIO()), 'forged b', /needs individual approval/);
});

test('a correct yes capture older than the approved summary cannot cover a download', () => {
  const { d, q } = batch();
  const msg = answer(d, `${q} b`);
  const summary = path.join(d, BATCH, 'SUMMARY.md');
  const before = statSync(summary);
  const epoch = Number(path.basename(msg.history).split('-')[0]);
  utimesSync(summary, before.atime, epoch + 2);
  refused(cover(d, restoreIO()), 'old answer', /needs individual approval/);
});

test('the batch parks an uncovered plan request even when its task already has a run', () => {
  const { d } = batch();
  const f = restoreIO();
  accepted(core(d, ['request-approval', 'LC', 'plan'], f), 'request');
  assert.match(accepted(core(d, ['batch-status'], f), 'status').out, /LC \| PARKED .*no typed yes/);
});

for (const change of ['message', 'config']) {
  test(`a ${change} change during staging stops the offline cache restore and records staged packages`, () => {
    const { d, q } = batch();
    const msg = answer(d, `${q} b`);
    const f = restoreIO({ duringStage: () => {
      if (change === 'message') rmSync(msg.history);
      else wr(d, 'NuGet.config', config(SOURCE.replace('/v3/', '/other/')));
    } });
    accepted(cover(d, f), 'covered');
    refused(freeze(d, f), 'approval changed during stage', /changed/);
    assert.ok(!f.calls.some(({ phase }) => phase === 'cache'));
    assert.match(must(d, ['batch-status']).out, /deep\.transitive@1\.0\.1.*staged only.*rejected/);
  });
}

test('post-restore re-check refuses to freeze if the message disappears during the offline cache restore', () => {
  const { d, q } = batch();
  const msg = answer(d, `${q} b`);
  const f = restoreIO({ duringCache: () => rmSync(msg.history) });
  accepted(cover(d, f), 'covered');
  refused(freeze(d, f), 'approval changed during cache restore', /changed during restore/);
  assert.ok(f.calls.some(({ phase }) => phase === 'cache'));
  assert.equal(frozenNow(d), false);
});

test('a clear-only package source config cannot authorize the default public source', () => {
  const d = bnew();
  const F = fakes();
  mktask(d, 'T-560', 'STANDARD');
  wr(d, 'App.csproj', '<Project />');
  wr(d, 'NuGet.config', '<configuration><packageSources><clear /></packageSources></configuration>');
  accepted(AB(F, d, ['batch-plan', 'all']), 'clear-only sources');
  assert.match(summaryOf(d), /Package sources \(dotnet\): none/);
  assert.doesNotMatch(summaryOf(d), /nuget\.org/);
});

test('the morning report shows readable packages and an incomplete stage', () => {
  const { d, q } = batch();
  answer(d, `${q} b`);
  const f = restoreIO({ incomplete: true });
  accepted(cover(d, f), 'covered');
  refused(freeze(d, f), 'incomplete stage', /stage-source-or-metadata-invalid/);
  assert.ok(!f.calls.some(({ phase }) => phase === 'cache'));
  const status = must(d, ['batch-status']).out;
  assert.match(status, /deep\.transitive@1\.0\.1.*staged only.*rejected/);
  assert.match(status, /LC: .*list incomplete/);
});

test('display reuses the sealed request and a short probe memo while freeze probes afresh', () => {
  const d = plan(OK);
  const f = restoreIO();
  core(d, ['next', 'LC'], f);
  core(d, ['next', 'LC'], f);
  assert.equal(f.calls.length, 1, 'repeat display uses the memo');
  accepted(core(d, ['request-approval', 'LC', 'plan'], f), 'request');
  assert.equal(f.calls.length, 2, 'request uses a current probe');
  core(d, ['next', 'LC'], f);
  assert.equal(f.calls.length, 2, 'open sealed request needs no probe');
  say(d, 'approve plan');
  must(d, ['approve', 'LC', 'plan']);
  core(d, ['next', 'LC'], f);
  assert.equal(f.calls.length, 2, 'open sealed approval needs no probe');
  accepted(freeze(d, f), 'freeze');
  assert.deepEqual(f.calls.map(({ phase }) => phase), ['probe', 'probe', 'probe', 'interactive']);
});

test('request and batch cover run their offline probes without command locks', () => {
  const { d, q } = batch();
  answer(d, `${q} b`);
  const f = restoreIO();
  const lockFiles = ['.agents/local/.lock', '.agents/local/locks/shared.lock', `${RUN}/.lock`];
  /** @type {string[][]} */ const held = [];
  /** @type {typeof f} */ const unlocked = Object.assign((...args) => {
    held.push(lockFiles.filter((name) => existsSync(path.join(d, name))));
    return f(...args);
  }, { calls: f.calls });
  accepted(cover(d, unlocked), 'covered without locks');
  assert.deepEqual(f.calls.map(({ phase }) => phase), ['probe', 'probe']);
  assert.deepEqual(held, [[], []]);
});
