// @ts-check
// Issue 370 item 6: the paths a task names in backticks are counted as scope paths only when they are repository files. A page address (a URL, a host path, a route
// such as `/login` or `/api/users` that is no file of the repository) and a build output (a path git ignores, such as `dist/app.js` under a `dist/` line of
// .gitignore) are not: they raise no Allowed scope question and no split question. A real repository path outside the Allowed scope still does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AB, bnew, binstall, fakes, gOk, mkdirSync, mktask, put, summaryOf, writeFileSync } from './batch-lib.mjs';

const task = (/** @type {string} */ context) => `# Task: W-1 — web task\n\n## Goal\n\nIt works.\n\n## Context\n\n${context}\n\n## Acceptance criteria\n\n- AC-1: the page shows three rows\n\n## Out of scope\n\n- Other.\n\n## Constraints\n\n- POSIX sh.\n\n## Risks\n\n- None.\n\n## Suggested class\n\nSTANDARD because it is small.\n\n## Allowed scope\n\n- \`src/\`\n`;

test('page addresses and build outputs in backticks are not scope paths; a repository path outside the Allowed scope still is', () => {
  const F = fakes(); const dir = bnew();
  writeFileSync(`${dir}/.gitignore`, 'dist/\n.next/\n');
  mkdirSync(`${dir}/public`, { recursive: true }); writeFileSync(`${dir}/public/robots.txt`, 'x\n');
  put(`${dir}/.agents/tasks/W-1.md`, task('Changes `src/page.js` so `/login` and `/api/users` answer, as on `//cdn.example.com/lib.js` and `example.com/docs/page.html`; the build writes `dist/app.js` and `.next/server/page.js`. The file `/public/robots.txt` and `lib/x.js` change too.'));
  mktask(dir, 'W-2', 'STANDARD');
  gOk(dir, ['add', '-A']); gOk(dir, ['commit', '-qm', 'tasks']);
  binstall(dir, { remote: false });
  const r = AB(F, dir, ['batch-plan', 'W-1', 'W-2']);
  assert.equal(r.status, 0, r.text);
  const q = summaryOf(dir).split('\n').find((l) => l.includes('[W-1, scope]')) ?? '';
  const named = (/outside it:(.*?)\. The plan/.exec(q)?.[1] ?? '').trim().split(' ');
  assert.deepEqual(named.sort(), ['/public/robots.txt', 'lib/x.js'], `only the repository paths outside the Allowed scope are asked about: ${q}`);
});

test('a task whose only extra names are page addresses gets no split question even over the class limit', () => {
  const F = fakes(); const dir = bnew();
  let routes = ''; for (let i = 1; i <= 18; i++) routes += ` \`/page${i}/view\``;
  put(`${dir}/.agents/tasks/W-3.md`, task(`Changes \`src/page.js\` for the routes${routes}.`).replace(/\n## Allowed scope\n\n- `src\/`\n/, ''));
  gOk(dir, ['add', '-A']); gOk(dir, ['commit', '-qm', 'tasks']);
  binstall(dir, { remote: false });
  const r = AB(F, dir, ['batch-plan', 'W-3']);
  assert.equal(r.status, 0, r.text);
  assert.ok(!summaryOf(dir).includes('[W-3, split]'), 'routes were counted as code paths');
});
