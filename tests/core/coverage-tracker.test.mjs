// @ts-check
// A427 (issue #427): with `tasks.adapter: github` and no --tasks-dir, product-spec's check-coverage and trace and task-author's validate-task read the tasks through the
// project's tracker adapter (`cli task-adapter github list`, the core run as a child, as the scripts run in an installed project). The issues are copies of the forms of
// proofline-site's #32 and #49 (a `Source:` line naming the PRD `site`), #53 (a `PRD: site` line) and an issue with a `prd: site` field. gh is a fake on the child's PATH,
// outside every temporary folder (A401): no test reaches a real gh.
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { newRepo, repo } from '../lib/harness.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { joinPath, nodeFake, toolRoot } from './run6-lib.mjs';

const COV = path.join(repo, 'skills/product-spec/scripts/check-coverage.mjs');
const TRACE = path.join(repo, 'skills/product-spec/scripts/trace.mjs');
const VALIDATE = path.join(repo, 'skills/task-author/scripts/validate-task.mjs');

const PRD = ['# PRD: site', '', '## Functional requirements', '', '- FR-1: The home page lists the products.', '- FR-2: The product page shows the price.',
  '- FR-3: The contact form sends a message.', '- FR-4: The site has a privacy page.', '', '## Non-functional requirements', '', '- NFR-1: Every page loads in under 2 s on 4G.', ''].join('\n');

/** An issue body in the template's sections. @param {string} head the PRD form line(s) @param {string[]} acs criterion lines */
const body = (head, acs) => ['## Goal', '', 'Ship part of the site.', '', '## Context', '', head, '', '## Acceptance criteria', '', ...acs, '', '## Risks', '', '- none', ''].join('\n');
const ISSUES = [
  { number: 32, title: 'Home and product pages', state: 'CLOSED', body: body("Source: the product owner's split of the PRD `site`", [
    '- AC-1: the page shows the Covers: marker text of the old copy as plain prose', '- AC-3: the home page lists every product', '  Covers: FR-1', '- AC-4: the product page shows the price', '  Covers: FR-2']) },
  { number: 49, title: 'Contact form', state: 'CLOSED', body: body("Source: the product owner's split of the PRD `site`", ['- AC-1: the form sends the message', '  Covers: FR-3']) },
  { number: 53, title: 'Privacy page', state: 'OPEN', body: body('PRD: site', ['- AC-2: the privacy page exists at /privacy', '  Feasibility: checked the router', '  Covers: FR-4']) },
  { number: 60, title: 'Page speed', state: 'OPEN', body: `---\nprd: site\n---\n\n${body('', ['- AC-1: every page loads in under 2 s on the 4G profile', '  Covers: NFR-1'])}` },
];

/** A project with tasks.adapter github, the PRD, no task file, and a fake gh on PATH answering `issue list` from issues.json. @param {{ adapter?: string }} [o] */
function project(o = {}) {
  const dir = realpathSync.native(newRepo());
  const f = path.join(dir, '.agents/config.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^ {2}adapter: markdown\n/m, `  adapter: ${o.adapter ?? 'github'}\n`));
  mkdirSync(path.join(dir, 'docs/product/site'), { recursive: true });
  writeFileSync(path.join(dir, 'docs/product/site/PRD.md'), PRD);
  const st = path.join(toolRoot, `cov-${path.basename(dir)}`);
  const bin = path.join(st, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(st, 'issues.json'), JSON.stringify(ISSUES));
  const src = `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const st = ${JSON.stringify(st)}; const a = process.argv.slice(2);
appendFileSync(st + '/gh.calls', a.join(' ') + '\\n');
if (a[0] === '--version') { process.stdout.write('gh version 2\\n'); process.exit(0); }
if (a[0] === 'auth') process.exit(0);
if (a[0] === 'issue' && a[1] === 'list') {
  if (existsSync(st + '/fail')) { process.stderr.write('HTTP 502: Bad Gateway (https://api.github.com/graphql)\\n'); process.exit(1); }
  if (existsSync(st + '/garbage')) { process.stdout.write('<html>not json</html>'); process.exit(0); }
  process.stdout.write(readFileSync(st + '/issues.json')); process.exit(0);
}
process.exit(1);
`;
  if (process.platform === 'win32') nodeFake(bin, 'gh', src);
  else { writeFileSync(path.join(st, 'gh.mjs'), src); writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(st, 'gh.mjs')}" "$@"\n`); chmodSync(path.join(bin, 'gh'), 0o755); }
  /** @param {string} script @param {string[]} args */
  const node = (script, args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: joinPath(bin, process.env.PATH), PROOFLINE_PLATFORM: 'github', AGENT_ROLE: 'lead' } });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  return {
    dir, st,
    calls: () => (existsSync(path.join(st, 'gh.calls')) ? readFileSync(path.join(st, 'gh.calls'), 'utf8') : ''),
    issues: (/** @type {any[]} */ list) => writeFileSync(path.join(st, 'issues.json'), JSON.stringify(list)),
    coverage: (/** @type {string[]} */ ...a) => node(COV, ['site', ...a]),
    trace: (/** @type {string[]} */ ...a) => node(TRACE, a),
    validate: (/** @type {string[]} */ ...a) => node(VALIDATE, a),
    done: () => { rmSync(dir, { recursive: true, force: true }); rmSync(st, { recursive: true, force: true }); },
  };
}

/** Every file of the project with its size and time, .git left out (nothing may be written). @param {string} dir */
function tree(dir) {
  return readdirSync(dir, { recursive: true }).map(String).filter((p) => !p.startsWith('.git')).sort().map((p) => { const s = statSync(path.join(dir, p)); return `${p} ${s.isFile() ? s.size : 'd'} ${s.mtimeMs}`; });
}

test('AC-1: check-coverage without --tasks-dir reads the issues through the github adapter, finds the three PRD forms and exits 0, writing no file', () => {
  const t = project();
  try {
    const before = tree(t.dir);
    const r = t.coverage();
    assert.equal(r.status, 0, r.out + r.err);
    assert.equal(r.out, ['FR-1: GH-32 AC-3', 'FR-2: GH-32 AC-4', 'FR-3: GH-49 AC-1', 'FR-4: GH-53 AC-2', 'NFR-1: GH-60 AC-1', ''].join('\n'));
    assert.match(t.calls(), /^issue list --state all --limit 2001 --json number,title,state,url,body$/m);
    assert.deepEqual(tree(t.dir), before, 'a file was written in the project');
  } finally { t.done(); }
});

test('AC-2: an issue that names no PRD, or another PRD, is not counted: its requirement alone is NOT COVERED, exit 1', () => {
  const t = project();
  try {
    writeFileSync(path.join(t.dir, 'docs/product/site/PRD.md'), PRD.replace('- FR-4: The site has a privacy page.', '- FR-4: The site has a privacy page.\n- FR-5: The site has a sitemap.'));
    t.issues([...ISSUES,
      { number: 70, title: 'Sitemap', state: 'OPEN', body: body('Part of the site work.', ['- AC-1: the sitemap lists every page', '  Covers: FR-5']) },
      { number: 71, title: 'Sitemap of another product', state: 'OPEN', body: body('PRD: other', ['- AC-1: the sitemap lists every page', '  Covers: FR-5']) },
      { number: 72, title: 'Another split', state: 'OPEN', body: body("Source: the split of the PRD `shop`", ['- AC-1: the sitemap lists every page', '  Covers: FR-5']) }]);
    const r = t.coverage();
    assert.equal(r.status, 1, r.out + r.err);
    assert.deepEqual(r.out.split('\n').filter((l) => l.includes('NOT COVERED')), ['FR-5: NOT COVERED: no task criterion covers it and it is not deferred']);
    assert.doesNotMatch(r.out, /GH-7[012]/);
  } finally { t.done(); }
});

test('AC-3: a gh that fails or returns unreadable data is a named tracker read failure, exit 2, and no requirement is printed NOT COVERED', () => {
  for (const what of ['fail', 'garbage']) {
    const t = project();
    try {
      writeFileSync(path.join(t.st, what), '');
      const r = t.coverage();
      assert.equal(r.status, 2, r.out + r.err);
      assert.match(r.err, /^check-coverage: the github tracker could not be read: .+; no requirement was judged$/m);
      if (what === 'fail') assert.match(r.err, /HTTP 502/);
      assert.doesNotMatch(r.out + r.err, /NOT COVERED/);
      const tr = t.trace('FR-2');
      assert.equal(tr.status, 2);
      assert.match(tr.err, /^trace: the github tracker could not be read/m);
    } finally { t.done(); }
  }
});

test('AC-4: trace FR-2 prints the issue and criterion that cover it; validate-task finds depends_on GH-49 on the tracker and still reports an id it does not have', () => {
  const t = project();
  try {
    const r = t.trace('FR-2');
    assert.match(r.out.replaceAll('\\', '/'), /^FR-2 \(docs\/product\/site\/PRD\.md:\d+\): The product page shows the price\.$/m);
    assert.match(r.out, /^ {2}task GH-32 \(GH-32\)$/m);
    assert.match(r.out, /^ {4}AC-4: the product page shows the price Covers: FR-2$/m);
    assert.doesNotMatch(r.out, /task: none linked/);
    mkdirSync(path.join(t.dir, '.agents/local/draft'), { recursive: true });
    const task = (/** @type {string} */ dep) => ['# Task: GH-80 — Checkout', '', '---', `depends_on: ${dep}`, '---', '', '## Goal', '', 'Pay.', '', '## Context', '', 'c', '',
      '## Acceptance criteria', '', '- AC-1: the checkout returns a receipt', '- AC-2: a declined card shows the reason', '- AC-3: the order is stored', '',
      '## Out of scope', '', '- refunds', '', '## Constraints', '', '- none', '', '## Risks', '', '- none', '', '## Suggested class', '', 'STANDARD — one flow', '', '## Verification commands', '', '- `npm test`', ''].join('\n');
    const f = path.join(t.dir, '.agents/local/draft/GH-80-checkout.md');
    writeFileSync(f, task('GH-49'));
    const ok = t.validate(f);
    assert.doesNotMatch(ok.err, /depends_on id "GH-49" matches no task/);
    assert.equal(ok.status, 0, ok.err);
    writeFileSync(f, task('GH-49, GH-99'));
    const bad = t.validate(f);
    assert.equal(bad.status, 1);
    assert.match(bad.err, /^error: depends_on id "GH-99" matches no task in .* or the github tracker$/m);
    assert.doesNotMatch(bad.err, /"GH-49"/);
    writeFileSync(path.join(t.st, 'fail'), '');
    const down = t.validate(f);
    assert.equal(down.status, 1);
    assert.match(down.err, /^error: depends_on id "GH-49" matches no task in .* and cannot be checked on the tracker: the github tracker could not be read: .*HTTP 502/m);
    // fix round 1: an id the task folders have is found there first; an unreadable tracker then changes nothing (gitlab, jira, linear, mcp, or github offline)
    mkdirSync(path.join(t.dir, '.agents/tasks/todo'), { recursive: true });
    writeFileSync(path.join(t.dir, '.agents/tasks/todo/T-7.md'), '# Task: T-7 — local\n\n## Goal\n\ng\n');
    const local = path.join(t.dir, '.agents/tasks/todo/GH-81-local.md');
    writeFileSync(local, task('T-7'));
    const before = t.calls();
    const loc = t.validate(local);
    assert.equal(loc.status, 0, loc.err);
    assert.doesNotMatch(loc.err, /cannot be checked/);
    assert.equal(t.calls(), before, 'the tracker was asked for an id the task folder has');
  } finally { t.done(); }
});

test('review round 2: a tracker without a list operation (gitlab) is named as such; nothing is judged and an id the task folder has still passes', () => {
  const t = project({ adapter: 'gitlab' });
  try {
    const r = t.coverage();
    assert.equal(r.status, 2);
    assert.match(r.err, /^check-coverage: the gitlab tracker cannot be read: the gitlab adapter has no `list` operation \(limits A427\.1\); no requirement was judged$/m);
    assert.doesNotMatch(r.out + r.err, /NOT COVERED|usage:/);
    mkdirSync(path.join(t.dir, '.agents/tasks/todo'), { recursive: true });
    writeFileSync(path.join(t.dir, '.agents/tasks/todo/T-7.md'), '# Task: T-7 — local\n\n## Goal\n\ng\n');
    const f = path.join(t.dir, '.agents/tasks/todo/T-8.md');
    writeFileSync(f, '# Task: T-8 — x\n\n---\ndepends_on: T-7, GL-5\n---\n\n## Goal\n\ng\n');
    const v = t.validate(f);
    assert.match(v.err, /^error: depends_on id "GL-5" matches no task in .* and cannot be checked on the tracker: the gitlab adapter has no `list` operation \(limits A427\.1\)$/m);
    assert.doesNotMatch(v.err, /"T-7"|usage:/);
    assert.equal(t.calls(), '');
  } finally { t.done(); }
});

test('AC-5: --tasks-dir, or tasks.adapter markdown, reads only the directory and makes no tracker call', () => {
  const t = project();
  try {
    mkdirSync(path.join(t.dir, 'tasks-copy'), { recursive: true });
    writeFileSync(path.join(t.dir, 'tasks-copy/T-1.md'), '# Task: T-1 — all\n\n---\nprd: site\n---\n\n## Acceptance criteria\n\n- AC-1: everything ships\n  Covers: FR-1, FR-2, FR-3, FR-4, NFR-1\n');
    const r = t.coverage('--tasks-dir', 'tasks-copy');
    assert.equal(r.status, 0, r.out + r.err);
    assert.match(r.out, /^FR-1: T-1 AC-1$/m);
    const tr = t.trace('FR-1', '--tasks-dir', 'tasks-copy');
    assert.match(tr.out, /task T-1 /);
    const f = path.join(t.dir, 'tasks-copy/T-2.md');
    writeFileSync(f, '# Task: T-2 — x\n\n---\ndepends_on: GH-49\n---\n\n## Goal\n\ng\n');
    assert.match(t.validate(f, '--tasks-dir', 'tasks-copy').err, /depends_on id "GH-49" matches no task in /);
    assert.equal(t.calls(), '', 'a tracker call was made');
  } finally { t.done(); }
  const m = project({ adapter: 'markdown' });
  try {
    const r = m.coverage();
    assert.equal(r.status, 1);
    assert.match(r.out.replaceAll('\\', '/'), /no task in \.agents\/tasks has front matter prd: site/);
    const f = path.join(m.dir, 'T-3.md');
    writeFileSync(f, '# Task: T-3 — x\n\n---\ndepends_on: GH-49\n---\n\n## Goal\n\ng\n');
    assert.match(m.validate(f).err, /depends_on id "GH-49" matches no task in /);
    assert.equal(m.calls(), '', 'a tracker call was made');
  } finally { m.done(); }
});

test('fix rounds 1 and 2: validate-task never runs a control plane outside a real git checkout of the task (a planted .agents above it, a planted .git folder or file)', () => {
  const top = realpathSync.native(tempDir('planted-'));
  try {
    mkdirSync(path.join(top, '.agents/scripts'), { recursive: true });
    writeFileSync(path.join(top, '.agents/config.yaml'), 'tasks:\n  adapter: github\n');
    const mark = path.join(top, 'RAN');
    writeFileSync(path.join(top, '.agents/scripts/proofline-core.mjs'), `require('node:fs').writeFileSync(${JSON.stringify(mark)}, 'x');\n`.replace("require('node:fs')", "(await import('node:fs'))"));
    const proj = path.join(top, 'proj');
    mkdirSync(path.join(proj, 'tasks'), { recursive: true });
    spawnSync('git', ['init', '-q', proj]);
    // security round 2: a planted empty `.git` folder, and a `.git` file naming no repository, are not a checkout (git rejects both)
    mkdirSync(path.join(top, 'fakedir/.git'), { recursive: true });
    mkdirSync(path.join(top, 'fakefile'), { recursive: true });
    writeFileSync(path.join(top, 'fakefile/.git'), 'gitdir: /nonexistent\n');
    mkdirSync(path.join(top, 'fakedir/.agents'), { recursive: true }); cpSync(path.join(top, '.agents'), path.join(top, 'fakedir/.agents'), { recursive: true });
    mkdirSync(path.join(top, 'fakefile/.agents'), { recursive: true }); cpSync(path.join(top, '.agents'), path.join(top, 'fakefile/.agents'), { recursive: true });
    writeFileSync(path.join(top, '.git'), 'gitdir: /nonexistent\n');
    for (const dir of [proj, path.join(top, 'loose'), path.join(top, 'fakedir'), path.join(top, 'fakefile')]) {
      mkdirSync(path.join(dir, 'tasks'), { recursive: true });
      const f = path.join(dir, 'tasks/T-1.md');
      writeFileSync(f, '# Task: T-1 — x\n\n---\ndepends_on: GH-49\n---\n\n## Goal\n\ng\n');
      const r = spawnSync(process.execPath, [VALIDATE, f], { encoding: 'utf8' });
      assert.match(r.stderr, /depends_on id "GH-49" matches no task in /);
      assert.ok(!existsSync(mark), `the planted control plane ran for ${dir}`);
    }
  } finally { rmSync(top, { recursive: true, force: true }); }
});
