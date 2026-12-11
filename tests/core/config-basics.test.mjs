// @ts-check
// U5 (A374, issue 338): the shipped config.yaml is split into a BASICS part (the few settings a user is expected to change) and an ADVANCED part, without a key or a value changing;
// `proofline doctor --config` lists the basics read-only from a built-in list (never from banners, so a project file without them works). Absolute expectations.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../lib/tempdir.mjs';
import { configLines } from '../../control-plane/agents/scripts/core/config.mjs';
import { DB_DEFAULTS_BEFORE } from '../../control-plane/agents/scripts/core/commands/data.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { doctorCommand } from '../../control-plane/agents/scripts/core/doctor.mjs';
import { BASIC_KEYS, basicsLines } from '../../control-plane/agents/scripts/core/configbasics.mjs';
import { USAGE_LINES } from '../../control-plane/agents/scripts/core/cliusage.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const shipped = readFileSync(path.join(root, 'control-plane/agents/config.yaml'), 'latin1');
const old = readFileSync(path.join(import.meta.dirname, 'golden/config/shipped-0.0.195.cfg'), 'latin1');
const BASICS = '# ===== BASICS: the few settings a user is expected to change =====';
const ADVANCED = '# ===== ADVANCED: defaults for the control plane; change only with a decision (A-record) =====';
/** @param {string} t the parsed keys and values, the version line left out (it moves with every release) */
const parsed = (t) => configLines(t).filter((l) => !l.startsWith('proofline_version=')).sort();

/** A386 (issue 370): the two Codex sandbox keys retired on purpose since 0.0.195; a project file that still has them is accepted and doctor names them */
const RETIRED = ['codex.sandbox.network=', 'codex.sandbox.local_server='];
const kept = (/** @type {string[]} */ ls) => ls.filter((l) => !RETIRED.some((r) => l.startsWith(r)));
/** Keys added since 0.0.195 on purpose, each with its decision; no existing key is renamed, moved or changed by them. A423: the bound of the fix rounds a failing SECRETS gate alone opens */
const ADDED = ['review.max_secrets_fix_rounds=2'];
const withoutAdded = (/** @type {string[]} */ ls) => ls.filter((l) => !ADDED.includes(l));
/** Values changed since 0.0.195 on purpose, each with its decision; the key stays where it was. A452 (issue 488): the two default lists of the database guard (`proofline upgrade` moves a project that still holds the 0.0.195 value) */
const CHANGED = ['database.clients=', 'database.migrate_commands='];
const keyOnly = (/** @type {string[]} */ ls) => ls.map((l) => (CHANGED.find((c) => l.startsWith(c)) ?? l));
test('the shipped config parses to exactly the keys and values of 0.0.195 (no key renamed, moved or changed), but the two keys A386 retired, the keys added since and the two values A452 changed', () => {
  for (const a of ADDED) assert.ok(parsed(shipped).includes(a), `the added key ${a} is not in the shipped config`);
  assert.deepEqual(keyOnly(withoutAdded(parsed(shipped))), keyOnly(kept(parsed(old))));
  for (const c of CHANGED) {
    assert.notEqual(parsed(shipped).find((l) => l.startsWith(c)), parsed(old).find((l) => l.startsWith(c)), `${c} is listed as changed but has its 0.0.195 value`);
    assert.deepEqual(DB_DEFAULTS_BEFORE[/** @type {'database.clients'} */ (c.slice(0, -1))], [/** @type {string} */ (parsed(old).find((l) => l.startsWith(c))).slice(c.length)], `${c}: the 0.0.195 value is the earlier default the upgrade replaces`);
  }
  assert.equal(configLines(shipped).length, kept(configLines(old)).length + ADDED.length);
  assert.equal(parsed(old).length - kept(parsed(old)).length, 2, 'the 0.0.195 text had both retired keys');
});

test('the shipped config has the two banners once, BASICS first, and every basic key sits in the BASICS part', () => {
  const lines = shipped.split('\n');
  assert.equal(lines.filter((l) => l === BASICS).length, 1);
  assert.equal(lines.filter((l) => l === ADVANCED).length, 1);
  const b = lines.indexOf(BASICS); const a = lines.indexOf(ADVANCED);
  assert.ok(b >= 0 && a > b);
  const basicPart = configLines(lines.slice(b, a).join('\n'));
  const advPart = configLines(lines.slice(a).join('\n'));
  for (const [key] of BASIC_KEYS) assert.ok(basicPart.some((l) => l.startsWith(`${key}=`)), `${key} is not in the BASICS part`);
  // each top-level block is in one place
  const top = (/** @type {string[]} */ ls) => new Set(ls.map((l) => /** @type {string} */ (l.split(/[.=]/)[0])));
  const advTop = top(advPart);
  for (const k of top(basicPart)) assert.ok(!advTop.has(k), `block ${k} is in both parts`);
});

test('every built-in basic key exists in the shipped config and has a one-line meaning', () => {
  const have = new Set(configLines(shipped).map((l) => l.slice(0, l.indexOf('='))));
  assert.ok(BASIC_KEYS.length >= 8 && BASIC_KEYS.length <= 20);
  for (const [key, meaning] of BASIC_KEYS) {
    assert.ok(have.has(key), `${key} is not a shipped key`);
    assert.ok(meaning.length > 10 && !meaning.includes('\n'), key);
  }
});

test('basicsLines: now, default and meaning per key; a key the project lacks says the default applies; a changed value is marked', () => {
  const user = ['runtime.lead=codex', 'commands.test=npm test', 'output_cap_bytes=6000'];
  const def = ['runtime.lead=claude', 'runtime.worker=claude', 'commands.test=', 'output_cap_bytes=6000'];
  const out = basicsLines(user, def).join('\n');
  assert.match(out, /^runtime\.lead: codex \(default claude, changed\) .+$/m);
  assert.match(out, /^runtime\.worker: not in your file, the default applies \(default claude\) .+$/m);
  assert.match(out, /^commands\.test: npm test \(default empty, changed\) .+$/m);
  assert.match(out, /^output_cap_bytes: 6000 \(default 6000\) .+$/m);
  assert.ok(basicsLines(user, null).some((l) => l.startsWith('runtime.lead: codex (shipped default not found)')));
});

/** @param {string} cfgText @param {string} [home] */
function doctorConfig(cfgText, home = root) {
  const d = tempDir('basics');
  mkdirSync(path.join(d, '.agents/scripts'), { recursive: true });
  writeFileSync(path.join(d, '.agents/config.yaml'), cfgText);
  writeFileSync(path.join(d, '.agents/scripts/agent.sh'), '');
  /** @type {Buffer[]} */ const out = [];
  const io = { env: { PL_HOME: home, PATH: process.env.PATH ?? '' }, cwd: d, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => out.push(b) } };
  const ctx = new Context(/** @type {any} */ (io), path.join(d, '.agents/scripts/agent.sh'));
  const status = doctorCommand(ctx, ['--config']);
  ctx.flush();
  assert.equal(readFileSync(path.join(d, '.agents/config.yaml'), 'utf8'), cfgText, 'read-only');
  return { status, out: Buffer.concat(out).toString('utf8') };
}

test('doctor --config lists only the basics of a project config that has no banner, read-only, with the advanced pointer', () => {
  const r = doctorConfig('runtime:\n  lead: codex\ncommands:\n  test: npm test\nreview:\n  risky_paths: "x/**"\n');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^runtime\.lead: codex \(default claude, changed\)/m);
  assert.match(r.out, /^commands\.test: npm test \(default empty, changed\)/m);
  assert.ok(!r.out.includes('risky_paths'), 'an advanced key is not listed');
  assert.match(r.out, /Everything else is advanced/);
  assert.match(r.out, /codex\.sandbox\.failover/);
  assert.match(r.out, /not from the banners/);
});

test('doctor --config without the shipped copy (no PL_HOME) still lists the project values', () => {
  const r = doctorConfig('runtime:\n  lead: codex\n', '');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^runtime\.lead: codex \(shipped default not found\)/m);
});

test('proofline help names doctor --config', () => {
  assert.ok(USAGE_LINES.some((l) => l.includes('--config')));
});
