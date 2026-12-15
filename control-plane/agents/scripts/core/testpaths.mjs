// @ts-check
// A456 (issue 488 C-5): THE test-path rule of the core. Before it, four lists disagreed (pathkind.mjs, its copy in gates.mjs, the worker-evidence check of gatecmd.mjs and
// signals.mjs strictTestPath), so `spec/models/menu_spec.rb` was product code, `App.Tests/MenuServiceShould.cs` was an implementation file for "GREEN changed an implementation
// file", and product `src/LoadTest.Core/Runner.cs` was test-like. One list now: the generic globs below (every ecosystem) plus the per-ecosystem `test_paths` of the TRUSTED
// ecosystem definition (signals.mjs trustedTestPaths: a test path loses its scope count and its TDD demand, so a run worktree's copy, which a role can edit, is never read).
// No ecosystem is named here: the layouts of an ecosystem are data. Readers:
//  - `testCodePath`: test CODE (the kind `test` of `test-path`, the scope count, the plan check, the sibling list, the tests review): a test glob, a code extension, never a manifest,
//    lock, configuration, risky path or migration file (a migration is proved by REVIEW_DATA, A455, and is no test whatever folder it is in).
//  - `testSidePath`: the test SIDE of a change for the GREEN-after-change check of worker-evidence: a test glob or a test-data folder (fixtures, testdata, snapshots, `test_*`
//    folders), whatever the extension, so that a change to test data alone is never "an implementation file changed".
//  - signals.mjs `strictTestPath` keeps its deliberately stricter generic part (A340: `ABTest.tsx` is product UI) and reads the same per-ecosystem data.
import { manifestFile, migrationFile, ecosystemSets, strictTestPath, trustedTestPaths } from './signals.mjs';
import { caseMatch, pathMatches } from './shellglob.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The generic test globs (agent.sh dialect: no `/` means any depth, `**` spans directories), unchanged by A456; the layouts of one ecosystem are its `test_paths`. */
export const TEST_PATH_GLOBS = '**/test/** **/tests/** **/__tests__/** *_test.* *.test.* *.spec.* test_*.* *Test.* *Tests.*';
/** Fixture and test-data folders (A362, A364). */
export const FIXTURE_GLOBS = '**/fixtures/** fixtures/** **/testdata/** testdata/** **/__snapshots__/** **/__fixtures__/**';
/**
 * Folders on the test side for the GREEN-after-change check only, never test code by themselves, whatever ecosystems the project has: `test_*` folders (`test_data/`, `test_utils/`),
 * any `spec/` folder, .NET test projects named `*.Tests`, and every folder whose name holds `Test.` or `Tests.` (`App.Tests.Common`, `Acme.UnitTests.Common`, `UnitTests.Shared`,
 * `MyTest.Utilities`) or `_test.`, `.test.`, `.spec.` (`foo_test.helpers`). The worker-evidence check took all of them before A456 (its expression crossed `/`); A456 review round 2 (B5): nothing that was test side there becomes an
 * implementation file, because a helper-only edit after RED would then pass as "an implementation file changed". The price is `src/LoadTest.Core/Runner.cs` (the audit's C-5
 * example, product) staying test side, as before A456: a change to it alone after RED is not taken as the fix (the strict side). A `spec/` folder of another ecosystem can hold
 * product files, such as an API description and its generated types, so it is no test-code glob.
 */
const TEST_DATA_DIRS = 'test_*/** **/test_*/** spec/** **/spec/** **/*.Tests/** **/*Tests.*/** **/*Test.*/** **/*_test.*/** **/*.test.*/** **/*.spec.*/**';

const CONFIG_NAMES = ['*lock*', '.env*', '*.env', 'Dockerfile*', 'docker-compose*', 'compose.*', 'Makefile', '*config*', '*.conf', '*.cfg', '*.ini', '*.toml', '*require*', '*constrain*', '*depend*', 'openapi*', 'swagger*', '*.proto', '*.graphql', '*.gql', '*.sql', '*.json', '*.yaml', '*.yml', '*.xml', '*.properties', '.*rc'];
const CODE_EXT = ['*.js', '*.jsx', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.py', '*.go', '*.rs', '*.java', '*.kt', '*.rb', '*.php', '*.cs', '*.swift', '*.sh', '*.scala', '*.ex', '*.exs'];
const TEST_FILE_NAMES = ['*_test.*', '*.test.*', '*.spec.*', 'test_*.*', '*Test.*', '*Tests.*'];
const CODE_NAMES = [...CODE_EXT, ...TEST_FILE_NAMES];

/** Every test glob: the generic ones and the per-ecosystem `test_paths` of the trusted definition. @param {Context} ctx @returns {string} */
export function testPathGlobs(ctx) {
  const eco = trustedTestPaths(ctx);
  return eco === '' ? TEST_PATH_GLOBS : `${TEST_PATH_GLOBS} ${eco}`;
}

/** Does a test glob match the path (no other condition)? @param {Context} ctx @param {string} p */
export function testPathMatch(ctx, p) { return pathMatches(p, testPathGlobs(ctx)); }

/**
 * `test_code_path PATH`: test code. A test glob matches, the definition is readable, it is no manifest, lock, settings, risky or migration file, and the name is code: a code extension,
 * or a test file name. A test named after its subject (`lock.test.js`, `sleep.config.test.js`, `block.test.js`) is a test: a name pattern such as *lock* or *config* excludes manifests
 * and settings, not code that follows a test naming convention (A276). @param {Context} ctx @param {string} p
 */
export function testCodePath(ctx, p) {
  const b = p.slice(p.lastIndexOf('/') + 1);
  if (!testPathMatch(ctx, p)) return false;
  const eco = ecosystemSets(ctx);
  if (!eco.loaded) return false;
  if (pathMatches(p, `${eco.risky} ${eco.dependency} ${ctx.config().get('review.risky_paths', '')}`)) return false;
  // A456 T9, the order of the kinds: a migration shape outside every test folder is a migration (REVIEW_DATA proves it, A455), never test code; under a test folder (the
  // migrations of a Rails engine's `test/dummy` app, a test project's own schema) it stays test: it is a fixture of the tests, never applied to a product database
  if (migrationFile(ctx, p) && !testFolderPath(ctx, p)) return false;
  const testNamed = TEST_FILE_NAMES.some((g) => caseMatch(g, b)) && CODE_EXT.some((g) => caseMatch(g, b));
  if (!testNamed && CONFIG_NAMES.some((g) => caseMatch(g, b))) return false;
  return CODE_NAMES.some((g) => caseMatch(g, b));
}

/** Under a test FOLDER: a test glob that names a folder (one ending in a slash and two stars: tests, a .Tests project, spec/support), not a file-name glob. @param {Context} ctx @param {string} p */
export function testFolderPath(ctx, p) { return pathMatches(p, testPathGlobs(ctx).split(' ').filter((g) => g.endsWith('/**')).join(' ')); }

/** The test side of a change (GREEN-after-change, gatecmd.mjs): a test glob or a fixture / test-data folder, any extension. @param {Context} ctx @param {string} p */
export function testSidePath(ctx, p) { return testPathMatch(ctx, p) || pathMatches(p, `${FIXTURE_GLOBS} ${TEST_DATA_DIRS}`); }

/**
 * A473 (issues 516 and 517): why the worker-evidence check asks no RED and no GREEN of a scope path without a plan `tdd_exemption`: `migration` (signals.mjs `migrationFile`, A455),
 * `manifest` (signals.mjs `manifestFile`: a build manifest has no assertion that could fail; checked before test code, so `App.Tests.slnx` is a manifest), `test` (test code and test
 * helpers, proved through the RED and GREEN of the product path they cover: `testCodePath` AND the stricter signals.mjs `strictTestPath` (A340), so a product file with a test-like
 * name or folder, `app/api/test/route.ts`, `ABTest.tsx`, `scripts/test_deploy.sh`, `lib/test_mode.py`, keeps its demand), or '' when the path needs its own cycle. Every set is read
 * from the trusted definition. @param {Context} ctx @param {string} p @returns {'' | 'migration' | 'test' | 'manifest'}
 */
export function evidenceExemptKind(ctx, p) {
  if (migrationFile(ctx, p)) return 'migration';
  if (manifestFile(ctx, p)) return 'manifest';
  if (testCodePath(ctx, p) && strictTestPath(ctx, p)) return 'test';
  return '';
}
