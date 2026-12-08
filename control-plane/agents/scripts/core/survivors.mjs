// @ts-check
// A408 (issue 402 AC-1): the mutants a tests review ran and its surviving mutants, in the gate record. When the review loop reaches its round cap the question lists each survivor by its
// finding id and one sentence, and ONE waiver approval of one survivor id, recorded with `waive --group`, covers exactly the survivors of that record (the request lists them; nothing else:
// not a flaky or unmeasured test, not the not-mutated row of A402, never SECRETS or SECURITY, which are other gates and never waivable).
import { readFileSync } from 'node:fs';
import { fileLines, gateField } from './records.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** One line of record text: the bytes of the UTF-8 text as a latin1 string, without quotes, bars, backslashes or control characters, at most 200 characters. @param {unknown} s */
const flat = (s) => Buffer.from(String(s ?? ''), 'utf8').toString('latin1').replace(/[\x00-\x1f\x7f"|\\]+/g, ' ').replace(/ +/g, ' ').trim().slice(0, 200);

/** A repository-relative product file as a unit names it (A433). */
const UNIT_FILE = /^[A-Za-z0-9_.@#+/-]{1,200}$/;

/**
 * The gate record lines of a tests review (record writes them): `mutants:` (the claim mutants killed and survived, the unit mutants run, from findings.json), one `mutant:` line per claim
 * (`AC-n|outcome|the one-sentence mutant`) and one `survivor:` line per blocking row whose finding text starts with the id of a confirmed hollow finding (`F001: ...`), only when findings.json names the record's fingerprint:
 * `REVIEW_TESTS-n|F001|<the one-sentence summary of its surviving mutant>`. A hollow finding with no row of its own is not listed (it is then waived on its own). No findings.json: no lines.
 * @param {string} dir the run folder @param {string[]} rows the record's finding rows `id|severity|path|finding|evidence` @param {string} fingerprint the record's content fingerprint @returns {string[]}
 */
export function testReviewMutantLines(dir, rows, fingerprint) {
  let doc; try { doc = JSON.parse(readFileSync(`${dir}/reviews/test-trust/tests/findings.json`, 'utf8')); } catch { return []; }
  if (typeof doc?.fingerprint !== 'string' || doc.fingerprint !== fingerprint) return []; // a findings.json of another tree (or none named) is not this review's: no lines
  const diff = doc?.scope?.diff;
  const claims = Array.isArray(diff?.claims) ? diff.claims : [];
  const unit = Number.isInteger(diff?.mutants_run) ? diff.mutants_run : 0;
  const killed = claims.filter((/** @type {any} */ c) => c?.outcome === 'killed').length;
  /** @type {string[]} */ const out = [`mutants: "${claims.length} claim mutant(s) (${killed} killed, ${claims.length - killed} survived), ${unit} unit mutant(s) run"`];
  for (const c of claims) out.push(`mutant: "${flat(c?.ac)}|${flat(c?.outcome)}|${flat(c?.mutant)}"`);
  const taken = new Set();
  for (const f of Array.isArray(doc?.findings) ? doc.findings : []) {
    const sm = f?.observed?.surviving_mutants;
    if (f?.kind !== 'hollow' || f?.verdict !== 'confirmed' || !Array.isArray(sm) || sm.length === 0 || !/^F[0-9]{3,}$/.test(String(f?.id))) continue;
    const row = rows.find((r) => { const c = r.split('|'); return c[1] === 'blocking' && !taken.has(c[0]) && new RegExp(`^${f.id}(:| )`).test(c[3] ?? ''); });
    if (row === undefined) continue;
    const id = row.split('|')[0];
    taken.add(id);
    out.push(`survivor: "${id}|${f.id}|${flat(sm[0]?.summary) || flat(row.split('|')[3])}"`);
    // A433 (issue 447 AC-4): the product file of the mutated unit (`file:name`), so that `next` can tell a survivor on code the fix round did not change
    const unit = String(f?.observed?.unit ?? '');
    const file = unit.includes(':') ? unit.slice(0, unit.lastIndexOf(':')) : '';
    if (UNIT_FILE.test(file) && !file.split('/').some((x) => x === '' || x === '.' || x === '..')) out.push(`survivor_unit: "${id}|${file}"`);
  }
  return out;
}

/**
 * The surviving mutants a REVIEW_TESTS record lists: `{ id, text }` for each `survivor:` line whose id is a blocking finding of that same record (`text`: `F001: <summary>`). [] for any other gate.
 * @param {Context} ctx @param {string} rec @returns {Array<{ id: string, text: string }>}
 */
export function recordSurvivors(ctx, rec) {
  if (rec === '' || gateField(ctx, rec, 'gate') !== 'REVIEW_TESTS') return [];
  const lines = fileLines(ctx, rec);
  const blocking = new Set(lines.filter((l) => l.startsWith('finding: ')).map((l) => l.slice('finding: '.length).split('|')).filter((p) => p[1] === 'blocking').map((p) => p[0]));
  /** @type {Array<{ id: string, text: string }>} */ const out = [];
  for (const l of lines) {
    const m = /^survivor: "([^|"]+)\|([^|"]+)\|([^"]*)"$/.exec(l);
    if (m && blocking.has(m[1]) && !out.some((s) => s.id === m[1])) out.push({ id: m[1], text: `${m[2]}: ${m[3]}` });
  }
  return out;
}

/**
 * A433 (issue 447 AC-4): the product file of each surviving mutant a REVIEW_TESTS record lists (`survivor_unit:` lines, written from findings.json at record time): finding id -> file.
 * @param {Context} ctx @param {string} rec @returns {Map<string, string>}
 */
export function recordSurvivorUnits(ctx, rec) {
  /** @type {Map<string, string>} */ const out = new Map();
  if (rec === '' || gateField(ctx, rec, 'gate') !== 'REVIEW_TESTS') return out;
  for (const l of fileLines(ctx, rec)) {
    const m = /^survivor_unit: "([^|"]+)\|([^|"]+)"$/.exec(l);
    if (m && !out.has(m[1])) out.set(m[1], m[2]);
  }
  return out;
}
