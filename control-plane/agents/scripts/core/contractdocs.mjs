// @ts-check
// A497 (issue 550, review round 1): a design document that reviewers and the verifier check the code against (a contract) never changes unreviewed. A contract the plan scope names is bound
// by the gates; this module holds the rest: after CODE_DONE an existing contract outside the plan scope keeps the text it had when the run started, and only lines added at its end pass (A424).
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { fail } from './errors.mjs';
import { baselineEntries, baselineFingerprint } from './fingerprint.mjs';
import { git, sortUnique, zNames } from './git.mjs';
import { authorizedPath, gatesEnforced, ledgerRows, planScope, sectionValue } from './records.mjs';
import { designDocPaths } from './scope.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** A finding text that states drift between a design document and the code. */
export const DRIFT_TEXT = /KNOWLEDGE_DRIFT|design-sync drift:/i;

/** Is P a contract: the architecture, data model or API document of the config, or a file under docs/design/? Not the UI design documents (DESIGN.md, the surfaces) and not an ADR. @param {Context} ctx @param {string} p */
export function contractDocument(ctx, p) {
  const cfg = ctx.config();
  const named = ['architecture', 'data_model', 'api'].map((k) => cfg.get(`design_docs.${k}`, '')).filter((v) => v !== '');
  if (named.includes(p)) return true;
  const adr = cfg.get('design_docs.adr_dir', '').replace(/\/$/, '');
  return p.startsWith('docs/design/') && p !== 'docs/design/DESIGN.md' && !designDocPaths(ctx).includes(p) && !(adr !== '' && p.startsWith(`${adr}/`));
}

/** The rule applies to a run whose gates passed and are enforced. @param {Context} ctx @param {string} dir */
const ruled = (ctx, dir) => sectionValue(ctx, dir, 'execution', 'state') === 'CODE_DONE' && gatesEnforced(ctx, dir);
/** @param {string | Buffer} b */
const sha = (b) => createHash('sha256').update(b).digest('hex');

/**
 * What the file REL held when the run started: its hash when it differed from the commit then (the baseline), else its text at the base commit; null when it did not exist.
 * @param {Context} ctx @param {string} dir @param {string} rel @returns {{ hash: string } | { text: string } | null}
 */
function original(ctx, dir, rel) {
  const hash = baselineFingerprint(ctx, 'tracked', rel, dir) || baselineFingerprint(ctx, 'untracked', rel, dir);
  if (hash !== '') return hash === 'missing' ? null : { hash };
  const r = git(ctx, ['cat-file', 'blob', `${sectionValue(ctx, dir, 'repository', 'base_sha')}:${rel}`]);
  return r.status === 0 ? { text: r.out } : null;
}

/** Does NOW hold the original text, unchanged or (markdown) with lines added after its last line end? @param {{ hash: string } | { text: string }} was @param {Buffer} now @param {string} rel */
function kept(was, now, rel) {
  const adds = /\.md$/i.test(rel);
  if ('text' in was) {
    const lf = (/** @type {string} */ s) => s.replace(/\r\n/g, '\n');   // a checkout may write the committed text with CRLF
    const a = lf(was.text); const b = lf(now.toString('latin1'));
    return a === b || (adds && (a === '' || a.endsWith('\n')) && b.startsWith(a));
  }
  if (sha(now) === was.hash) return true;
  if (!adds) return false;
  const h = createHash('sha256');
  if (h.copy().digest('hex') === was.hash) return true;
  for (let i = 0, n = now.indexOf(10); n >= 0; i = n + 1, n = now.indexOf(10, i)) { h.update(now.subarray(i, n + 1)); if (h.copy().digest('hex') === was.hash) return true; }
  return false;
}

/** Is NOW, byte for byte, what REL held when the run started? @param {Context} ctx @param {string} dir @param {string} rel @param {Buffer} now */
export function asAtStart(ctx, dir, rel, now) {
  const was = original(ctx, dir, rel);
  return was !== null && ('text' in was ? was.text === now.toString('latin1') : was.hash === sha(now));
}

/** The bytes of the regular file REL, null when there is none. @param {Context} ctx @param {string} rel */
function held(ctx, rel) { try { return lstatSync(fsAt(ctx.root, rel)).isFile() ? readFileSync(fsAt(ctx.root, rel)) : null; } catch { return null; } }

/** Is REL a contract outside the plan scope that existed when the run started, in a run past CODE_DONE? @param {Context} ctx @param {string} dir @param {string} rel */
export function boundContract(ctx, dir, rel) {
  if (!ruled(ctx, dir) || !contractDocument(ctx, rel)) return false;
  const sc = planScope(ctx, dir);
  return !(sc.ok && authorizedPath(sc.rows, rel)) && original(ctx, dir, rel) !== null;
}

/** Does a write that leaves NEXT in the bound contract REL keep its text? 'append' adds to what the file holds, null is a write that cannot be read. @param {Context} ctx @param {string} dir @param {string} rel @param {Buffer | 'append' | null} next */
export function contractKept(ctx, dir, rel, next) {
  const was = original(ctx, dir, rel);
  const now = next === 'append' ? held(ctx, rel) : next;
  return was === null || (now !== null && (next !== 'append' || /\.md$/i.test(rel)) && kept(was, now, rel));
}

/** The bound contracts whose text is no longer the one the run started with (changed, shortened or gone). @param {Context} ctx @param {string} dir @returns {string[]} */
export function movedContractDocs(ctx, dir) {
  if (!ruled(ctx, dir)) return [];
  const base = sectionValue(ctx, dir, 'repository', 'base_sha');
  const r = git(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '--diff-filter=a', '-z', base, '--']);
  if (r.status !== 0) fail(`git could not compare the working tree with the run's base commit ${base}, so a change of a design contract cannot be ruled out (A497)`);
  return sortUnique([...zNames(r.out), ...baselineEntries(ctx, dir).map((e) => e[1])])
    .filter((p) => boundContract(ctx, dir, p) && !contractKept(ctx, dir, p, held(ctx, p)));
}

/** Where the fix of a contract outside the plan scope goes. @param {string} id @param {string} docs */
export const contractWay = (id, docs) => `agent.sh amend ${id} with fix_scope ${docs} and plan_change: yes (an amendment and refreeze put the document into the plan scope, the implementer corrects it and the gates run again); or a follow-up task that the completion report names`;

/** @param {Context} ctx @param {string} id @param {string} dir @returns {string} why the contracts of the run are not as they were, '' when they are */
export function contractProblem(ctx, id, dir) {
  const m = movedContractDocs(ctx, dir);
  return m.length === 0 ? '' : `the text of ${m.join(', ')} was changed after CODE_DONE; reviewers check the code against this design contract and the plan scope does not name it, so nobody reviewed the change (A497). Put its text back as it was when the run started (lines added at the end of a markdown document may stay). A correction then goes into this run: ${contractWay(id, m.join(','))}`;
}

/** The drift the last `knowledge-done` recorded as an open follow-up (`knowledge-followup` rows, written after its own row). @param {Context} ctx @param {string} dir @returns {string[]} */
export function driftFollowUps(ctx, dir) {
  const last = ledgerRows(ctx, dir, 'knowledge-done').pop();
  return last === undefined ? [] : ledgerRows(ctx, dir, 'knowledge-followup').filter((r) => r.seq > last.seq).map((r) => r.detail);
}
