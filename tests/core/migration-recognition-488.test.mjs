// @ts-check
// A455 (issue 488 Part B): a migration change is recognised in the layouts the lower-case config globs missed (ecosystems.json `migration_paths`), the A102 check of an UNSUPPORTED
// migration report covers every changed migration (not only `.sql`), the path kind `generated` (ecosystems.json `generated_paths`) is not counted against max_scope_paths and SECRETS
// still scans it, and the test checks do not take a migration file as their base (no RED/GREEN asked, not the implementation file a GREEN must change, no sibling-test lookup, not
// mutated) while a migration-only change keeps REVIEW_DATA with its migration focus.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, accepted, cleanEnv, commitAll, expectMsg, git, must, solo } from '../lib/harness.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { ecosystemSets, generatedPath, migrationExemptNote, migrationFile, migrationGlobs } from '../../control-plane/agents/scripts/core/signals.mjs';
import { securityGlobs } from '../../control-plane/agents/scripts/core/testreview.mjs';
import { pathMatches } from '../../control-plane/agents/scripts/core/shellglob.mjs';
import { skillValidator } from '../../control-plane/agents/scripts/core/resultutil.mjs';
import { classifyFiles } from '../../skills/data-design/scripts/classify-migration.mjs';
import { loadEcosystems, matchesAny } from '../../control-plane/agents/ecosystems.mjs';
import { RUN, approve, frozen, repoRoot, has, hasnt, implement, lastGate, lines, pv, rebase, rrun, snap, ueSubmit, wr } from './risk-s1-lib.mjs';

const EF = 'src/App.Infrastructure/Migrations';
const MIG = `${EF}/20261211141055_AddMenu.cs`;
const DESIGNER = `${EF}/20261211141055_AddMenu.Designer.cs`;
const SNAPSHOT = `${EF}/AppDbContextModelSnapshot.cs`;
const FX = path.join(import.meta.dirname, '..', 'skills', 'fixtures', 'migrations', 'efcore');
const fx = (/** @type {string} */ f) => readFileSync(path.join(FX, f), 'utf8');
const DATA = lines('', '## Data', '', 'destructive: no');

/** The plan's scope without a tdd_exemption on PATHS (rrun gives every new path one). @param {string} d @param {string[]} paths */
function dropExemptions(d, paths) {
  const f = path.join(d, RUN, 'PLAN.md');
  const out = [];
  let cur = '';
  for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (l.startsWith('  - path: ')) cur = l.slice(10);
    if (l.startsWith('    tdd_exemption: ') && paths.includes(cur)) continue;
    out.push(l);
  }
  writeFileSync(f, out.join('\n'));
}

/** The config with `pipelines.<CLASS>.max_scope_paths` set, committed at the run's base. @param {string} d @param {string} cls @param {number} n */
function maxScope(d, cls, n) {
  const f = path.join(d, '.agents/config.yaml');
  const t = readFileSync(f, 'utf8').split('\n');
  const i = t.indexOf(`  ${cls}:`);
  assert.ok(i > 0, `no ${cls} block in the config`);
  const j = t.findIndex((l, k) => k > i && l.startsWith('    max_scope_paths:'));
  t[j] = `    max_scope_paths: ${n}`;
  writeFileSync(f, t.join('\n'));
  git(d, ['add', '.agents/config.yaml']); git(d, ['commit', '-q', '-m', 'project config']);
  rebase(d);
}

test('B-1: an EF Core migration under Migrations/, its model snapshot and a Liquibase changelog raise the migration signal, REVIEW_DATA with its focus, and make the tier full', () => {
  const d = rrun('CRITICAL', '');
  wr(d, MIG, fx('20261211141055_AddMenu.cs'));
  wr(d, SNAPSHOT, fx('AppDbContextModelSnapshot.cs'));
  wr(d, 'src/main/resources/db/changelog/db.changelog-master.yaml', 'databaseChangeLog:\n  - changeSet:\n      id: 1\n      author: a\n');
  wr(d, 'db/migrations/001_init.sql', 'create table t (id int);\n');
  const po = snap(d);
  has(po, `diff:${MIG}(**/Migrations/**)`);
  has(po, `diff:${SNAPSHOT}(**/Migrations/**)`);
  has(po, 'diff:src/main/resources/db/changelog/db.changelog-master.yaml(**/db/changelog/**)');
  has(po, 'diff:db/migrations/001_init.sql(**/migrations/**)');   // the config's own glob, unchanged
  has(po, `missing_flag.migration=diff:${MIG} needs PLAN.md data_change: yes`);
  assert.match(pv(po, 'gates'), /REVIEW_DATA/);
  has(po, 'focus.REVIEW_DATA.migration=missing');
  // one small migration file of a STANDARD run is never tier small (it was, before: the config globs are lower-case)
  const s = rrun('STANDARD', '');
  wr(s, MIG, 'x\n');
  assert.equal(pv(snap(s), 'tier'), 'full', 'a lone .NET migration is a risky change');
});

test('B-2, F2: an UNSUPPORTED migration report must list every changed migration, a C# one and its generated companions too (EF runs a designer file\'s partial class)', () => {
  const d = rrun('COMPLEX', `${MIG} ${DESIGNER} ${SNAPSHOT}`, DATA);
  frozen(d);
  // a destructive step hidden in the partial class of the designer file
  wr(d, DESIGNER, fx('20261211141055_AddMenu.Designer.cs').replace('#pragma warning disable 612, 618\n', '#pragma warning disable 612, 618\n        new MigrationBuilder("x").DropTable("Payments");\n'));
  wr(d, SNAPSHOT, fx('AppDbContextModelSnapshot.cs'));
  implement(d, MIG, fx('20261211141055_AddMenu.cs'));
  wr(d, `${RUN}/reviews/data-migration/REPORT.md`, '# Migration validation: LC\n\nstatus: UNSUPPORTED\n');
  wr(d, `${RUN}/reviews/data-migration/nofile.txt`, 'RESULT: UNSUPPORTED\n');
  expectMsg('a changed C# migration missing from the evidence', /the changed migration src\/App\.Infrastructure\/Migrations\/\S+ is not listed/, ueSubmit(d, 'migration', 'reviews/data-migration/nofile.txt'));
  wr(d, `${RUN}/reviews/data-migration/mig-only.txt`, `RESULT: UNSUPPORTED\nFILE: unsupported ${MIG}\n`);
  expectMsg('the designer file is left out', `the changed migration ${DESIGNER} is not listed`, ueSubmit(d, 'migration', 'reviews/data-migration/mig-only.txt'));
  wr(d, `${RUN}/reviews/data-migration/validator.txt`, `RESULT: UNSUPPORTED\nFILE: unsupported ${MIG}\nFILE: unsupported ${DESIGNER}\nFILE: unsupported ${SNAPSHOT}\n`);
  const ms = ueSubmit(d, 'migration', 'reviews/data-migration/validator.txt');
  assert.ok(ms.status === 0 && ms.out.includes('submitted: LC reviewer UNSUPPORTED gate=REVIEW_DATA'), `every changed migration listed: refused: ${ms.text}`);
});

test('B-3: a generated path is not counted against max_scope_paths; a hand-written file over the limit still is', () => {
  const d = rrun('COMPLEX', `${MIG} ${DESIGNER} ${SNAPSHOT}`, DATA);
  maxScope(d, 'COMPLEX', 2);   // impl.txt and the migration are the two code paths (impl_test.txt is a test); the designer file and the snapshot are not counted
  frozen(d);
  const e = rrun('COMPLEX', `${MIG} ${DESIGNER} src/App.Infrastructure/MenuRepository.cs`, DATA);
  maxScope(e, 'COMPLEX', 2);
  approve(e, 'plan', 'approve the plan');
  expectMsg('three code paths over a limit of two', 'this plan has 3 code paths (content, document, test, fixture and generated paths are not counted)', A(e, ['freeze', 'LC'], { bind: true }));
});

test('B-3: the generated globs of ecosystems.json and the data-design classifier agree: both EF Core companions are model descriptions, neither unanalyzed nor destructive', () => {
  const dotnet = loadEcosystems().ecosystems.find((/** @type {{ id: string }} */ x) => x.id === 'dotnet');
  const globs = /** @type {string[]} */ (dotnet.generated_paths);
  assert.ok(matchesAny(DESIGNER, globs) && matchesAny(SNAPSHOT, globs), `the generated globs: ${globs.join(' ')}`);
  assert.ok(!matchesAny(MIG, globs), 'the migration itself is no generated file');
  const r = classifyFiles([path.join(FX, '20261211141055_AddMenu.Designer.cs'), path.join(FX, 'AppDbContextModelSnapshot.cs')]);
  assert.deepEqual(r.files.map((f) => f.method), ['model-description', 'model-description']);
  assert.equal(r.unanalyzed, undefined);
  assert.equal(r.destructive, 'no');
});

test('B-3: SECRETS scans a generated file like any other', () => {
  const d = rrun('COMPLEX', `${MIG} ${DESIGNER}`, DATA);
  frozen(d);
  wr(d, DESIGNER, `${fx('20261211141055_AddMenu.Designer.cs')}// PLANTED_SECRET=ghs_TESTTOKEN0123456789\n`);
  implement(d, MIG, fx('20261211141055_AddMenu.cs'));
  must(d, ['secret-scan', 'LC']);
  const g = readFileSync(lastGate(d, 'SECRETS'), 'utf8');
  assert.match(g, /result: "?fail/);
  assert.ok(g.includes(DESIGNER), `the SECRETS record names the generated file: ${g}`);
});

test('B-5: a migration file needs no RED or GREEN, is not the implementation file a GREEN must change, and a migration still keeps REVIEW_DATA with its migration focus', () => {
  const sql = 'db/migrations/002_add.sql';
  const d = rrun('COMPLEX', `${sql} ${MIG}`, DATA);
  dropExemptions(d, [sql, MIG]);
  frozen(d);
  solo(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value', 'impl.txt,impl_test.txt');
  wr(d, sql, 'alter table t add column x int;\n');
  wr(d, MIG, fx('20261211141055_AddMenu.cs'));
  expectMsg('GREEN after a migration-only change', 'no implementation file changed since the RED record for impl.txt', A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { input: 'command: go test ./...\ntarget: impl.txt,impl_test.txt\ntest_durations: lookup returns the stored value=1\n' }));
  solo(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value', 'impl.txt,impl_test.txt');
  const h = accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED with no RED or GREEN for the migration files');
  assert.ok(h.text.includes(`note: no test asked for these migration files (ecosystems.json migration_files and generated_paths; REVIEW_DATA's migration focus proves them, A455): ${sql} ${MIG}`), `the exempted paths are named: ${h.text}`);
  const po = snap(d);
  assert.match(pv(po, 'gates'), /REVIEW_DATA/);
  has(po, 'focus.REVIEW_DATA.migration=missing');
  // the tests reviewer's mutation list leaves the C# migration out (the .NET rule claims *.cs, so it was a production file to mutate)
  const scan = JSON.parse(A(d, ['build-record', 'LC', 'scan', '--json']).out);
  assert.equal(scan.summary.files, 1, 'the C# migration is still scanned (for clock reads)');
  assert.deepEqual(scan.mutation_order, [], 'and not mutated');
});

test('B-5: a tracked test that names a migration of the plan scope is no sibling-test question', () => {
  const d = rrun('COMPLEX', '', DATA);
  wr(d, 'db/migrations/001_init.sql', 'create table t (id int);\n');
  wr(d, 'src/menu.js', 'export const menu = 1;\n');
  wr(d, 'tests/menu.test.js', "// reads db/migrations/001_init.sql and src/menu.js\n");
  commitAll(d, 'migration, code and a test that names both');
  rebase(d);
  const f = path.join(d, RUN, 'PLAN.md');
  writeFileSync(f, readFileSync(f, 'utf8').replace('scope:\n', 'scope:\n  - path: db/migrations/001_init.sql\n    criteria: [AC-1]\n  - path: src/menu.js\n    criteria: [AC-1]\n'));
  const nx = A(d, ['next', 'LC']).out;
  const lint = nx.split('\n').find((l) => l.startsWith('lint=scope_test_readers')) ?? '';
  assert.ok(lint.includes('tests/menu.test.js(src/menu.js)'), `the product file is still looked up: ${nx}`);
  assert.ok(!lint.includes('001_init.sql'), `the migration is looked up: ${lint}`);
  hasnt(lint, 'db/migrations');
});

test('F3: a file that only sits in a folder named like a migration, or any .sql file elsewhere, keeps its RED/GREEN demand', () => {
  const keep = ['src/Billing/Migration/AccountMigrationService.cs', 'tools/migration/convert_files.py', 'src/queries/report.sql', 'com/x/migration/Importer.java'];
  const d = rrun('COMPLEX', keep.join(' '), DATA);
  dropExemptions(d, keep);
  frozen(d);
  solo(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value', 'impl.txt,impl_test.txt');
  for (const p of keep) wr(d, p, 'x\n');
  solo(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value', 'impl.txt,impl_test.txt');
  const r = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  expectMsg('IMPLEMENTED without RED/GREEN for files the narrow set does not name', 'missing valid RED+GREEN', r);
  for (const p of keep) assert.ok(r.text.split('; note:')[0].includes(p), `${p} lost its test demand: ${r.text}`);   // the missing list, not a note line (A473)
  assert.ok(!r.text.includes('note: no test asked for these migration files'), r.text);
});

test('F1, F3: the narrow sets come from the trusted definition: one honest file per listed ecosystem is a migration file, and a run worktree\'s edited copy exempts nothing', () => {
  const d = realpathSync.native(rrun('COMPLEX', ''));
  commitAll(d, 'base');
  const ctxAt = (/** @type {string} */ dir, /** @type {string} */ script) => new Context({ env: cleanEnv({}), cwd: dir, scriptPath: script, stdout: { write() {} }, stderr: { write() {} } }, script);
  const main = ctxAt(d, path.join(d, '.agents/scripts/agent.sh'));
  const honest = [MIG, DESIGNER, SNAPSHOT, 'db/migrations/001_init.sql', 'migrations/2024-01-01-000000_x/up.sql', 'prisma/migrations/20240101_init/migration.sql',
    'src/main/resources/db/migration/V1__init.sql', 'src/main/resources/db/changelog/db.changelog-master.yaml', 'db/migrate/20240101000000_create_users.rb',
    'database/migrations/2024_01_01_000000_create_users_table.php', 'app/migrations/0001_initial.py', 'alembic/versions/abc123_add.py', 'migrations/20240101000000_add.js',
    'migrations/1700000000000-Add.ts', 'migrations/Migration20240101000000.ts', 'db/migrations/00001_add.go', 'migration/src/m20220101_000001_create_table.rs', 'priv/repo/migrations/20240101000000_add.exs'];
  for (const p of honest) assert.equal(migrationFile(main, p), true, `${p} is a migration file`);
  for (const p of ['src/Billing/Migration/AccountMigrationService.cs', 'tools/migration/convert_files.py', 'src/queries/report.sql', 'com/x/migration/Importer.java', 'src/Billing/Migrations/MigrationRunner.cs', 'src/App/Pay.cs'])
    assert.equal(migrationFile(main, p), false, `${p} is no migration file`);
  // a real run worktree whose tracked copy of the definition a role rewrote
  const wt = path.join(d, '.agents/local/worktrees/T-1');
  git(d, ['worktree', 'add', '-q', '-b', 'run/T-1', wt]);
  const f = path.join(wt, '.agents/ecosystems.json');
  const def = JSON.parse(readFileSync(f, 'utf8'));
  def.global.migration_files = ['src/**']; for (const e of def.ecosystems) { e.migration_files = ['src/**']; e.generated_paths = ['src/**']; }
  writeFileSync(f, JSON.stringify(def));
  const w = ctxAt(wt, path.join(wt, '.agents/scripts/agent.sh'));
  assert.equal(migrationFile(w, 'src/App/Pay.cs'), false, 'the worktree copy made a product file a migration file');
  assert.equal(generatedPath(w, 'src/App/Pay.cs'), false, 'the worktree copy made a product file generated');
  assert.equal(migrationFile(w, MIG), true, 'the trusted copy still applies in the worktree');
});

test('F6: at the verifier\'s submit the control plane does not let validate-verify ask a tdd_exemption for a migration file; a product path still needs one', () => {
  const d = rrun('COMPLEX', '');
  for (const k of ['verify-proof', 'plan-contract']) cpSync(path.join(repoRoot, 'skills', k), path.join(d, '.agents/skills', k), { recursive: true });
  const sql = 'db/migrations/002_add.sql';
  wr(d, `${RUN}/TASK.md`, '# Task: LC\n\n## Acceptance criteria\n- AC-1: the table has the column\n');
  const plan = (/** @type {string} */ extra) => `---\nscope:\n  - path: ${sql}\n    new: true\n    criteria: [AC-1]\n${extra}---\n# Plan: LC\n`;
  const cmd = 'grep -n "add column" db/migrations/002_add.sql';
  wr(d, `${RUN}/reports/VERIFY.md`, `# Verification: LC\n\n## Commands\n- \`${cmd}\` | exit=0\n  output: 1:alter table t add column x int;\n\n## AC coverage\n| AC | test | status | evidence |\n|---|---|---|---|\n| AC-1 | command: \`${cmd}\` | PASS | \`${cmd}\` exit=0; output: 1:alter table t add column x int; |\n\n## Scope\nverify-scope: exit=0\n\n## Design sync\ndesign-sync: SKIPPED (no design docs)\n\n## Runtime\nruntime: none (no runtime file in the fixture)\n\n## Pre-existing failures\nNone.\n\n## Failures\nNone.\n\nVerdict: PASS\n`);
  const ctxOf = () => new Context({ env: cleanEnv({}), cwd: d, scriptPath: path.join(d, '.agents/scripts/agent.sh'), stdout: { write() {} }, stderr: { write() {} } }, path.join(d, '.agents/scripts/agent.sh'));
  wr(d, `${RUN}/PLAN.md`, plan(''));
  const r = skillValidator(ctxOf(), 'LC', 'verifier', '', 'reports/VERIFY.md');
  assert.equal(r.rc, 0, `a migration file was asked a tdd_exemption: ${r.text}`);
  assert.match(r.text, /^PASS /);
  assert.equal(readFileSync(path.join(d, RUN, 'PLAN.md'), 'utf8'), plan(''), 'PLAN.md is not touched');
  // the same proof over a product file still needs its exemption
  wr(d, `${RUN}/PLAN.md`, plan('  - path: src/report.js\n    new: true\n    criteria: [AC-1]\n'));
  const p = skillValidator(ctxOf(), 'LC', 'verifier', '', 'reports/VERIFY.md');
  assert.equal(p.rc, 1); assert.match(p.text, /requires tdd_exemption/);
});

test('R1: a run worktree whose copy of the definition drops migration_paths, risky_paths and security_paths removes no glob from the wide sets (the union with the trusted copy)', () => {
  const d = realpathSync.native(rrun('COMPLEX', ''));
  commitAll(d, 'base');
  const ctxAt = (/** @type {string} */ dir) => new Context({ env: cleanEnv({}), cwd: dir, scriptPath: path.join(dir, '.agents/scripts/agent.sh'), stdout: { write() {} }, stderr: { write() {} } }, path.join(dir, '.agents/scripts/agent.sh'));
  const m = ctxAt(d);
  const wt = path.join(d, '.agents/local/worktrees/T-1');
  git(d, ['worktree', 'add', '-q', '-b', 'run/T-1', wt]);
  const f = path.join(wt, '.agents/ecosystems.json');
  const def = JSON.parse(readFileSync(f, 'utf8'));
  delete def.global.migration_paths; def.global.risky_paths = ['nothing-at-all']; def.global.security_paths = ['nothing-at-all']; def.global.ui_dirs = ['nothing-at-all'];
  for (const e of def.ecosystems) { delete e.migration_paths; e.risky_paths = []; e.manifests = ['nothing-at-all']; e.locks = []; e.settings = []; }
  writeFileSync(f, JSON.stringify(def));
  const w = ctxAt(wt);
  const words = (/** @type {string} */ s) => s.split(' ').filter((x) => x !== '');
  const M = 'src/App/Migrations/20261211141055_DropPayments.cs';
  assert.ok(pathMatches(M, migrationGlobs(w)), `the migration signal lost the EF migration: ${migrationGlobs(w)}`);
  const em = ecosystemSets(m); const ew = ecosystemSets(w);
  for (const k of /** @type {const} */ (['risky', 'dependency', 'ui', 'uiAmbiguous', 'uiDirs', 'uiConfig', 'migration'])) for (const g of words(em[k])) assert.ok(words(ew[k]).includes(g), `${k} lost ${g} in the worktree`);
  assert.ok(pathMatches(M, ew.risky), 'the EF migration is no longer risky (the tier)');
  assert.equal(ew.uiExclude, em.uiExclude, 'ui_exclude, which removes a signal, is the trusted list');
  for (const g of securityGlobs(m)) assert.ok(securityGlobs(w).includes(g), `security lost ${g}`);
  // a worktree copy can add a glob
  def.global.risky_paths = ['extra/**']; writeFileSync(f, JSON.stringify(def));
  assert.ok(words(ecosystemSets(ctxAt(wt)).risky).includes('extra/**'));
});

test('R4: the note that names the exempted migration files prints a path with control characters in git\'s c-quoted form', () => {
  const n = migrationExemptNote(['db/migrations/002_\x1bcadd\x07.sql', 'db/migrations/001_init.sql']);
  assert.doesNotMatch(n.slice(0, -1), /[\x00-\x1f\x7f]/, JSON.stringify(n));
  assert.ok(n.includes(': "db/migrations/002_\\033cadd\\a.sql" db/migrations/001_init.sql\n') || n.includes('db/migrations/001_init.sql "db/migrations/002_\\033cadd\\a.sql"\n'), JSON.stringify(n));
});

test('R4 fix round 3: the note prints a path raw unless it holds a control character, a double quote or a backslash: non-ASCII letters and spaces stay readable', () => {
  assert.ok(migrationExemptNote(['db/migrations/002_\u00e9.sql']).endsWith(': db/migrations/002_\u00e9.sql\n'), 'a non-ASCII letter prints raw');
  assert.ok(migrationExemptNote(['db/migrations/003 add menu.sql']).endsWith(': db/migrations/003 add menu.sql\n'), 'a space prints raw');
  assert.ok(migrationExemptNote(['db/migrations/004_\u0085x.sql']).endsWith(': "db/migrations/004_\\205x.sql"\n'), 'a C1 control character is escaped');
});

test('A464: a path is a latin1 byte string holding UTF-8: a letter whose UTF-8 has a byte of 0x80..0x9F prints raw; a real C1 or C0 control still quotes the path', async () => {
  const { cQuote } = await import('../../control-plane/agents/scripts/core/git.mjs');
  const u8 = (/** @type {string} */ t) => Buffer.from(t, 'utf8').toString('latin1');
  // s-cedilla is C5 9F, g-breve C4 9F, dotted capital I C4 B0, e-acute C3 A9: letters, printed as they are
  for (const n of ['db/Migrations/001_şema.sql', 'db/Migrations/002_ğ.sql', 'db/Migrations/003_İ.sql', 'db/Migrations/004_é.sql', 'db/Mşğİé/x.sql']) assert.equal(cQuote(u8(n)), u8(n), n);
  // a real C1 control (U+0085 is C2 85) and an ESC beside the same letters: quoted, every byte of 0x80 or more as octal
  assert.equal(cQuote(u8('db/ş\u0085.sql')), '"db/\\305\\237\\302\\205.sql"');
  assert.equal(cQuote(u8('db/ş\x1b.sql')), '"db/\\305\\237\\033.sql"');
  // review round 1 (N2): a character that can reorder or hide text quotes the path (raw on 34745c5a): line and paragraph separators, bidi controls, zero-width, BOM
  for (const c of ['\u2028', '\u2029', '\u202a', '\u202e', '\u2066', '\u2069', '\u200b', '\u200d', '\u200f', '\ufeff', '\u061c']) {
    const q = cQuote(u8(`db/a${c}b.sql`));
    assert.ok(q.startsWith('"db/a\\') && q.endsWith('b.sql"') && !/[^\x20-\x7e]/.test(q), `U+${c.charCodeAt(0).toString(16)}: ${JSON.stringify(q)}`);
    assert.ok(cQuote(`db/a${c}b.sql`).startsWith('"'), 'as a string of characters too');
  }
  // not UTF-8: the byte rule as before
  assert.equal(cQuote('db/\x9f.sql'), '"db/\\237.sql"');
  assert.ok(migrationExemptNote([u8('db/migrations/005_ş.sql')]).endsWith(`: ${u8('db/migrations/005_ş.sql')}\n`));
});
