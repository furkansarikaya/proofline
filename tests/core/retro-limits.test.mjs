// @ts-check
// U8 review: `proofline retro` on very large inputs must not crash (a spread of a huge array into Math.min or Math.max throws RangeError) and must stay quick: one live ledger of 300000 rows
// (the file limit is 64 MiB) and 20000 runs in one report.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { sandbox } from './frontend-lib.mjs';
import { tgzBuffer } from '../lib/tarmake.mjs';

const sb = sandbox();
const T0 = 1760349600;
const row = (/** @type {number} */ i, /** @type {number} */ t, /** @type {string} */ ev) => `seq=${i} prev=- event=${ev} role=lead from=- to=- digest=- ts=2025-10-13T10:00:00Z epoch=${T0 + t} detail=x\n`;
/** @param {string} name */
function project(name) {
  const d = sb.mkrepo(name);
  mkdirSync(`${d}/.agents/scripts`, { recursive: true });
  writeFileSync(`${d}/.agents/config.yaml`, 'proofline_version: 0.0.192\n');
  writeFileSync(`${d}/.agents/scripts/agent.sh`, '#!/bin/sh\n');
  return d;
}

test('one live ledger of 300000 rows is reported', () => {
  const d = project('big');
  mkdirSync(`${d}/.agents/runs/BIG`, { recursive: true });
  const parts = [];
  for (let i = 1; i <= 300000; i++) parts.push(row(i, i % 7000, i === 1 ? 'start' : 'handoff:IMPLEMENTED'));
  writeFileSync(`${d}/.agents/runs/BIG/LEDGER.log`, parts.join(''));
  const r = sb.pl(d, ['retro', 'BIG']);
  assert.equal(r.status, 0, r.text.slice(0, 600));
  assert.match(r.out, /BIG \(open\)/);
  assert.match(r.out, /time: task 116\.7 min/);
});

test('20000 runs in one report', () => {
  const d = project('many');
  for (let i = 0; i < 20000; i++) { mkdirSync(`${d}/.agents/runs/R-${i}`, { recursive: true }); writeFileSync(`${d}/.agents/runs/R-${i}/LEDGER.log`, row(1, i, 'start') + row(2, i + 60, 'handoff:DONE')); }
  const r = sb.pl(d, ['retro']);
  assert.equal(r.status, 0, r.text.slice(0, 600));
  assert.match(r.out, /all runs \(20000 runs: 20000 with a ledger/);
  assert.match(r.out, /wall 334\.3 min/);
  assert.match(r.out, /more bytes: proofline retro --full/);
});

// A417 (issue 410 AC-1): the GH-48 archive (143,917,070 bytes, 182 MB inflated) was `archive-too-large` and every ledger number read `n/r`. The archive is streamed now: an archive that
// inflates past the former whole-file limit (64 MiB) is read, and the numbers are the GH-48 ledger's own (tests/fixtures/retro/GH-48.LEDGER.log is that run's LEDGER.log, unchanged).
test('the GH-48 ledger inside an archive that inflates past 64 MiB: wall, first pass, rework, fix rounds, approvals and waits are read, no archive-too-large', () => {
  const d = project('gh48');
  const ledgerText = readFileSync(new URL('../fixtures/retro/GH-48.LEDGER.log', import.meta.url), 'latin1');
  mkdirSync(`${d}/.agents/local/archive/GH-48`, { recursive: true });
  // a build copy under scratch/ (70 MiB of zeros: small on disk, large inflated) before the ledger, as the writer of 0.0.235 copied it, and a screenshot after it
  writeFileSync(`${d}/.agents/local/archive/GH-48/GH-48-20261201T163434Z.tar.gz`, tgzBuffer([
    { name: 'GH-48/', type: '5' }, { name: 'GH-48/scratch/v2-prev.tar', data: Buffer.alloc(70 * 1024 * 1024) },
    { name: 'GH-48/LEDGER.log', data: ledgerText }, { name: 'GH-48/reviews/visual-proof/screenshots/en-partial-light-phone.png', data: Buffer.alloc(300 * 1024, 7) },
  ]));
  const r = sb.pl(d, ['retro', 'GH-48', '--full']);
  assert.equal(r.status, 0, r.text.slice(0, 600));
  assert.doesNotMatch(r.out, /archive-too-large|unreadable/);
  for (const want of [
    'sources: 0 live and 1 archived ledgers',
    'time: task 356.5 min; first pass 85.2 min (24%), rework 252.8 min (71%), after the last gate 18.4 min (5%)',
    'fix rounds: 4 (ledger); reopens: 0',
    'user waits: 37 (total 331.3 min, longest 88.2 min), unanswered 3',
    'waive requested 31, granted 28',
    'granted by source: prompt_capture 36 (answered by the user 36)',
  ]) assert.ok(r.out.includes(want), `missing: ${want}\n${r.out}`);
  assert.match(r.out, /^GH-48 +done +COMPLEX +356\.5 +85\.2 +252\.8 +18\.4 +4 +0 /m);
});
