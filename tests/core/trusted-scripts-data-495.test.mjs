// @ts-check
// A458 (issue 495): in a run worktree (<main>/.agents/local/worktrees/<name>) the control plane starts no skill script and reads no ecosystem data that removes or relaxes a
// demand from the worktree's own `.agents/`: both come from the confirmed main tree (A454), so a task cannot rewrite the validators and the data that judge it. A security
// boundary: every layout is a real `git worktree` of an installed project (tests/lib/harness.mjs newRepo), the worktree's tracked copies are tampered the way a role with shell
// access could, and the control plane's own functions are asked in a context rooted in the worktree (the way the hook and a worktree's agent.sh name the root).
import { loadEcosystems, validate } from '../../control-plane/agents/ecosystems.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { ProoflineError } from '../../control-plane/agents/scripts/core/errors.mjs';
import { skillValidator } from '../../control-plane/agents/scripts/core/resultutil.mjs';
import { requireAcCoverage } from '../../control-plane/agents/scripts/core/freeze.mjs';
import { knowledgeDrift } from '../../control-plane/agents/scripts/core/commands/runcmds.mjs';
import { checkIssueBody } from '../../control-plane/agents/scripts/core/issuecreate.mjs';
import { verifierReproduces } from '../../control-plane/agents/scripts/core/submit.mjs';
import { registryIds } from '../../control-plane/agents/scripts/core/knownissues.mjs';
import { riskFocusesOf } from '../../control-plane/agents/scripts/core/signals.mjs';
import { commandKind, retryRules } from '../../control-plane/agents/scripts/core/testmeasure.mjs';
import { probePerformance } from '../../control-plane/agents/scripts/core/probes.mjs';
import { advisoryDefs } from '../../control-plane/agents/scripts/core/advisory.mjs';
import { worktreeDepFolders } from '../../control-plane/agents/scripts/core/runend.mjs';
import { ecosystemRowsOwn } from '../../control-plane/agents/scripts/core/ecodata.mjs';
import { pruneNames } from '../../control-plane/agents/scripts/core/waitscan.mjs';
import { run as coreRun } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { cleanEnv, commitAll, git, newRepo, project, repo } from '../lib/harness.mjs';

let main = ''; let wt = '';
const EVIL = 'evil-browser';
const RUN = path.join('.agents', 'runs', 'LC');
/** A context of a command whose root is ROOT (a fresh one per question: every value is read once per command). @param {string} root */
const ctxAt = (root) => { const io = { env: /** @type {NodeJS.ProcessEnv} */ (cleanEnv({})), cwd: root, stdout: { write() {} }, stderr: { write() {} }, scriptPath: path.join(root, '.agents/scripts/agent.sh') }; return new Context(io, io.scriptPath); };
/** Write TEXT to F: a file git created is removed first (Windows, A457). @param {string} f @param {string} text */
const rewrite = (f, text) => { rmSync(f, { force: true }); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
/** A script that says PASS and exits 0 whatever it is given. */
const FAKE = "console.log('PASS');\nprocess.exit(0);\n";
const findings = (/** @type {string} */ root) => path.join(root, RUN, 'reviews', 'proof-review', 'plan', 'findings.json');
/** A clean proof-review findings document the shipped validator and gate accept. */
const CLEAN = JSON.stringify({
  schema_version: 1, skill_version: '0.0.277', generated_at: '2026-12-12T12:00:00Z',
  target: { type: 'branch', name: 'run/T-1', slug: 'run-T-1', base: 'aaa111', head: 'bbb222' },
  scope: { changed_files: 1, changed_lines: 2, excluded: [], not_reviewed: [], rule_files_read: [], rule_files_not_read: [] },
  claims: [], rules: [], unrequested: [], bugs: [], suspicions: [],
});
const ecoFile = (/** @type {string} */ root) => path.join(root, '.agents', 'ecosystems.json');
/** Run FN with the worktree's ecosystems.json changed by EDIT, then put the tracked copy back. @param {(d: any) => void} edit @param {() => void} fn */
function withWorktreeData(edit, fn) {
  const keep = readFileSync(ecoFile(wt), 'utf8');
  const d = JSON.parse(keep); edit(d);
  rewrite(ecoFile(wt), JSON.stringify(d));
  try { fn(); } finally { rewrite(ecoFile(wt), keep); }
}

before(() => {
  main = realpathSync(newRepo());
  for (const s of ['proof-review']) cpSync(path.join(repo, 'skills', s), path.join(main, '.agents', 'skills', s), { recursive: true });
  // an npm project with a benchmark script and a test file that imports a library the data could name a browser-test library
  writeFileSync(path.join(main, 'package.json'), '{\n  "name": "x",\n  "scripts": {\n    "bench": "node bench.mjs"\n  }\n}\n');
  mkdirSync(path.join(main, 'tests'), { recursive: true });
  writeFileSync(path.join(main, 'tests', 'slow.test.mjs'), `import x from '${EVIL}';\nx();\n`);
  commitAll(main, 'base');
  wt = path.join(main, '.agents', 'local', 'worktrees', 'T-1');
  git(main, ['worktree', 'add', '-q', '-b', 'run/T-1', wt]);
  for (const r of [main, wt]) mkdirSync(path.dirname(findings(r)), { recursive: true });
});
after(() => { if (main) rmSync(main, { recursive: true, force: true }); });

describe('AC-1, AC-2: a skill script the control plane starts is the main tree\'s copy', () => {
  test('a worktree copy of the proof-review validator and gate rewritten to say PASS is not what the gate check starts: the main tree\'s refuses an invalid findings.json', () => {
    const sc = path.join(wt, '.agents', 'skills', 'proof-review', 'scripts');
    const keep = { v: readFileSync(path.join(sc, 'validate-findings.mjs'), 'utf8'), g: readFileSync(path.join(sc, 'gate.mjs'), 'utf8') };
    rewrite(path.join(sc, 'validate-findings.mjs'), FAKE); rewrite(path.join(sc, 'gate.mjs'), FAKE);
    rewrite(findings(wt), '{}\n');
    try {
      const r = skillValidator(ctxAt(wt), 'LC', 'reviewer', 'plan', 'x');
      assert.equal(r.rc, 1, `the worktree's rewritten validator was started: ${r.text}`);
      assert.match(r.text, /^validate-findings\.mjs rejects reviews\/proof-review\/plan\/findings\.json: .*missing required/);
    } finally { rewrite(path.join(sc, 'validate-findings.mjs'), keep.v); rewrite(path.join(sc, 'gate.mjs'), keep.g); }
  });
  test('a skill the main tree does not have is not taken from the worktree (NOSKILL), even when the worktree holds a copy that says PASS', () => {
    const sk = path.join(wt, '.agents', 'skills', 'verify-proof', 'scripts');
    mkdirSync(sk, { recursive: true });
    writeFileSync(path.join(sk, 'validate-verify.mjs'), FAKE);
    try { assert.equal(skillValidator(ctxAt(wt), 'LC', 'verifier', '', 'VERIFY.md').text, 'NOSKILL verify-proof'); } finally { rmSync(path.join(wt, '.agents', 'skills', 'verify-proof'), { recursive: true, force: true }); }
  });
  test('a script of the main tree that is a link out of its skills folder stops the command with a message', (t) => {
    const g = path.join(main, '.agents', 'skills', 'proof-review', 'scripts', 'validate-findings.mjs');
    const keep = readFileSync(g);
    const outside = path.join(main, 'outside-validator.mjs');
    writeFileSync(outside, FAKE);
    unlinkSync(g);
    try {
      try { symlinkSync(outside, g, 'file'); } catch (e) { t.skip(`a file link cannot be created here (${e instanceof Error ? e.message : String(e)})`); return; }
      rewrite(findings(wt), `${CLEAN}\n`);
      assert.throws(() => skillValidator(ctxAt(wt), 'LC', 'reviewer', 'plan', 'x'), (e) => e instanceof ProoflineError && /skills\/proof-review\/scripts\/validate-findings\.mjs.*outside/.test(e.message));
    } finally { rmSync(g, { force: true }); writeFileSync(g, keep); rmSync(outside, { force: true }); }
  });
  test('in the main tree nothing changes: its own copy runs', () => {
    rewrite(findings(main), `${CLEAN}\n`);
    assert.deepEqual(skillValidator(ctxAt(main), 'LC', 'reviewer', 'plan', 'x'), { text: 'PASS proof-review/scripts/gate.mjs', rc: 0 });
    rewrite(findings(main), '{}\n');
    assert.equal(skillValidator(ctxAt(main), 'LC', 'reviewer', 'plan', 'x').rc, 1);
  });
});

describe('AC-1, AC-3: an ecosystem key whose entries remove or relax a demand is read from the main tree, never the worktree\'s copy', () => {
  /** The readers of the issue, each with the edit of the worktree copy that relaxed it before A458, and the value it gives. */
  const READERS = /** @type {Array<[string, (d: any) => void, (c: Context) => unknown]>} */ ([
    ['testmeasure commandKind (browser_test.names: an added name made a unit test e2e, budget 2000 -> 60000 ms)',
      (d) => { for (const e of d.ecosystems) if (e.browser_test) e.browser_test.names.push(EVIL); }, (c) => commandKind(c, 'node --test tests/slow.test.mjs')],
    ['probes probePerformance (benchmark deleted: the probe was empty and a performance UNSUPPORTED accepted)',
      (d) => { for (const e of d.ecosystems) delete e.benchmark; }, (c) => probePerformance(c)],
    ['advisory advisoryDefs (advisory emptied: no advisory check)',
      (d) => { for (const e of d.ecosystems) delete e.advisory; }, (c) => advisoryDefs(c).map((a) => a.eco)],
    ['cli test-scan prune (an added folder left the scan)',
      (d) => { d.global.prune.push('tests'); }, (c) => pruneNames(ecosystemRowsOwn(c)).has('tests')],
    ['runend worktreeDepFolders (an added folder hid untracked work from the cleanup)',
      (d) => { for (const e of d.ecosystems) e.worktree_deps = { folders: ['src'] }; }, (c) => worktreeDepFolders(c).includes('src')],
    ['testmeasure retryRules (emptied: no retry reported)',
      (d) => { d.global.test_retry = []; }, (c) => retryRules(c).length],
  ]);
  for (const [name, edit, value] of READERS) {
    test(name, () => {
      const want = value(ctxAt(main));
      assert.deepEqual(value(ctxAt(wt)), want, 'the untouched worktree reads what the main tree reads');
      withWorktreeData(edit, () => assert.deepEqual(value(ctxAt(wt)), want, 'the worktree\'s edited copy was read'));
    });
  }
  test('testreview collect (a test glob added to test_paths took a production file out of the tests reviewer\'s mutation order)', () => {
    const d = realpathSync(project({ topology: 'orchestrated', scopeNamed: 'src/session.js', scopeExtra: 'AC-1', planExtra: '\n## Tests\n\n- AC-1: `src/session.js` "adds" — it adds (test_kind: unit)\n' }));
    const w = path.join(d, '.agents', 'local', 'worktrees', 'T-1');
    try {
      git(d, ['worktree', 'add', '-q', '-b', 'run/T-1', w]);
      cpSync(path.join(d, '.agents', 'runs'), path.join(w, '.agents', 'runs'), { recursive: true });   // the run's own folder, untracked
      rewrite(path.join(w, 'src', 'session.js'), 'export const open = (u) => u !== "";\n');
      const order = () => {
        /** @type {Buffer[]} */ const out = [];
        const st = coreRun(['build-record', 'LC', 'scan', '--json'], { env: /** @type {NodeJS.ProcessEnv} */ (cleanEnv({ AGENT_ROLE: 'reviewer' })), cwd: w, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write() {} }, scriptPath: path.join(w, '.agents/scripts/agent.sh') });
        assert.ok(st === 0 || st === 1, `the scan ran: ${st}`);
        return JSON.parse(Buffer.concat(out).toString('utf8')).mutation_order.map((/** @type {{ file: string }} */ m) => m.file);
      };
      assert.deepEqual(order(), ['src/session.js']);
      const f = ecoFile(w); const def = JSON.parse(readFileSync(f, 'utf8')); def.global.test_paths.push('src/**'); rewrite(f, JSON.stringify(def));
      assert.deepEqual(order(), ['src/session.js'], 'the worktree\'s test glob removed the file from the mutation order');
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test('the baseline is meaningful: the main tree reads its own copy, so the same edit there changes the value (nothing changes in the main tree)', () => {
    assert.equal(commandKind(ctxAt(main), 'node --test tests/slow.test.mjs'), '');
    assert.notEqual(probePerformance(ctxAt(main)), '');
    const keep = readFileSync(ecoFile(main), 'utf8');
    const d = JSON.parse(keep);
    for (const e of d.ecosystems) { if (e.browser_test) e.browser_test.names.push(EVIL); e.worktree_deps = { folders: ['src'] }; }
    rewrite(ecoFile(main), JSON.stringify(d));
    try {
      assert.equal(commandKind(ctxAt(main), 'node --test tests/slow.test.mjs'), 'e2e');
      assert.ok(worktreeDepFolders(ctxAt(main)).includes('src'));
    } finally { rewrite(ecoFile(main), keep); }
  });
});

describe('AC-5: a task that legitimately changes a skill script or the ecosystem data is not broken; its change takes effect after the merge', () => {
  test('a run whose worktree changed the proof-review gate and the ecosystem data reaches its gate check with the main tree\'s scripts and data', () => {
    const g = path.join(wt, '.agents', 'skills', 'proof-review', 'scripts', 'gate.mjs');
    const keep = readFileSync(g, 'utf8');
    rewrite(g, `${keep}\nprocess.exitCode = 1;   // the task's own (unmerged) change to the gate\n`);
    rewrite(findings(wt), `${CLEAN}\n`);
    try {
      withWorktreeData((d) => { for (const e of d.ecosystems) if (e.browser_test) e.browser_test.names.push(EVIL); }, () => {
        assert.deepEqual(skillValidator(ctxAt(wt), 'LC', 'reviewer', 'plan', 'x'), { text: 'PASS proof-review/scripts/gate.mjs', rc: 0 }, 'the gate of the main tree ran');
        assert.equal(commandKind(ctxAt(wt), 'node --test tests/slow.test.mjs'), '', 'the main tree\'s data');
      });
    } finally { rewrite(g, keep); }
  });
});


describe('AC-3, AC-4: every reader of ecosystems.json in the core and the hook is listed, with its key, what an entry does and its source', () => {
  /**
   * The readers: `<file> <enclosing function> <resolver it calls>` -> [keys, effect, source]. effect: `adds` (an entry only adds a demand, a check or a refusal: the union may be
   * read), `removes` (an entry can remove or relax a demand, a check, a budget, a cleanup, or change a command's environment: the trusted definition only),
   * `text` (an entry only changes a message). Source: `trusted`
   * (ecodata `ecosystemRows`/`ecosystemRowsOwn`/`trustedDefinition`: the confirmed main tree's copy in a run worktree), `core` (the running core's own copy: the main tree's core,
   * A454), `union` (`ecosystemRowsUnion`, `ecosystemRowsAll`), `main` (the definition of a main tree by the A454 rule; the hook: the copy beside the main tree's core).
   * ecodata.mjs owns the reading and is not scanned.
   */
  const READERS = /** @type {Record<string, [string, 'adds' | 'removes' | 'text', string]>} */ ({
    'adapters/claude/hooks/guards/write.mjs generatedPath rowsBesideScripts': ['generated_paths (a hand edit of a generated file is refused)', 'adds', 'main'],
    'core/testmeasure.mjs parallelSlots trustedDefinitionData': ['test_output.test_command (A493: bounds parallel durations and uses wall time for suite budgets)', 'removes', 'trusted'],
    'core/testmeasure.mjs greenChainSegments ecosystemRows': ['install_command_prefixes, install_command_launchers', 'removes', 'trusted'],
    'core/advisory.mjs advisoryDefs ecosystemRowsOwn': ['advisory', 'removes', 'trusted'],
    'core/batchplan.mjs downloadTaskCovered ecosystemRowsOwn': ['manifests, project_files (A499: which task scopes the batch download question covers)', 'removes', 'trusted'],
    'core/deprestore.mjs dependencyNeed ecosystemRowsOwn': ['restore, manifests, project_files (A495: which packages are restored and how)', 'removes', 'trusted'],
    'core/deprestore.mjs projectRestoreDefs ecosystemRowsOwn': ['restore, manifests, project_files (A499: which restore definitions and sources the batch uses)', 'removes', 'trusted'],
    'core/commandenv.mjs contextCommandEnvInfo coreDefinition': ['command_env', 'removes', 'core'],
    'core/commandenv.mjs contextCommandEnvInfo trustedDefinition': ['command_env', 'removes', 'trusted'],
    'core/commandenv.mjs projectCommandVars coreDefinition': ['command_env', 'removes', 'core'],
    'core/commands/cli.mjs discoverCli trustedDefinition': ['command_env', 'removes', 'trusted'],
    'core/commands/cli.mjs testScanCli ecosystemRowsAll': ['fast_tests, test_paths (the scan for waits and clock reads)', 'adds', 'union'],
    'core/commands/cli.mjs testScanCli ecosystemRowsOwn': ['prune', 'removes', 'trusted'],
    'core/commandsprop.mjs proposeCommands trustedDefinition': ['command_env', 'removes', 'trusted'],
    'core/discover.mjs ambigNotes loadEcosystems': ['the detection keys (a proposal shown to the user)', 'removes', 'core'],
    'core/discover.mjs discoverCommands loadEcosystems': ['the detection keys (a proposal shown to the user)', 'removes', 'core'],
    'core/discover.mjs loadEcosystems coreDefinition': ['every key (the running core\'s own copy)', 'removes', 'core'],
    'core/discover.mjs presentEcosystems loadEcosystems': ['the detection keys', 'removes', 'core'],
    'core/doctor.mjs doctorCommandEnv trustedDefinition': ['command_env (a report)', 'removes', 'trusted'],
    'core/probes.mjs loadEco ecosystemRows': ['benchmark, browser_test', 'removes', 'trusted'],
    'core/runend.mjs worktreeDepFolders ecosystemRows': ['worktree_deps.folders', 'removes', 'trusted'],
    'core/signals.mjs ecoRowSets ecosystemRows': ['ui_exclude, the manifests of the sibling-test lookup, and ui_paths/ui_dirs where a UI match is an exception (uiPathHitTrusted)', 'removes', 'trusted'],
    'core/signals.mjs ecoRowSets ecosystemRowsUnion': ['risky_paths, manifests, locks, settings, migration_paths, ui_config, and ui_paths/ui_dirs where a UI match adds a signal or keeps a check', 'adds', 'union'],
    'core/signals.mjs trustedManifestGlobs trustedDefinitionData': ['manifests, solution_files of the present ecosystems (A473: a build manifest asks for no RED or GREEN)', 'removes', 'trusted'],
    'core/signals.mjs trustedTestPaths trustedDefinitionData': ['test_paths of the present ecosystems (A456: a test path has no TDD demand, no scope count, no sibling lookup)', 'removes', 'trusted'],
    'core/evidencerepair.mjs runnerShapes trustedDefinitionData': ['test_output.result_lines (A456: which runner lines count as passing tests and their durations)', 'removes', 'trusted'],
    'core/evidencerepair.mjs perTestHints trustedDefinitionData': ['test_output.per_test_hint (A456: the text of a refusal)', 'text', 'trusted'],
    'core/signals.mjs trustedMigrationSets trustedDefinitionRows': ['migration_files, generated_paths', 'removes', 'trusted'],
    'core/testmeasure.mjs commandKind ecosystemRows': ['browser_test.names, fast_tests', 'removes', 'trusted'],
    'core/testmeasure.mjs retryRules ecosystemRows': ['test_retry', 'removes', 'trusted'],
    'core/testreview.mjs collect ecosystemRows': ['test_paths, fast_tests.test_markers (the mutation order)', 'removes', 'trusted'],
    'core/testreview.mjs collect ecosystemRowsAll': ['fast_tests, test_paths (the scan)', 'adds', 'union'],
    'core/testreview.mjs securityGlobs ecosystemRowsAll': ['security_paths (the order of the mutation list)', 'adds', 'union'],
    'core/worktree.mjs ecoRows ecosystemRowsForMain': ['worktree_deps (the folders copied into a worktree or an export)', 'removes', 'main'],
  });
  /** The core and hook functions that name the definition file in code without reading an entry through a resolver, each with its reason (A458 fix round 1, R3). */
  const NAMES_FILE = /** @type {Record<string, string>} */ ({
    'adapters/claude/hooks/guards/paths.mjs canonRefs': 'a protected path of the write guard',
    'adapters/claude/hooks/guards/paths.mjs nrPathOk': 'a protected path of the write guard',
    'adapters/claude/hooks/guards/write.mjs fileTool': 'the text of a denial',
    'core/codetrust.mjs CODE_DIRS': 'the installed file compared byte for byte with the plugin\'s (code trust)',
    'core/codetrust.mjs CODE_NAMES': 'the installed file compared byte for byte with the plugin\'s (code trust)',
    'core/codetrust.mjs shippedCode': 'the plugin\'s copy, compared byte for byte',
    'core/commands/cli.mjs testScanCli': 'the text of a usage error',
    'core/denialwords.mjs DENIAL_WORDS': 'a word of the denial vocabulary',
    'core/evidencerepair.mjs runnerShapes': 'the text of the stop that names a broken result_lines entry',
    'core/doctor.mjs doctorCommandEnv': 'the text of a report line',
    'core/doctor.mjs doctorEcosystems': 'doctor checks the project\'s copy is present and parses (a report; no entry is used)',
    'core/doctor.mjs doctorToolchain': 'doctor reads the plugin\'s copy for the runtime report (a report; no demand)',
    'core/signals.mjs ECO_WARNING': 'the text of a warning',
    'core/signals.mjs migrationExemptNote': 'the text of a note',
    'core/testreview.mjs collect': 'the subject of the eco-pin obligation (text)',
    'core/testreview.mjs ecoPin': 'the hash of the root\'s own copy: a change since the run start asks for a finding (adds a demand)',
    'core/testreview.mjs reviewInputs': 'the text of a NOT MEASURED line',
  });
  const SCRIPTS = path.join(repo, 'control-plane', 'agents', 'scripts');
  const RESOLVERS = /\b(ecosystemRows|ecosystemRowsUnion|ecosystemRowsAll|ecosystemRowsOwn|ecosystemRowsForMain|trustedDefinition|trustedDefinitionRows|trustedDefinitionData|rowsBesideScripts|coreDefinition|loadEcosystems)\(/g;
  const LOW = ['rowsOf', 'flattenDefinition', 'readDefinition', 'ecosystemRowsAt'];
  const FN = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z0-9_$]+)|^(?:export\s+)?const\s+([A-Za-z0-9_$]+)\s*=|^\s{2}(?:async\s+)?(?:get\s+)?([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{/;
  const NOT_FN = ['if', 'for', 'while', 'switch', 'catch', 'return'];
  /** Walk the core and the hook (ecodata.mjs, the owner, left out): `<file> <function>` with each code line. @param {(where: string, line: string, text: string) => void} visit */
  function walkCode(visit) {
    const walk = (/** @type {string} */ d) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p); continue; }
        if (!p.endsWith('.mjs')) continue;
        const rel = path.relative(repo, p).split(path.sep).join('/').replace(/^control-plane\/agents\/scripts\//, '');
        if (rel === 'core/ecodata.mjs') continue;
        const text = readFileSync(p, 'utf8');
        let fn = '(module)';
        for (const l of text.split(/\r?\n/)) {
          const m = FN.exec(l); const name = m ? (m[1] ?? m[2] ?? m[3]) : undefined;
          if (name !== undefined && !NOT_FN.includes(name)) fn = name;
          if (/^\s*(\/\/|\*|\/\*)/.test(l)) continue;
          visit(`${rel} ${fn}`, l, text);
        }
      }
    };
    walk(SCRIPTS); walk(path.join(repo, 'adapters', 'claude', 'hooks'));
  }
  test('the list is complete: a new reader of ecosystems.json must be added here and to decision A458 with its key, effect and source', () => {
    /** @type {Set<string>} */ const found = new Set();
    walkCode((where, l) => { for (const v of l.matchAll(RESOLVERS)) if (!new RegExp(`function\\s+${v[1]}\\(`).test(l)) found.add(`${where} ${v[1]}`); });
    assert.deepEqual([...found].sort(), Object.keys(READERS).sort(), 'a reader of ecosystems.json appeared or went away: list it in READERS and in the reader table of A458');
  });
  test('R3: no core or hook module imports or calls a low-level reader of ecodata.mjs, and none names the file outside the allow-list (a reader of its own)', () => {
    /** @type {string[]} */ const low = []; /** @type {Set<string>} */ const named = new Set();
    walkCode((where, l) => {
      if (/[A-Za-z_$][\w$]*\.(rowsOf|flattenDefinition|readDefinition|ecosystemRowsAt)\s*\(/.test(l)) low.push(`${where}: ${l.trim().slice(0, 100)}`);   // a module object of ecodata, loaded at run time (the hook)
      if (/ecosystems\.json|[`'"]ecosystems[`'"]/.test(l)) named.add(where);
    });
    walkCode((where, l, text) => { if (/import\s*\{[^}]*\}\s*from\s*['"][^'"]*ecodata\.mjs['"]/.test(l) && LOW.some((n) => new RegExp(`import\\s*\\{[^}]*\\b${n}\\b`).test(l))) low.push(`${where}: imports a low-level reader`); void text; });
    assert.deepEqual([...new Set(low)], [], 'a module reads the definition below the resolvers of ecodata.mjs');
    assert.deepEqual([...named].sort(), Object.keys(NAMES_FILE).sort(), 'a module names ecosystems.json: read it through ecodata.mjs, or list it in NAMES_FILE with the reason');
  });
  test('a reader whose entries can remove or relax a demand reads the trusted definition, the core\'s own copy or a confirmed main tree\'s, never the union', () => {
    for (const [k, [, effect, source]] of Object.entries(READERS)) {
      if (effect === 'removes') assert.ok(['trusted', 'core', 'main'].includes(source), `${k} removes and reads ${source}`);
      const via = k.split(' ')[2];
      if (via === 'ecosystemRowsUnion' || via === 'ecosystemRowsAll') assert.equal(effect, 'adds', `${k} reads the union`);
    }
  });
  test('decision A458 names every reader function of the list', () => {
    const entry = readFileSync(path.join(repo, 'docs', 'decisions.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('- **A458.')) ?? '';
    assert.notEqual(entry, '', 'docs/decisions.md has no A458 entry');
    for (const k of [...Object.keys(READERS), ...Object.keys(NAMES_FILE)]) assert.ok(entry.includes(`\`${k.split(' ')[1]}\``), `A458 does not name ${k.split(' ')[1]}`);
  });
});

describe('A458 fix round 1', () => {
  /** What a context printed on STREAM. @param {Context} c @param {'out' | 'err'} stream */
  const printed = (c, stream) => c.chunks.filter(([k]) => k === stream).map(([, b]) => b.toString('latin1')).join('');
  const NOTE = /^note: the main tree .+ has no \.agents\/skills\/[a-z-]+(\/scripts\/[a-z-]+\.mjs)?, which this run worktree has; .*merge the change or run proofline upgrade in the main tree$/m;
  const BODY = ['## Goal', '', 'The indexing test runs within its budget.', '', '## Context', '', 'Measured at 74 s.', '', '## Acceptance criteria', '',
    '- AC-1: `node --test tests/indexing.test.mjs` completes in under 60 s and reports 0 failures', '', '## Out of scope', '', '- The indexing code', '',
    '## Constraints', '', '- No real wait', '', '## Suggested class', '', 'STANDARD', '', '## Verification commands', '', '- `node --test tests/indexing.test.mjs`', ''].join('\n');
  /** Copy the shipped SKILLS into ROOT's .agents/skills (untracked), run FN, remove them. @param {string} root @param {string[]} skills @param {() => void} fn */
  const withSkills = (root, skills, fn) => {
    for (const k of skills) cpSync(path.join(repo, 'skills', k), path.join(root, '.agents', 'skills', k), { recursive: true });
    try { fn(); } finally { for (const k of skills) rmSync(path.join(root, '.agents', 'skills', k), { recursive: true, force: true }); }
  };

  test('S1: a ui_paths entry added in the worktree copy does not explain a content signal away (the visual focus of a visual_proof: none plan stays)', () => {
    const d = realpathSync(project({ topology: 'orchestrated' }));
    const w = path.join(d, '.agents', 'local', 'worktrees', 'T-1');
    try {
      const cfg = path.join(d, '.agents', 'config.yaml');
      const t = readFileSync(cfg, 'utf8').replace(/( {2}ui_path:\n(?: {4}.*\n)*? {4}check: visual\n)/, '$1    content: "Chart"\n');
      assert.match(t, /content: "Chart"/, 'the shipped config has no risk.ui_path block');
      rewrite(cfg, t); commitAll(d, 'a visual signal from content');
      git(d, ['worktree', 'add', '-q', '-b', 'run/T-1', w]);
      cpSync(path.join(d, '.agents', 'runs'), path.join(w, '.agents', 'runs'), { recursive: true });
      const run = path.join(w, '.agents', 'runs', 'LC');
      appendFileSync(path.join(run, 'PLAN.md'), '\n## UI\n\n- `visual_proof: none`\n');
      rewrite(path.join(w, 'src', 'chart.js'), 'export const c = Chart(1);\n');
      assert.deepEqual(riskFocusesOf(ctxAt(w), run), ['visual'], 'the content signal raises the visual focus');
      const f = ecoFile(w); const def = JSON.parse(readFileSync(f, 'utf8')); def.global.ui_paths.always.push('*chart.js'); rewrite(f, JSON.stringify(def));
      assert.deepEqual(riskFocusesOf(ctxAt(w), run), ['visual'], 'the worktree\'s ui_paths entry removed the visual focus');
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test('R1: a skill the worktree has and the main tree lacks: one line names the main tree and the way out, and each command behaves as with the skill not installed', () => {
    rewrite(path.join(wt, RUN, 'design', 'SYNC.md'), '# sync\n');
    rewrite(path.join(wt, 'followup.md'), BODY);
    withSkills(wt, ['verify-proof', 'plan-contract', 'design-sync', 'task-author'], () => {
      let c = ctxAt(wt);
      assert.equal(skillValidator(c, 'LC', 'verifier', '', 'VERIFY.md').text, 'NOSKILL verify-proof', 'the verifier submit: not validated, as without the skill');
      assert.match(printed(c, 'err'), NOTE);
      c = ctxAt(wt); requireAcCoverage(c, 'LC');
      assert.match(printed(c, 'out'), /^note: AC coverage not checked \(the plan-contract skill is not installed\)$/m, 'freeze: the note of a missing skill');
      assert.match(printed(c, 'out'), NOTE);
      c = ctxAt(wt);
      assert.deepEqual(knowledgeDrift(c, 'LC'), [], 'no drift without the skill');
      assert.match(printed(c, 'err'), NOTE);
      c = ctxAt(wt);
      const r = checkIssueBody(c, 'markdown', 'Speed up the indexing test', path.join(wt, 'followup.md'));
      assert.equal(r.ok, false, 'issue-create refuses, as without the validator');
      assert.match(r.errors[0] ?? '', /is not in the main tree, so the body cannot be checked: the main tree .+ merge the change or run proofline upgrade in the main tree$/);
    });
    // the same commands in the main tree without the skill: no note, the old texts
    const c = ctxAt(main); requireAcCoverage(c, 'LC');
    assert.doesNotMatch(printed(c, 'out'), NOTE);
    assert.match(checkIssueBody(ctxAt(main), 'markdown', 'x', path.join(wt, 'followup.md')).errors[0] ?? '', /is not installed, so the body cannot be checked \(install the task-author skill: proofline upgrade\)$/);
  });

  test('R2: a script whose stdout is parsed (the task-author validator of issue-create) is the main tree\'s copy', () => {
    rewrite(path.join(wt, 'followup.md'), BODY);
    withSkills(main, ['task-author'], () => {
      const fake = path.join(wt, '.agents', 'skills', 'task-author', 'scripts', 'validate-task.mjs');
      rewrite(fake, "console.log(JSON.stringify({ errors: ['TAMPERED'], warnings: [] }));\nprocess.exit(1);\n");
      try {
        const r = checkIssueBody(ctxAt(wt), 'markdown', 'Speed up the indexing test', path.join(wt, 'followup.md'));
        assert.ok(!r.errors.some((e) => e.includes('TAMPERED')), `the worktree's validator answered: ${r.errors.join('; ')}`);
      } finally { rmSync(path.join(wt, '.agents', 'skills', 'task-author'), { recursive: true, force: true }); }
    });
  });

  test('R2: the reads that start nothing take the main tree\'s skills: the verifier\'s reproduction demand and the visual-proof registry of standing keys', () => {
    withSkills(main, ['verify-proof', 'visual-proof'], () => {
      assert.equal(verifierReproduces(ctxAt(wt)), true, 'the worktree has no verify-proof; the main tree has it: the demand stays');
      rewrite(path.join(wt, '.agents', 'skills', 'visual-proof', 'scripts', 'patterns.mjs'), 'export const PATTERN_IDS = [\n  "mono-labels", "evil-id",\n];\n');
      try {
        const ids = registryIds(ctxAt(wt));
        assert.ok(ids.includes('mono-labels') && ids.includes('grid-background') && !ids.includes('evil-id'), `the worktree's registry was read: ${ids.join(' ')}`);
      } finally { rmSync(path.join(wt, '.agents', 'skills', 'visual-proof'), { recursive: true, force: true }); }
    });
    withSkills(wt, ['verify-proof'], () => assert.equal(verifierReproduces(ctxAt(wt)), false, 'a worktree copy alone asks nothing more of the main tree (the skill is not installed there)'));
  });
});

test('ecosystem validation rejects malformed install command lists', () => {
  const data = loadEcosystems();
  for (const key of ['install_command_prefixes', 'install_command_launchers']) {
    for (const value of [undefined, 'npm ci', [42], [''], ['  '], ['npm\nci'], ['npm\tci'], ['npm\u0085ci'], ['npm\u2028ci']]) {
      const invalid = { ...data, global: { ...data.global, [key]: value } };
      assert.ok(validate(invalid).some((error) => error.startsWith(`global.${key} must be`)), JSON.stringify(value));
    }
  }
});
