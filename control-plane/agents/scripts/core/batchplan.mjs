// @ts-check
// `batch-plan [--replace] <ID...|all>` (A157, A200, A202; A225): order the tasks (depends_on, priority), leave out what a batch must not run, ask the questions the
// plans would raise at freeze (plan-lint), write .agents/local/batch/SUMMARY.md, order.tsv, lint.tsv, paths.tsv and accept.tsv, and request the `batch` approval.
// The same approved batch that is not finished is continued instead (nothing written, no new approval); --replace plans anew.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { BUILTIN, adapterExists, runTaskAdapter } from './adapters/index.mjs';
import { MCP_WAIT } from './adapters/mcp.mjs';
import { batchApproval, sharedDirOf } from './approvals.mjs';
import { requestApproval, requireLead, shown } from './approve.mjs';
import { BATCH_EXC_HEADING } from './exceptionsapproval.mjs';
import { exceptionLineHash, exceptionLineIssues, exceptionLines } from './testreview.mjs';
import { ecosystemRowsOwn } from './ecodata.mjs';
import { fail } from './errors.mjs';
import { projectRestoreDefs, scopeEcosystems } from './deprestore.mjs';
import { git } from './git.mjs';
import { sha256File, sha256 as sha256Text } from './hash.mjs';
import { isFile } from './paths.mjs';
import { PathKinds } from './pathkind.mjs';
import { readBytes, textLines } from './records.mjs';
import { asciiLower } from './shellglob.mjs';
import { scopeEntries, scopeEntryCovers, taskType } from './taskfile.mjs';
import { DOWNLOAD_OPTIONS, DOWNLOAD_QUESTION, DOWNLOAD_REQUIRED, downloadSourceLines, PLUG_LINE, agentCall, answerLetter, saysAllRecommended, bdOf, bid, deriveState, mdFiles, nextReport, tfile, tid } from './batch.mjs';
import { now } from './clock.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { lintState } from './configset.mjs';
import { lintWarning } from './commandsprop.mjs';
import { codexRoles, permissionLine, sandboxPermission } from './codexsandbox.mjs';
import { DOC_PREF_RULE, SPLIT_PREF_RULE, describeStanding, docPreference, docPreferenceCovers, readStanding, splitPreferenceBound } from './standing.mjs';
import { BATCH_SIBLING_COVER } from './siblingscope.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const rd = (/** @type {string} */ f) => readBytes(f) ?? '';
const lt = (/** @type {string} */ text) => textLines(text);

/** `cls_of FILE`: the class word of the `## Suggested class` section. @param {string} text */
function clsOf(text) {
  let g = false;
  for (const l of lt(text)) {
    if (/^## Suggested class[ \t\n\v\f\r]*$/.test(l)) { g = true; continue; }
    if (l.startsWith('## ')) g = false;
    if (g) { const m = /(TRIVIAL|STANDARD|COMPLEX|CRITICAL)/.exec(l); if (m) return m[1]; }
  }
  return '';
}
/**
 * `deps_of FILE` (A355): the depends_on front matter value, comma-joined. The value is an inline list (`[A, "B"]` or `A, B`, a `[` list may continue on the next lines up to
 * its `]`), a block list (`- A` lines under the key), with a trailing `# comment` or a remark in parentheses (a value that is only parenthesised is a list); every word that
 * is an ID (letters, digits, `_`, `-`) is a dependency. The words none, null and na, and n/a, say there is none.
 * @param {string} text
 */
export function depsOf(text) {
  let fm = false; let inKey = false; let open = false;
  /** @type {string[]} */ const words = [];
  const take = (/** @type {string} */ v) => {
    let t = v.replace(/#.*$/, '').trim();
    if (/^\([^()]*\)$/.test(t)) t = t.slice(1, -1);
    t = t.replace(/\([^)]*\)/g, ' ').replace(/\bn\/a\b/gi, ' ');
    for (const w of t.matchAll(/[A-Za-z0-9][A-Za-z0-9_-]*/g)) words.push(w[0]);
    if (t.includes('[')) open = !t.includes(']');
    else if (open && t.includes(']')) open = false;
  };
  const rows = lt(text);
  for (let i = 0; i < rows.length; i++) {
    const l = rows[i];
    if (i > 0 && l.startsWith('## ')) break;
    if (/^---[ \t\n\v\f\r]*$/.test(l)) { if (inKey) break; fm = !fm; continue; }
    if (!fm) continue;
    if (open) {
      // an open `[` list ends at the next key or the closing `---`: what is left of it is read as written
      if (/^[A-Za-z_][\w-]*:/.test(l)) open = false; else { take(l); continue; }
    }
    if (inKey) {
      const m = /^[ \t]*-[ \t]+(.*)$/.exec(l);
      if (m) { take(m[1]); continue; }
      if (/^[ \t]*(#.*)?$/.test(l)) continue;
      break;
    }
    if (l.startsWith('depends_on:')) { take(l.slice('depends_on:'.length)); inKey = true; }
  }
  return [...new Set(words.filter((w) => !/^(none|null|na)$/i.test(w)))].join(',');
}
/** `prio_of FILE` (A202): front matter `priority: high|medium|low` as a rank (1 high, 2 medium, 3 low); medium when absent. @param {string} text */
function prioOf(text) {
  let fm = false;
  const rows = lt(text);
  for (let i = 0; i < rows.length; i++) {
    const l = rows[i];
    if (i > 0 && l.startsWith('## ')) break;
    if (/^---[ \t\n\v\f\r]*$/.test(l)) { fm = !fm; continue; }
    if (fm && l.startsWith('priority:')) {
      const v = asciiLower((l.split(/[ \t]+/)[1] ?? '')).replace(/["']/g, '');
      return v === 'high' ? 1 : v === 'low' ? 3 : 2;
    }
  }
  return 2;
}
/**
 * `lint_paths FILE`: the repository paths a task names in backticks, sorted and unique. Issue 370 item 6: a page address is not a path of the repository (a URL or a
 * host path `//cdn.example.com/x.js`, `example.com/page` whose first segment looks like a host name and is no folder of the repository, a route `/login` or `/api/users`
 * whose path under the root does not exist: a leading `/` names a repository file only when that file exists), nor is a build output (a path git ignores, such as
 * `dist/app.js` under a `dist/` line of .gitignore; one `git check-ignore` for all names). A repository path that does not exist yet still counts (a new file).
 * @param {Context} ctx @param {string} text
 */
function lintPaths(ctx, text) {
  /** @type {Set<string>} */ const out = new Set();
  for (const l of lt(text)) {
    for (const m of l.matchAll(/`[^` ]*`/g)) {
      const p = m[0].replace(/`/g, '');
      if (!/^[A-Za-z0-9_./@-]+$/.test(p)) continue;
      if (/:\/\/|^-|^[.]+$|^\/\//.test(p)) continue;
      if (!(/\//.test(p) || /[.][A-Za-z][A-Za-z0-9]{0,4}$/.test(p))) continue;
      if (p.startsWith('/') && !existsSync(`${ctx.root}${p}`)) continue;
      const head = p.split('/')[0];
      if (p.includes('/') && /^[A-Za-z0-9-]+([.][A-Za-z0-9-]+)*[.][A-Za-z]{2,}$/.test(head) && !existsSync(fsAt(ctx.root, head))) continue;
      out.add(p);
    }
  }
  const all = [...out];
  if (all.length > 0) {
    const r = git(ctx, ['check-ignore', '--', ...all.map((p) => p.replace(/^\/+/, ''))]);
    if (r.status === 0) for (const ig of r.out.split('\n')) for (const p of all) if (ig !== '' && p.replace(/^\/+/, '') === ig) out.delete(p);
  }
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
/** The headings whose bullets list the files a task changes (A355): `Expected scope`, and the older `Allowed scope` and `Scope` (exact). */
const SCOPE_LISTS = /** @type {Array<[string, boolean]>} */ ([['Expected scope', true], ['Allowed scope', true], ['Scope', false]]);
/** The entries of the task's scope lists, sorted and unique: the ONLY source of what two tasks share (A355). @param {string} text */
function scopeList(text) {
  /** @type {Set<string>} */ const out = new Set();
  for (const [h, prefix] of SCOPE_LISTS) for (const e of scopeEntries(text, h, prefix)) out.add(e);
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
/**
 * The binding of a task's pre-flight answers (A355): the sha256 of its scope list and the sha256 of its whole task file but for the `**Status:**` line and the completion-report
 * blocks (so a Goal, a criterion, a risk or a Context that grows is a different task), joined by a tab; '' for a task without a scope list, which binds nothing.
 * @param {string} text
 */
export function scopeBinding(text) {
  const l = scopeList(text);
  if (l.length === 0) return '';
  const rows = lt(text);
  /** @type {string[]} */ const keep = [];
  let status = false;
  for (let i = 0; i < rows.length; i++) {
    const ln = rows[i];
    // a report block is left out only when its BEGIN:<id> has an END:<id> later; an unterminated or mismatched block stays in the hash (a task that grew is a different task)
    const m = /^<!-- COMPLETION-REPORT:BEGIN:([^ ]+) -->[ \t]*$/.exec(ln);
    if (m) {
      const end = rows.findIndex((x, j) => j > i && x.replace(/[ \t]+$/, '') === `<!-- COMPLETION-REPORT:END:${m[1]} -->`);
      if (end > i) { i = end; continue; }
    }
    // only the header `**Status:**` line (the first one) is not part of the task
    if (!status && /^\*\*Status:\*\*/.test(ln)) { status = true; continue; }
    keep.push(ln.replace(/[ \t]+$/, ''));
  }
  return `${sha256Text(l.join('\n'))}\t${sha256Text(keep.join('\n'))}`;
}

/** Is the section HEAD of the text present with at least one non-empty line? @param {string} text @param {string} head */
function sectionFilled(text, head) {
  let g = false; let f = false;
  for (const l of lt(text)) {
    if (l.startsWith('## ')) { g = l.slice(3) === head; continue; }
    if (g && l !== '') f = true;
  }
  return f;
}
/** The first non-empty line of the `## Suggested class` section, 90 bytes. @param {string} text */
function classWhy(text) {
  let g = false;
  for (const l of lt(text)) {
    if (/^## Suggested class[ \t\n\v\f\r]*$/.test(l)) { g = true; continue; }
    if (l.startsWith('## ')) g = false;
    if (g && /[^\s]/.test(l)) return l.slice(0, 90);
  }
  return '';
}

/**
 * A412 (issue 402): the words of a task that rule a new dependency OUT ("No new dependency", "without new dependencies or packages", "do not add a new dependency"; proofline-site GH-46 and
 * GH-47 say so). They are cut from the line before DEP_RE reads it, so only the rest of the line can raise the question: "no new dependency on X; this adds a new library" is still asked.
 */
const NO_DEP_RE = /(^|[^a-z])(no|without|not (add|introduce|install)|never (add|introduce|install)|(do|does|must|should|will)( not|n't) (add|introduce|install|need|require))( any| a| an)?( new| extra| additional| further)?( runtime| third-party| external)? (depend(ency|encies)|librar(y|ies)|packages?|modules?)( or (librar(y|ies)|packages?|modules?))?/gi;
/** Whether a line of a task implies a new dependency (A200, A412). @param {string} l */
export function impliesDependency(l) { return DEP_RE.test(l.replace(NO_DEP_RE, '$1')); }
const DEP_RE = /(new|add(s|ed|ing)?|introduc(e|es|ed|ing)|install(s|ed|ing)?|upgrade|bump)[^.]{0,40}(depend(ency|encies)|librar(y|ies)|package|module|crate|gem)|npm (i|install) |pip install|go get |cargo add|yarn add|pnpm add/i;
// A377 (issue 338 U4, the deferred part of A366.1): the criteria-count rule of skills/task-author/scripts/validate-task.mjs (AC_MIN, AC_MAX and its parse:
// HTML comments removed, the `## Acceptance criteria` section, lines `AC-<n>:` with an optional `-` or `*` bullet). A skill is installable alone, so the rule is
// repeated here and tests/core/batch-criteria-count.test.mjs compares both. A warning in the batch summary only, never a refusal or a question.
export const AC_MIN = 3, AC_MAX = 6;
// The parse is written out by hand: the validator's patterns (`<!--[\s\S]*?-->`, `^## (.+?)\s*$`) backtrack, and their cost grows with the square of a line
// or of the comment openers (A377 review: a 78 KB `## a<spaces>x` line took 14.6 s). Each helper below gives the same result in one pass.
/** The text without its closed HTML comments, as `/<!--[\s\S]*?-->/g` removes them. @param {string} t */
function withoutComments(t) {
  let out = ''; let pos = 0;
  for (;;) {
    const i = t.indexOf('<!--', pos);
    if (i < 0) break;
    const j = t.indexOf('-->', i + 4);
    if (j < 0) break; // an unclosed comment: the regex matches nothing from here on
    out += t.slice(pos, i); pos = j + 3;
  }
  return out + t.slice(pos);
}
const LINE_END = /[\r\u2028\u2029]/; // what `.` of the heading pattern does not match inside a line
/** The heading name of a line as `/^## (.+?)\s*$/` reads it, or null. @param {string} l */
function headingOf(l) {
  if (!l.startsWith('## ') || l.length === 3) return null;
  const rest = l.slice(3);
  const name = rest.trimEnd(); // trimEnd removes exactly the characters of `\s`
  if (name === '') return LINE_END.test(rest[0]) ? null : rest[0]; // all whitespace: `.+?` takes one character, `\s*` the rest
  return LINE_END.test(name) ? null : name;
}
/** Whether a line starts like `/^(?:[-*]\s+)?AC-(\d+):/`. @param {string} l */
function isCriterion(l) {
  let i = 0;
  if (l[0] === '-' || l[0] === '*') {
    i = 1;
    while (i < l.length && /\s/.test(l[i])) i++;
    if (i === 1) return false;
  }
  if (!l.startsWith('AC-', i)) return false;
  let k = i + 3;
  while (k < l.length && l[k] >= '0' && l[k] <= '9') k++;
  return k > i + 3 && l[k] === ':';
}
/** The number of acceptance criteria of a task file, counted as validate-task.mjs counts them. @param {string} text @returns {number} */
export function criteriaCount(text) {
  let g = false; let n = 0;
  for (const l of withoutComments(text).split(/\r?\n/)) {
    const h = headingOf(l);
    if (h !== null) { g = h === 'Acceptance criteria'; continue; }
    if (g && isCriterion(l)) n++;
  }
  return n;
}
/** The warning line for a count outside AC_MIN..AC_MAX, '' inside it or for none (no criteria is already a pre-flight question). @param {number} n */
export function criteriaCountWarning(n) {
  if (n === 0 || (n >= AC_MIN && n <= AC_MAX)) return '';
  return `the task has ${n} acceptance criteri${n === 1 ? 'on' : 'a'}; ${AC_MIN} to ${AC_MAX} outcome-focused criteria are expected (${n > AC_MAX ? 'group them by outcome or split the task' : 'state each observable outcome with a number, a path or an exact message'}); this is a warning, not a stop`;
}

const VAGUE = /(^|[^a-z])(better|nicer|improve[sd]?|faster|good|clean(er)?|appropriate(ly)?|as needed|user-friendly|robust|properly|etc|and so on|reasonable|intuitive|nice)([^a-z]|$)/;

/**
 * `lint_task ID FILE CLASS` (A200): the questions a plan would raise at freeze, read from the task file alone (the plan does not exist yet). Rows: id, kind, text, options
 * (a|b|c), recommended letter, param. The recommended option is always the safe one (split, a test, no new dependency, criteria rewritten, class kept).
 * @param {Context} ctx @param {PathKinds} pk @param {string} id @param {string} file @param {string} cls @returns {string[][]}
 */
function lintTask(ctx, pk, id, file, cls) {
  /** @type {string[][]} */ const out = [];
  const text = rd(file);
  const paths = lintPaths(ctx, text);
  const kinds = paths.map((p) => [pk.testOrFixture(p) ? 'test' : pk.generated(p) ? 'generated' : pk.pathKind(p), p]);   // A364, A455: a test, fixture or generated path is neither code nor content for the limit
  const code = kinds.filter((k) => k[0] === 'code').length;
  const cont = kinds.filter((k) => k[0] === 'content').length;
  let max = Number(ctx.config().get(`pipelines.${cls}.max_scope_paths`, '15'));
  if (!Number.isInteger(max) || max < 1) max = 15;
  // A419 item 5: the user's standing split preference (option c of an earlier split question, typed) covers a task up to its bound; never a CRITICAL task
  if (code > max && !(code <= splitPreferenceBound(ctx, cls))) {
    const ceil = code + Math.floor((code + 1) / 2);
    out.push([id, 'split', `The task names ${code} code paths (${cont} content or document paths are not counted); the ${cls} limit is ${max}. Split it? Otherwise the freeze would stop and ask.`,
      `a) split it into at least ${Math.floor((code + max - 1) / max)} tasks (task-author) [recommended]|b) proceed without splitting, up to ${ceil} code paths (more than that asks again at freeze)${cls === 'CRITICAL' ? '' : `|c) as b, and keep it as my standing preference: a later ${cls} task up to ${ceil} code paths is not split and not asked; undone with: revoke ${SPLIT_PREF_RULE}`}`, 'a', String(ceil)]);
  }
  // A416 (issue 408 AC-3): with the user's standing preference the document and content paths it covers are not asked (the plan carries a tdd_exemption with a specific reason
  // per path, as with option a); a path it does not cover (an .mdx page can hold code) is still asked. Without the preference the question is the one it always was.
  const pref = cont > 0 ? docPreference(ctx) : null;
  const asked = kinds.filter((k) => k[0] === 'content' && (pref === null || !docPreferenceCovers(k[1]))).map((k) => k[1]);
  if (asked.length > 0) {
    const n = asked.length; const shownPaths = asked.slice(0, 4).join(' ');
    out.push([id, 'exempt', `The task names ${n} content or document path(s) (${shownPaths}${n > 4 ? ', ...' : ''}). A document has no RED/GREEN to show, so the plan needs a tdd_exemption for each, or a test. Which?`,
      `a) tdd_exemption with a specific reason per path, verified by the check the task names [recommended]|b) a test for each path (the plan names it)|c) as a, and keep it as my standing preference for prose documents (.md, .rst, .adoc, ADRs among them; never a file that holds code or data): not asked again; undone with: revoke ${DOC_PREF_RULE}`, 'a', '-']);
  }
  // A416 (issue 408 AC-4): a task whose text declares a new dependency is not in the batch (plan(), `needsOwnRun`); its `deprun` question (a new kind: an older batch's `dep` b still parks) is asked there, for the left-out task
  // acceptance criteria
  let g = false; let ac = 0; let vague = '';
  for (const l of lt(text)) {
    if (/^## Acceptance criteria[ \t\n\v\f\r]*$/.test(l)) { g = true; continue; }
    if (l.startsWith('## ')) g = false;
    if (!g) continue;
    if (/^[ \t\n\v\f\r]*([-*]|[0-9]+[.])?[ \t\n\v\f\r]*AC-[0-9]+:/.test(l)) ac++;
    if (vague === '' && /AC-[0-9]+:/.test(l) && VAGUE.test(asciiLower(l))) vague = l.replace(/^[ \t\n\v\f\r]*[-*0-9.]*[ \t\n\v\f\r]*/, '').slice(0, 70);
  }
  if (ac === 0) {
    out.push([id, 'ac', 'The task has no acceptance criteria (AC-<n>: ...), so nothing can be tested or reviewed. Which?', 'a) park the task until its criteria are written (task-author) [recommended]|b) run it anyway (the plan stops at freeze)', 'a', '-']);
  } else if (vague !== '') {
    out.push([id, 'ac', `A criterion cannot be measured as written: "${vague}". Which?`, 'a) park the task until it is rewritten with a number, a path or an observable result (task-author) [recommended]|b) run it as written (QA may block on it)', 'a', '-']);
  }
  // A202: a task with an Allowed scope that names a path outside it will get that path in its plan; the freeze refuses it, so the question is asked now
  const allow = scopeEntries(text, 'Allowed scope');
  if (allow.length > 0 && paths.length > 0) {
    const skip = new Set([...scopeEntries(text, 'Forbidden scope'), ...scopeEntries(text, 'Existing pattern references')]);
    let outside = '';
    for (const p of paths) {
      if (skip.has(p)) continue;
      if (!allow.some((e) => e !== '' && scopeEntryCovers(e, p))) outside += ` ${p}`;
    }
    outside = outside.slice(0, 120);
    if (outside.replace(/^ /, '') !== '') {
      out.push([id, 'scope', `The task has an Allowed scope but names path(s) outside it:${outside}. The plan would need them and the freeze refuses a path outside the Allowed scope. Which?`,
        'a) park the task until its Allowed scope is widened or the path is dropped (you edit the task) [recommended]|b) the plan may use paths outside the Allowed scope for this task', 'a', '-']);
    }
  }
  // A202: the task type is an input of the pre-flight
  const ty = taskType(text);
  let miss = '';
  if (ty === 'bug') { for (const s of ['Reproduction steps', 'Expected and actual behaviour', 'Environment']) if (!sectionFilled(text, s)) miss += `, ${s}`; } else if (ty === 'refactor') { if (!sectionFilled(text, 'Behaviour unchanged')) miss = ', Behaviour unchanged'; }
  if (miss !== '') {
    out.push([id, 'type', `The task is typed ${ty} but these sections are empty or missing: ${miss.slice(2)}. The validator refuses such a task. Which?`, 'a) park the task until they are written (task-author) [recommended]|b) run it anyway (the freeze or the review stops on it)', 'a', '-']);
  }
  if ((ty === 'bug' || ty === 'refactor') && cls === 'TRIVIAL') {
    out.push([id, 'type', `The task is typed ${ty} but classified TRIVIAL; a ${ty} changes behaviour or code, so \`classify\` refuses TRIVIAL. Which?`, 'a) park the task until it is classified STANDARD or higher (task-author) [recommended]|b) run it anyway (the classification stops at freeze)', 'a', '-']);
  }
  const n = code + cont;
  if (cls === 'COMPLEX' && n <= 6) {
    const why = classWhy(text);
    out.push([id, 'class', `Classified COMPLEX (${n} path(s) named). Its reason: "${why === '' ? 'none written' : why}". COMPLEX adds an architect, a stricter review and more gates (more time). Keep it?`,
      'a) keep COMPLEX [recommended]|b) STANDARD (you take the lighter review)|c) another class: say which in your answer', 'a', '-']);
  }
  return out;
}

const DEP_QUESTION = 'This task is left out of the batch because its text reads as declaring a new dependency, which needs your own approval that a batch does not cover. Is that reading right?';
/** @param {string} id */
const depOptions = (id) => `a) yes: leave it out and run it alone with /proofline run ${/^(?:GH|GL)-([0-9]+)$/.exec(id)?.[1] ?? id} [recommended]|b) no, the task adds no dependency: the next batch-plan of these tasks takes it back in (a dependency it does add is still asked in its run)`;
/**
 * A416 review round 1: did the user, in the batch in force, answer b to the `deprun` question of task ID by a typed message that is still intact in the prompt history, not older
 * than the summary that asked, and that the `batch-answer` parser still reads as b for THAT question (the checks of carryAnswers)? Returns the message file name, or ''.
 * @param {Context} ctx @param {Previous} prev @param {string} id
 */
function depOverride(ctx, prev, id) {
  if (prev.id === '') return '';
  /** @type {string[] | null} */ let a = null;
  for (const f of prev.answers) if (f[1] === id && f[3] === 'deprun') a = f;
  if (a === null || a[4] !== 'b') return '';
  const msg = a[6] ?? '';
  const hist = `${sharedDirOf(ctx, 'prompts')}/history`;
  if (msg === '' || /[/\\]/.test(msg) || !isFile(`${hist}/${msg}`)) return '';
  const q = prev.lint.find((f) => f[0] === a[2] && f[1] === id && f[2] === 'deprun');
  if (q === undefined) return '';
  const at = Number(msg.slice(0, msg.indexOf('-')));
  if (!Number.isInteger(at) || at < prev.at) return '';
  const raw = rd(`${hist}/${msg}`);
  if (!/[^ \t\n\v\f\r]/.test(raw) || raw.startsWith('<task-notification>')) return '';
  const low = asciiLower(raw).replace(/\n/g, ' ').replace(/ +/g, ' ');
  return answerLetter(low, saysAllRecommended(low), q) === 'b' ? msg : '';
}

/** A416: why a task that declares a new dependency is not in the batch, with the command that runs it alone (`/proofline run 48` for GH-48). @param {string} id */
function needsOwnRun(id) {
  const n = /^(?:GH|GL)-([0-9]+)$/.exec(id);
  return `its text declares a new dependency, which needs your own approval; a batch does not cover it, so it is left out: run it as a single task with /proofline run ${n ? n[1] : id}`;
}

/** The tab-separated rows of an agent command's output. @param {string} out */
const tabRows = (out) => lt(out).map((l) => l.split('\t'));

/** `batch-plan` @param {Context} ctx @param {string[]} argv */
export function batchPlan(ctx, argv) {
  requireLead(ctx);
  mkdirSync(`${ctx.root}/.agents/local`, { recursive: true });
  const stage = { dir: '' };
  let rc;
  try { rc = plan(ctx, argv, stage); } finally { if (stage.dir !== '') rmSync(stage.dir, { recursive: true, force: true }); }
  if (rc === 3) return 0; // the same approved batch continues: no new plan, no new approval
  if (rc === MCP_WAIT) return MCP_WAIT; // A394: the lead returns the MCP reads first; nothing was written
  requestApproval(ctx, '-', 'batch');
  return 0;
}


/** The pre-flight kinds whose answer is carried to a re-planned batch: the answer is about the task and its scope list, not about its size or the plan's hash (A355). */
const CARRIED_KINDS = ['split', 'scope'];
/** @typedef {{ id: string, at: number, answers: string[][], scopes: Map<string, string>, lint: string[][] }} Previous */
/**
 * The batch in force before this plan: its id, the user's answers recorded for it, the scope binding of each task and its questions. Empty when it has no scope record
 * (a batch planned before A355 carries nothing: fail safe). @param {Context} ctx @param {string} bd @returns {Previous}
 */
function previousAnswers(ctx, bd) {
  /** @type {Previous} */ const none = { id: '', at: 0, answers: [], scopes: new Map(), lint: [] };
  if (!(isFile(`${bd}/SUMMARY.md`) && isFile(`${bd}/answers.tsv`) && isFile(`${bd}/scopes.tsv`))) return none;
  const id = bid(ctx);
  const rows = (/** @type {string} */ f) => textLines(rd(f)).map((l) => l.split('\t'));
  return { id, at: Math.floor(statSync(`${bd}/SUMMARY.md`).mtimeMs / 1000), answers: rows(`${bd}/answers.tsv`).filter((f) => f[0] === id), scopes: new Map(rows(`${bd}/scopes.tsv`).map((f) => [f[0], `${f[1] ?? ''}\t${f[2] ?? ''}`])), lint: rows(`${bd}/lint.tsv`) };
}
/**
 * The answers of the previous batch that still hold for this plan (A355), by question number of this plan. An answer is carried only when ALL of this holds: its kind is
 * split or scope; the task has a scope list and it is byte for byte the list the answer was given for; for a scope question the question names the same paths; the
 * recorded option still exists; the task file (but for its status and report) is the one the answer was given for; and the user's message it came from is still in the recorded
 * prompt history, is not older than the summary that asked, and read by the `batch-answer` parser gives the same option to THAT question. Anything else is asked again at freeze.
 * @param {Context} ctx @param {Previous} prev @param {string[][]} lintRows @param {Map<string, string>} bindings
 * @returns {Map<string, { id: string, kind: string, letter: string, param: string, msg: string }>}
 */
function carryAnswers(ctx, prev, lintRows, bindings) {
  /** @type {Map<string, { id: string, kind: string, letter: string, param: string, msg: string }>} */ const out = new Map();
  if (prev.id === '') return out;
  const hist = `${sharedDirOf(ctx, 'prompts')}/history`;
  for (const [qn, id, kind, text, opts] of lintRows) {
    if (!CARRIED_KINDS.includes(kind)) continue;
    const bind = bindings.get(id) ?? '';
    if (bind === '' || prev.scopes.get(id) !== bind) continue;
    /** @type {string[] | null} */ let a = null;
    for (const f of prev.answers) if (f[1] === id && f[3] === kind) a = f;
    if (a === null) continue;
    const letter = a[4] ?? ''; const msg = a[6] ?? '';
    if (!/^[a-e]$/.test(letter) || !opts.includes(`${letter})`)) continue;
    if (msg === '' || /[/\\]/.test(msg) || !isFile(`${hist}/${msg}`)) continue;
    const q = prev.lint.find((f) => f[0] === a[2] && f[1] === id && f[2] === kind);
    if (q === undefined) continue;
    if (kind === 'scope' && q[3] !== text) continue;
    const at = Number(msg.slice(0, msg.indexOf('-')));
    if (!Number.isInteger(at) || at < prev.at) continue;
    const raw = rd(`${hist}/${msg}`);
    if (!/[^ \t\n\v\f\r]/.test(raw) || raw.startsWith('<task-notification>')) continue;
    const low = asciiLower(raw).replace(/\n/g, ' ').replace(/ +/g, ' ');
    if (answerLetter(low, saysAllRecommended(low), q) !== letter) continue;
    out.set(qn, { id, kind, letter, param: a[5] ?? '-', msg });
  }
  return out;
}

/** @param {Context} ctx @param {ReturnType<typeof projectRestoreDefs>} restoring @param {string} task */
function downloadTaskCovered(ctx, restoring, task) {
  const ecos = scopeEcosystems(ecosystemRowsOwn(ctx) ?? [], scopeList(task));
  return ecos.length === 0 ? restoring.length > 0 : ecos.length === 1 && restoring.some(({ eco }) => eco === ecos[0]);
}

/** @param {string} m @returns {never} */
const die = (m) => fail(`batch: ${m}`);
/** @param {string} s */
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Issue #370 (supersedes the A161 refusal): with a tracker as the task source, every named issue is pulled NOW, through the adapter's `import`, into a staging folder;
 * the plan reads these copies like task files and, once it is written, they move to `.agents/local/batch/tasks/<ID>.md` with `tasks.tsv` (id, sha256, adapter). The summary
 * lists each copy's sha256, so the user's approval is bound to the exact text, and the night run starts from the copy (`agent.sh start <ID> --batch-copy`), never from the
 * tracker. An issue that lacks required fields is left out with the fields named; an issue that cannot be read refuses the whole plan (nothing is written).
 * @param {Context} ctx @param {string} adapter @param {string[]} refs @param {string} stage an empty folder
 * @returns {{ ids: string[], copies: Map<string, string>, out: string[], waiting: string[] }} copies: id -> sha256; out: the "Not in this batch" lines of the incomplete issues
 */
function pullTasks(ctx, adapter, refs, stage) {
  /** @type {string[]} */ const ids = []; /** @type {Map<string, string>} */ const copies = new Map(); /** @type {string[]} */ const out = []; /** @type {string[]} */ const waiting = [];
  for (const ref of refs) {
    if (ref === 'run' || ref === 'status' || ref === '') die(`'${ref}' is a reserved word, not a task ID`);
    if (/[\x00-\x20\x7f]/.test(ref)) die(`invalid issue reference: ${shown(ref)}`);
    const tmp = `${stage}/.in.md`;
    rmSync(tmp, { force: true });
    const r = runTaskAdapter(ctx, adapter, ['import', ref, tmp], { timeoutMs: 120000 }) ?? { status: 127, stdout: Buffer.alloc(0), stderr: Buffer.from(`no task adapter named ${adapter}\n`) };
    if (r.status === MCP_WAIT) { waiting.push(r.stdout.toString('latin1')); continue; } // A394: the read request of an mcp source; the plan waits for all of them
    if (r.status === 3) {
      const miss = textLines(r.stdout.toString('latin1')).filter((l) => l.startsWith('MISSING ')).map((l) => l.slice(8));
      out.push(`- ${ref}: the issue lacks required task fields (${miss.join(', ')}); complete it on the tracker (or with /proofline task --import) and plan again`);
      continue;
    }
    if (r.status !== 0 || !isFile(tmp)) {
      if (r.stderr.length) ctx.err(r.stderr.toString('latin1'));
      die(`could not pull ${ref} through the ${adapter} adapter (exit ${r.status}); the batch is refused and nothing was written. Fix the cause (the reference, network, the tool's login or the token in your environment) and plan again`);
    }
    const text = rd(tmp);
    const m = /^# Task: ([A-Za-z0-9][A-Za-z0-9_-]*) /.exec(lt(text)[0] ?? '');
    if (!m) die(`the ${adapter} adapter wrote no '# Task: <ID>' line for ${ref}; nothing was written`);
    const id = m[1];
    if (copies.has(id)) continue;
    renameSync(tmp, `${stage}/${id}.md`);
    copies.set(id, sha256File(`${stage}/${id}.md`));
    ids.push(id);
  }
  return { ids, copies, out, waiting };
}

/**
 * The task id of the batch copy an issue reference names, read from the copies alone (no tracker call): the id itself, the issue URL of its `Source:` line, `N` or `#N`
 * for a GH-N or GL-N copy, `owner/repo#N` (`group/project#N`) when its URL holds that path and number. A reference no copy matches is returned as it is.
 * @param {string} bd @param {string} ref
 */
function copyIdOf(bd, ref) {
  for (const f of mdFiles(`${bd}/tasks`)) {
    const id = path.basename(f, '.md');
    if (ref === id) return id;
    const url = (/^Source: [^ ]+ (https:\/\/\S+)$/m.exec(rd(f)) ?? [])[1] ?? '';
    if (url !== '' && ref === url) return id;
    const num = (/^(?:GH|GL)-([0-9]+)$/.exec(id) ?? [])[1];
    if (num === undefined) continue;
    if (ref === num || ref === `#${num}`) return id;
    const m = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+)#([0-9]+)$/.exec(ref);
    if (m && m[2] === num && asciiLower(url).includes(`/${asciiLower(m[1])}/`)) return id;
  }
  return ref;
}

/** @param {Context} ctx @param {string[]} argv @param {{ dir: string }} stage the staging folder of the pulled copies, made here and removed by the caller @returns {number} 0, or 3 when the approved batch is continued */
function plan(ctx, argv, stage) {
  const adapter = ctx.config().get('tasks.adapter', 'markdown');
  const remote = adapter !== 'markdown';
  if (remote && !adapterExists(ctx.controlRoot, adapter)) die(`tasks.adapter is ${adapter}, and there is no adapter of that name (built-in: ${BUILTIN.join(', ')}; or .agents/task-integrations/${adapter}.sh)`);
  let repl = false;
  /** @type {string[]} */ const args = [];
  for (const a of argv) {
    if (a === '--replace') repl = true;
    else if (a === '--codex-danger-full-access') die('--codex-danger-full-access is gone: night mode runs in your own session (removed in 0.0.32), so the session\'s own permissions apply');
    else args.push(a);
  }
  const td = `${ctx.root}/${ctx.config().get('tasks.dir', '.agents/tasks')}`;
  const bd = bdOf(ctx);
  const allIds = () => [...new Set([...mdFiles(`${td}/todo`), ...mdFiles(td)].map(tid))].sort();
  // the same approved batch, not finished: continue it instead of planning a new one (a new plan has a new summary and needs a new approval)
  if (!repl && isFile(`${bd}/order.tsv`) && batchApproval(ctx) !== null && deriveState(ctx) === 'approved') {
    const sel = (args.join(' ') === 'all' ? allIds() : args.join(' ').split(' ').filter((x) => x !== '')).map((a) => (remote ? copyIdOf(bd, a) : a));
    const order = textLines(rd(`${bd}/order.tsv`));
    const summary = textLines(rd(`${bd}/SUMMARY.md`));
    let outside = '';
    for (const a of sel) if (!(order.some((l) => l.startsWith(`${a}\t`)) || summary.some((l) => l.startsWith(`- ${a}:`)))) outside += ` ${a}`;
    if (outside !== '') die(`batch ${bid(ctx)} is approved and not finished, and it does not contain:${outside}. Continue it with /proofline batch (no task IDs), or plan a new batch that includes them with agent.sh batch-plan --replace <ID...|all> (a new summary and a new approval)`);
    ctx.out(`batch ${bid(ctx)} is approved and not finished: continuing it, no new plan and no new approval (to plan a new batch instead: agent.sh batch-plan --replace <ID...|all>).\n\n`);
    nextReport(ctx);
    return 3;
  }
  if (args.length === 0) die('usage: agent.sh batch-plan [--replace] <ID...|all> (no task IDs: only to continue an approved batch)');
  /** @type {string[]} */ let sel = [];
  /** @type {Map<string, string>} */ let copies = new Map();
  /** @type {string[]} */ let pulledOut = [];
  /** the task file the plan reads: the pulled copy of a tracker task, else the queued file of tasks.dir. @param {string} id */
  const tf = (id) => (remote ? (copies.has(id) ? `${stage.dir}/${id}.md` : null) : tfile(td, id));
  if (remote) {
    if (args.includes('all')) die(`'all' reads the task files of tasks.dir; with tasks.adapter ${adapter} name the issues: /proofline batch <issue reference...> (each is pulled into a local copy now, and the night run works from that copy)`);
    stage.dir = mkdtempSync(path.join(tmpdir(), 'proofline-batch-pull.'));
    const p = pullTasks(ctx, adapter, args, stage.dir);
    if (p.waiting.length > 0) {
      for (const w of p.waiting) ctx.out(w);
      ctx.err(`batch: waiting for the lead: read each task above with its MCP tool, return it with agent.sh mcp-result read <ID> --file <file>, then plan again (exit ${MCP_WAIT}); nothing was written\n`);
      return MCP_WAIT;
    }
    sel = p.ids; copies = p.copies; pulledOut = p.out;
    if (sel.length === 0) { for (const l of pulledOut) ctx.err(`${l}\n`); die('no issue could be pulled as a complete task; nothing was written'); }
  } else if (args[0] === 'all') {
    if (args.length !== 1) die("'all' stands alone");
    sel = allIds();
  } else {
    for (const id of args) {
      if (id === 'run' || id === 'status' || id === 'all' || id === '') die(`'${id}' is a reserved word, not a task ID`);
      if (/[^A-Za-z0-9_-]/.test(id)) die(`invalid task ID: ${id}`);
      if (tfile(td, id) === null) die(`task ${id} not found in ${td} (top level, todo/ or backlog/)`);
      if (!sel.includes(id)) sel.push(id);
    }
  }
  if (sel.length === 0) die(`no task to batch in ${td}`);
  const done = new Set(mdFiles(`${td}/done`).map(tid));
  /** @type {Array<{ id: string, cls: string, dep: string, title: string, pri: number }>} */
  const info = sel.map((id) => {
    const f = /** @type {string} */ (tf(id));
    const text = rd(f);
    const first = lt(text)[0] ?? '';
    const t = /^# Task: *[^ ]* *[-â\u0080\u0094]* */.exec(first);
    return { id, cls: clsOf(text) || '-', dep: depsOf(text) || '-', title: (t ? first.slice(t[0].length) : '').replace(/\t/g, ' '), pri: prioOf(text) };
  });
  // A355: a dependency may be written as the task file's name (T-2-converter) as well as its ID
  {
    /** @type {Map<string, string>} */ const alias = new Map();
    for (const f of mdFiles(`${td}/done`)) alias.set(path.basename(f, '.md'), tid(f));
    for (const id of sel) alias.set(path.basename(/** @type {string} */ (tf(id)), '.md'), id);
    for (const x of info) {
      if (x.dep === '-') continue;
      x.dep = x.dep.split(',').map((v) => (sel.includes(v) || done.has(v) ? v : (alias.get(v) ?? v))).filter((v, i, a) => a.indexOf(v) === i && v !== x.id).join(',') || '-';
    }
  }
  // a dependency cycle among the selected tasks refuses the whole batch
  {
    const isSel = new Set(sel);
    /** @type {Map<string, number>} */ const col = new Map();
    /** @type {string[]} */ const stack = [];
    /** @param {string} u */
    const visit = (u) => {
      col.set(u, 1); stack.push(u);
      for (const v of (info.find((x) => x.id === u)?.dep ?? '').split(',')) {
        if (!isSel.has(v)) continue;
        if (col.get(v) === 1) {
          ctx.err(`dependency cycle: ${stack.slice(stack.indexOf(v)).map((x) => `${x} -> `).join('')}${v}\n`);
          die('the batch is refused; nothing was written');
        }
        if (!col.get(v)) visit(v);
      }
      col.set(u, 2); stack.pop();
    };
    for (const x of info) if (!col.get(x.id)) visit(x.id);
  }
  // what a batch never runs: CRITICAL, class unknown, and whatever depends on an excluded task or on a task nobody finishes
  /** @type {Map<string, string>} */ const ex = new Map();
  /** @type {string[]} A416: the tasks that declare a new dependency */ const ownRun = [];
  /** @type {Map<string, string>} A416 review round 1: a task the user said adds no dependency (typed answer b of its `deprun` question): the message */ const depBack = new Map();
  // A355: what the batch in force knew when it was planned, read before it is archived: the user's pre-flight answers and the scope list each was given for
  const prev = previousAnswers(ctx, bd);
  const inSel = new Set(sel);
  const restoring = projectRestoreDefs(ctx);
  const conditional = new Set();
  for (const x of info) {
    if (x.cls === 'CRITICAL') ex.set(x.id, 'class CRITICAL (keeps its per-task approvals)');
    else if (x.cls === '-') ex.set(x.id, 'class unknown (fail closed)');
    else if (lt(rd(/** @type {string} */ (tf(x.id)))).some(impliesDependency)) {
      const back = depOverride(ctx, prev, x.id);
      if (back !== '') depBack.set(x.id, back);
      else if (downloadTaskCovered(ctx, restoring, rd(/** @type {string} */ (tf(x.id))))) conditional.add(x.id);
      else { ex.set(x.id, needsOwnRun(x.id)); ownRun.push(x.id); }
    }
  }
  for (let ch = true; ch;) {
    ch = false;
    for (const x of info) {
      if (ex.has(x.id)) continue;
      for (const v of x.dep.split(',')) {
        if (v === '-' || v === '') continue;
        if (ex.has(v)) { ex.set(x.id, `depends on ${v}, which is not in this batch`); ch = true; break; }
        if (!inSel.has(v) && !done.has(v)) { ex.set(x.id, `dependency ${v} is neither in this batch nor done`); ch = true; break; }
      }
    }
  }
  const kept = info.filter((x) => !ex.has(x.id));
  if (kept.length === 0) {
    for (const x of info) ctx.err(`  ${x.id}: ${ex.get(x.id)}\n`);
    die('no task can be batched; nothing was written');
  }
  // B6 (A294 'not covered'): a malformed line of a task file's `## Test exceptions` stops the batch before anything is written or requested. The summary lists a line only when it
  // parses, so a line that did not parse used to vanish from the listing without a word; now the user hears which line of which task is invalid and why, and nothing is approved.
  {
    /** @type {string[]} */ const bad = [];
    for (const x of kept) {
      for (const i of exceptionLineIssues(rd(/** @type {string} */ (tf(x.id))))) {
        const cut = i.text.length > 80 ? `${shown(i.text.slice(0, 80))} [cut at 80 of ${i.text.length} bytes]` : shown(i.text);
        bad.push(`  task ${x.id}, line ${i.line} of its task file, ## Test exceptions: ${i.reason}: ${cut}\n`);
      }
    }
    if (bad.length > 0) {
      ctx.err(`invalid test exception line(s); an invalid line is never listed, so it could never be approved:\n${bad.slice(0, 20).join('')}${bad.length > 20 ? `  ... and ${bad.length - 20} more\n` : ''}`);
      die('the batch is refused; nothing was written and nothing is approved. Fix the line(s) in the task file (the task-author validator, skills/task-author/scripts/validate-task.mjs, reports the same) and plan the batch again');
    }
  }
  // topological order; among the tasks that are ready, the higher priority (A202: front matter priority, high before medium before low) goes first, and ties keep the listed order
  /** @type {typeof kept} */ const orderList = [];
  const emitted = new Set();
  const keptIds = new Set(kept.map((x) => x.id));
  while (orderList.length < kept.length) {
    let best = -1;
    for (let i = 0; i < kept.length; i++) {
      const u = kept[i];
      if (emitted.has(u.id)) continue;
      const ok = u.dep.split(',').every((v) => !(keptIds.has(v) && !emitted.has(v)));
      if (ok && (best < 0 || u.pri < kept[best].pri)) best = i;
    }
    if (best < 0) die('the batch is refused; nothing was written');
    emitted.add(kept[best].id); orderList.push(kept[best]);
  }
  // a batch that did work goes to history; an unworked plan is simply replaced
  mkdirSync(bd, { recursive: true });
  const nonEmpty = (/** @type {string} */ f) => { try { return statSync(f).size > 0; } catch { return false; } };
  if (existsSync(`${bd}/state.tsv`) || nonEmpty(`${bd}/merged.tsv`) || nonEmpty(`${bd}/downloads.tsv`) || existsSync(`${bd}/ci.tsv`) || existsSync(`${bd}/answers.tsv`)) {
    const hd = `${bd}/history/${isFile(`${bd}/SUMMARY.md`) ? bid(ctx) : 'previous'}`;
    mkdirSync(hd, { recursive: true });
    for (const f of ['SUMMARY.md', 'order.tsv', 'state.tsv', 'merged.tsv', 'ci.tsv', 'downloads.tsv', 'lint.tsv', 'answers.tsv', 'paths.tsv', 'accept.tsv', 'scopes.tsv', 'suggestions.tsv', 'tasks.tsv', 'tasks']) if (existsSync(`${bd}/${f}`)) renameSync(`${bd}/${f}`, `${hd}/${f}`);
  }
  const cap = ctx.config().get('batch.mutation_budget_cap', '40');
  // A200: plan-lint and the commands proposal, before the summary (the approval is bound to the summary's hash, so to both)
  const pk = new PathKinds(ctx);
  /** @type {string[][]} */ const raw = [];
  for (const x of kept) raw.push(...lintTask(ctx, pk, x.id, /** @type {string} */ (tf(x.id)), x.cls));
  // A416 review round 1: the dependency reading is a word match and can be wrong; the user (only by a typed answer) can say so, and the next batch-plan takes the task back
  if (restoring.length > 0) raw.push(['batch', 'download', DOWNLOAD_QUESTION, DOWNLOAD_OPTIONS, 'a', '-']);
  for (const t of ownRun) raw.push([t, 'deprun', DEP_QUESTION, depOptions(t), 'a', '-']);
  for (const { id } of kept.filter((x) => conditional.has(x.id))) {
    raw.push([id, 'deprun', 'The task text declares a new dependency. The task can run if the batch download answer is b. Should it park anyway, or does it add no dependency?',
      'a) park this task even if batch downloads are allowed [recommended]|b) the task adds no dependency: allow it to start without the batch download answer', 'a', '-']);
  }
  // lint_known (A202, item 27): blocking findings that runs on this machine recorded, whose run did not touch the place and that are not on the user's known-issues list
  const cand = tabRows(agentCall(ctx, ['known-issue-candidates']).out).slice(0, 8);
  for (const c of cand) {
    const [kr, kfid, kg, kp] = c; const kt = c.slice(4).join('\t');
    if (!kr) continue;
    raw.push([kr, 'known', `Run ${kr} recorded the blocking finding ${kfid} (${kg}) at ${kp}: "${kt.slice(0, 100)}". Its run did not touch that file, so it may already be on main, and it is not on the known-issues list: it will stop every task that meets it. Which?`,
      'a) leave it blocking [recommended]|b) list it as a known issue: name its follow-up task (an existing open task) in your answer; I then propose the record and you approve it separately with "approve known issue"', 'a', '-']);
  }
  // lint_accept: the findings and DESIGN.md rationales this batch expects, offered as ONE decision (kind accept, id batch)
  /** @type {string[][]} */ const accept = [];
  for (const c of cand) { const [, , kg, kp] = c; if (kg && kp) accept.push(['K', kg, kp, c.slice(4).join('\t')]); }
  for (const r of tabRows(agentCall(ctx, ['design-rationales', '-']).out)) { const [rp, rs] = r; const rl = r.slice(2).join('\t'); if (rp && rs === 'unapproved' && rl) accept.push(['R', rp, '-', rl]); }
  if (accept.length > 0) {
    raw.push(['batch', 'accept', `Accept for THIS batch only the ${accept.length} expected finding(s) and DESIGN.md rationale(s) listed under "Expected known issues and rationales"? A listed finding then stops no task of the batch that does not touch its file, and a listed rationale is approved when its run asks for it. SECRETS and SECURITY findings are never accepted this way, and anything not listed still asks. One decision for the whole list.`,
      `a) no: each stays blocking and is asked when it appears [recommended]|b) yes: accept the whole list for this batch${accept.some((a) => a[0] === 'R') ? `|c) as b, and keep each listed DESIGN.md rationale for this project while its exact line stays (a changed line is asked again; findings stay for this batch only); undone with: revoke <pattern>` : ''}`, 'a', '-']);
  }
  // A200: the code paths each task names (content and document paths are left out): a task that shares one with an earlier task that is not merged waits for it
  /** @type {string[]} */ const pathRows = [];
  // A355: only the files of each task's scope list (`## Expected scope`); an extension, an address or a document the Context names shares nothing
  for (const x of kept) for (const p of scopeList(rd(/** @type {string} */ (tf(x.id))))) if (pk.pathKind(p) === 'code') pathRows.push(`${x.id}\t${p}`);
  /** @type {Map<string, string>} the scope binding of each task of this plan */
  const bindings = new Map(kept.map((x) => [x.id, scopeBinding(rd(/** @type {string} */ (tf(x.id))))]));
  const lintRows = raw.map((r, i) => ['Q' + (i + 1), ...r]);
  const carried = carryAnswers(ctx, prev, lintRows, bindings);
  const pf = `${sharedDirOf(ctx, 'commands')}/PROPOSAL.tsv`;
  const cmdEmpty = ['build', 'test', 'lint'].filter((k) => (ctx.config().getRaw(`commands.${k}`) ?? '') === '');
  const cfgv = (/** @type {string} */ k, /** @type {string} */ d) => ctx.config().get(k, d);
  let s = '';
  const o = (/** @type {string} */ t) => { s += t; };
  o(`# Night batch\n\nnonce: ${now().epoch}-${randomBytes(8).toString('hex')}\n\n`);
  const ci = agentCall(ctx, ['ci-check']).out;
  if (lt(ci)[0] === 'ci: absent') {
    const w = `WARNING: ${lt(ci)[1] ?? ''} Every pull request of this batch is merged only after its build and test pass in a clean copy of the commit. To get real checks instead: ${agentCall(ctx, ['ci-task-command']).out.replace(/\n+$/, '')}`;
    o(`## WARNING\n\n${w}\n\n`);
  }
  o('One approval of this summary stands in for the approvals listed below, for the tasks in the table and for nothing else.\nThe batch id is the first 12 hex digits of the sha256 of this file; the approval is bound to that hash.\n\n');
  o('## Order (one task at a time, in this session: run it, deliver it, and only when it is merged the next one; each task in a git worktree of its own)\n\n| # | task | title | class | depends_on |\n|---|------|-------|-------|------------|\n');
  orderList.forEach((x, i) => o(`| ${i + 1} | ${x.id} | ${kept.find((k) => k.id === x.id)?.title} | ${x.cls} | ${x.dep} |\n`));
  // issue #370: the copies pulled from the tracker, each bound to this summary (and so to the approval) by its sha256; the section exists only for a tracker source
  if (remote) {
    o(`\n## Task copies (pulled from ${adapter} now; the night run works from them)\n\n`);
    o(`Each task was read from the tracker once, now, into .agents/local/batch/tasks/<ID>.md. The night run starts each task from its copy (agent.sh start <ID> --batch-copy) and never reads the issue again; a copy whose sha256 is not the one below is refused. An edit of the issue after this plan is not seen: plan again (--replace) to take it.\n\n`);
    for (const x of orderList) o(`- task copy ${x.id} sha256:${copies.get(x.id)}\n`);
  }
  o('\n## What the approval covers, per task\n\n');
  o('- plan: the freeze of the plan (kind plan), after classification and the usual checks\n');
  o('- delivery: commit, push, pull request, merge only when CI is green and every gate passed (proofline merge), cleanup\n');
  o('- CI red after the pull request is open: up to 2 CI-fix rounds, each a normal fix round that passes the gates again, pushed to the same pull request branch and nothing else; the delivery approval covers exactly those pushes, then the task is parked with the error and what was tried\n');
  o(`- mutation budget: a raise of test_trust.mutation_budget (now ${cfgv('test_trust.mutation_budget', '20')}) up to the cap batch.mutation_budget_cap = ${cap}\n`);
  o(`${BATCH_SIBLING_COVER}\n`); // A403: the in-class sibling amendment; a summary planned before it has no such line and covers none
  o('\n## Expected known issues and rationales (accept for this batch)\n\n');
  if (accept.length > 0) {
    o('Findings that runs on this machine already recorded outside the tasks of this batch (they may be on main) and DESIGN.md pattern justifications nobody approved yet. One answer to the accept question below ("Q<n> b") accepts the whole list for THIS batch only; "all recommended" does not. SECRETS and SECURITY findings are never listed and never accepted this way.\n\n');
    for (const a of accept) { if (a[0] === 'K') o(`- accept K ${a[1]} ${a[2]}: ${a[3]}\n`); else o(`- accept R ${a[1]}: ${a[3]}\n`); }
  } else o('- none\n');
  for (const l of lt(agentCall(ctx, ['known-issue-list']).out)) if (!l.startsWith('known issues: none')) o(`- already on the known-issues list: ${l}\n`);
  // A361 (issue 338 C3): what the project already carries from your earlier answers, so the batch shows what is standing and nothing in it is asked again; revoke one with your own message "revoke <rule>"
  {
    const standing = readStanding(ctx);
    if (standing.length > 0) {
      o('\n## Standing approvals in force (A361)\n\n');
      o('You approved these earlier; the project carries each only while its rule, its file and its exact content are the same, and nothing here covers a SECRETS or SECURITY finding or a finding of another rule. Say "revoke <rule>" and the lead runs agent.sh standing revoke.\n\n');
      for (const r of standing) o(`- standing ${describeStanding(r)}\n`);
    }
  }
  // A285: the test exceptions the tasks declare. A line of a plan's `## Test exceptions` clears a finding in this batch only when it is listed here (task, sha256 of the exact bytes, the line
  // with every invisible character written out); the approval of this summary is bound to its hash, so it accepts exactly these lines and no agent can add one afterwards.
  // The section exists only when at least one task declares an exception: a batch without one writes the summary it always wrote (same bytes, same digest), and a summary without the
  // section lists no hash, so no plan exception clears anything (batchListed reads a missing section as the empty set).
  {
    /** @type {string[]} */ const rows = [];
    for (const x of orderList) {
      const lines = exceptionLines(rd(/** @type {string} */ (tf(x.id)))); // every line is valid here (checked above, same parser)
      if (lines.length === 0) continue;
      for (const l of lines) rows.push(`- test exception ${x.id} ${exceptionLineHash(l)}: ${shown(l)}\n`);
    }
    if (rows.length > 0) {
      o(`\n${BATCH_EXC_HEADING}\n\n`);
      o('A task file may carry a `## Test exceptions` section (`- wait|budget|measure: <target> -- <reason>`). These lines are PROPOSALS, normally written by the task author (an agent, not you) when it foresaw that the plan would need a real wait, a test over its budget or an unmeasured test; read each reason before you approve. A line of the PLAN.md of a task clears a finding of its tests review (a real wait, a test over its budget, an unmeasured test) only if it is listed below for that task, byte for byte; a line that is not listed clears nothing and the finding stays blocking. Your approval of this batch accepts exactly the listed lines.\n');
      for (const r of rows) o(r);
    }
  }
  // A416 (issue 408 AC-4): a task that declares a new dependency is named before the questions; the section exists only when there is one, so another batch writes the summary it always wrote
  if (ownRun.length > 0) {
    o('\n## Needs its own run: a new dependency (A416)\n\n');
    for (const t of ownRun) o(`- ${t}: ${needsOwnRun(t)}\n`);
    o('If the reading is wrong, answer its `deprun` question below with b; the next batch-plan of these tasks then takes it back in.\n');
  }
  if (depBack.size > 0) {
    o('\n## Taken back in: you said no new dependency (A416)\n\n');
    for (const [t, m] of depBack) o(`- ${t}: its text reads as declaring a new dependency, but you answered b (no dependency) in your message ${m}; a dependency it does add is still asked in its run\n`);
  }
  if (restoring.length > 0) {
    o('\n## Package downloads (A499)\n\n');
    for (const { eco, def } of restoring) for (const line of downloadSourceLines(ctx, eco, def)) o(`${line}\n`);
    for (const x of kept) if (conditional.has(x.id)) o(`- ${x.id}: ${DOWNLOAD_REQUIRED}\n`);
    if (conditional.size > 0) o('If a task adds no dependency, you can answer b to its deprun question instead.\n');
  }
  o('\n## Pre-flight questions (plan-lint, A200)\n\n');
  if (lintRows.length > 0) {
    o('These are the questions the plan of each task would raise at freeze, asked now so that no task parks on them overnight. Answer with the letters ("Q1 a, Q2 b"), in your own words ("Q1: do not split", "Q3 hayir"), or "all recommended". Your message is recorded as it is (agent.sh batch-answer) and applied when each plan freezes; a question you leave open is asked again at freeze, as before. An answer is never an approval of anything else.\n\n');
    for (const r of lintRows) { o(`- ${r[0]} [${r[1]}, ${r[2]}] ${r[3]}\n`); for (const opt of r[4].split('|')) o(`    ${opt}\n`); const c = carried.get(r[0]); if (c) o(`    answered by you earlier (option ${c.letter}, carried from batch ${prev.id}, your message ${c.msg}): not asked again\n`); }
  } else o('- none: no task raises a question that can be told from its task file\n');
  // A377 (issue 338 U4): a task with fewer than 3 or more than 6 criteria gets a WARNING line; the section exists only when one does, so a batch of in-range tasks writes the summary it always wrote
  {
    /** @type {string[]} */ const rows = [];
    for (const x of orderList) { const w = criteriaCountWarning(criteriaCount(rd(/** @type {string} */ (tf(x.id))))); if (w !== '') rows.push(`- WARNING: ${x.id}: ${w}\n`); }
    if (rows.length > 0) { o('\n## Acceptance criteria count (A377)\n\n'); for (const r of rows) o(r); }
  }
  o('\n## Verification commands (A200)\n\n');
  const names = cmdEmpty.join(', commands.');
  if (cmdEmpty.length === 0) o('- commands.build, commands.test and commands.lint are configured\n');
  else if (isFile(pf) && statSync(pf).size > 0) {
    o(`- commands.${names} are empty. Proven by one run each, proposed for .agents/config.yaml (your approval of this batch covers writing them: proofline doctor --apply-commands):\n`);
    for (const l of lt(rd(pf))) if (!l.startsWith('#')) { const f = l.split('\t'); o(`    commands.${f[0]}: ${f[1]}\n`); }
    o(`commands proposal: ${sha256File(pf).slice(0, 12)}\n`);
  } else o(`- commands.${names} are empty and no proven proposal exists: no build record can be made and the verify gate has nothing to run for them. Before approving, run proofline doctor --commands and plan the batch again (agent.sh batch-plan --replace ...); the proposal then appears here\n`);
  // A366 (issue 338 U9): an empty lint is told with the proposal of `doctor --commands`; `commands.lint: none` is an explicit decision and is accepted
  const lintSt = lintState(ctx.config());
  if (lintSt === 'none') o('- lint commands: none (declared in .agents/config.yaml)\n');
  else if (lintSt === 'empty') {
    const lp = isFile(pf) ? lt(rd(pf)).filter((l) => l.startsWith('lint\t')).map((l) => l.split('\t')[1] ?? '') : [];
    o(`- lint commands: <none set>; proposal: ${lp.length > 0 ? lp.join('; ') : 'nothing discovered (proofline doctor --commands)'}\n`);
    o(`- WARNING: ${lintWarning(ctx)}. Your approval of this batch records the proposal above when it has one (proofline doctor --apply-commands); this is a warning, not a stop\n`);
  }
  // A372 (issue 338 U2), A386, A415: the Codex worker permission, shown only when a role runs on Codex or the failover is on (a batch without Codex writes the summary it always wrote, same bytes)
  {
    const perm = sandboxPermission(ctx.config());
    const onCodex = codexRoles(ctx.config());
    if (onCodex.length > 0 || perm.failover) {
      o('\n## Codex sandbox permission (A372, A386, A415)\n\n');
      o(`- ${permissionLine(perm)} (the failover is off by default; you set it, in .agents/config.yaml)\n`);
      for (const r of onCodex) o(`- role ${r} runs on Codex: the same reach as a Claude worker (no OS sandbox: your account's files, network, a browser, a loopback test server); the proofline hooks guard both\n`);
    }
  }
  o('\n## Stop rules\n\n');
  o('- a task that needs anything else is parked with its question and the batch goes on; a task that depends on it is skipped\n');
  o('- every task works in its own git worktree (.agents/local/worktrees/<ID>, made from the canonical branch just before the task starts): a parked task, one waiting for its merge and one in a CI-fix round keep theirs and block no task that does not depend on them; the main working tree is never touched. A task starts only when every task it depends on is merged; a merged task\'s worktree is removed\n');
  o(`- after every merge the lead checks the CI run of the merge commit itself (not the latest run, agent.sh batch-ci): the batch stops when that run is red, still running after batch.ci_wait_minutes (${cfgv('batch.ci_wait_minutes', '30')}), or when no run for it appears within batch.ci_appear_minutes (${cfgv('batch.ci_appear_minutes', '10')})\n`);
  o('- the batch stops when the session closes, a usage limit is hit or the computer sleeps; the same approved batch continues with /proofline batch and never runs a merged task again\n');
  o('\n## NOT covered (each stays a question the batch parks on)\n\n');
  o(`- a waiver of a finding, any other scope expansion, a new dependency${restoring.length > 0 ? ' outside the approved batch download terms' : ''}, a reopen of a FAILED or BLOCKED run\n`);
  o('- a destructive or single_step data change, a rule promotion, sending the friction report, a new fix-round budget\n');
  o('- a mutation budget above the cap, and any CRITICAL task\n');
  o('\n## Not in this batch\n\n');
  if (info.some((x) => ex.has(x.id)) || pulledOut.length > 0) { for (const x of info) { if (ex.has(x.id)) o(`- ${x.id}: ${ex.get(x.id)}\n`); } for (const l of pulledOut) o(`${l}\n`); } else o('- none\n');
  o('\n## Keep the computer awake and this session open\n\n');
  o(`The batch runs in THIS session, task after task; there is no background process. It stops when the session closes, a usage limit is hit or the computer sleeps. ${PLUG_LINE}\n`);
  o('On macOS the session offers to start caffeinate -i -w <this session\'s pid>, which keeps the Mac awake exactly as long as the session lives (agent.sh batch-awake).\n');
  o('After an interruption run /proofline batch again: the approved batch continues where it stopped and a merged task is never run again.\n');
  const put = (/** @type {string} */ name, /** @type {string} */ text) => { writeFileSync(`${bd}/.${name}.new`, latin1Buf(text)); renameSync(`${bd}/.${name}.new`, `${bd}/${name}`); };
  put('SUMMARY.md', s);
  put('order.tsv', orderList.map((x) => `${x.id}\t${x.cls}\t${x.dep}\n`).join(''));
  put('lint.tsv', lintRows.map((r) => `${r.join('\t')}\n`).join(''));
  put('paths.tsv', pathRows.map((r) => `${r}\n`).join(''));
  put('accept.tsv', accept.map((r) => `${r.join('\t')}\n`).join(''));
  put('scopes.tsv', [...bindings].filter((b) => b[1] !== '').map((b) => `${b[0]}\t${b[1]}\n`).join(''));
  // the copies of a tracker source (an unworked plan is simply replaced, a markdown plan keeps none)
  rmSync(`${bd}/tasks`, { recursive: true, force: true }); rmSync(`${bd}/tasks.tsv`, { force: true });
  if (remote) {
    mkdirSync(`${bd}/tasks`, { recursive: true });
    for (const x of orderList) writeFileSync(`${bd}/tasks/${x.id}.md`, readFileSync(`${stage.dir}/${x.id}.md`));
    put('tasks.tsv', orderList.map((x) => `${x.id}\t${copies.get(x.id)}\t${adapter}\n`).join(''));
  }
  // A355: the answers carried over are recorded for the new batch id, with the user's original message; they are the user's own answers, not an approval
  for (const [qn, c] of carried) appendFileSync(`${bd}/answers.tsv`, `${bid(ctx)}\t${c.id}\t${qn}\t${c.kind}\t${c.letter}\t${c.param}\t${c.msg}\tcarried:${prev.id}\tanswered_by=user\n`);
  ctx.out(s);
  ctx.out(`\nbatch id: ${bid(ctx)}\n\n`);
  return 0;
}

export const BATCHPLAN_HANDLERS = { 'batch-plan': batchPlan };
