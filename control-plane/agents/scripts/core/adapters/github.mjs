// @ts-check
// The GitHub Issues task-integration adapter in Node (stage 6B, A216; the former task-integrations/github.sh). Only the `gh` CLI is used (through an
// argument array, JSON read in process); no token is read, stored or logged here: authentication is gh's own. The task ID of a run is GH-<issue number>.
//   import <N|#N|GH-N|issue-url|owner/repo#N> <out> | publish <GH-N> <report> | verify <GH-N> <receipt|report> | followup <GH-N> <waiver-file>
//   status <GH-N> <backlog|todo|in-progress|review|done|parked> | statusblock <GH-N> <block-file> | close <GH-N> | reopen <GH-N> <state>
//   create <title> <body-file> [labels] | edit <GH-N> <title|-> <body-file|-> | comments <GH-N> | cancel <GH-N>   (A393)
//   list   (A427: every issue of the repository, open and closed, as JSON for the read-only task-list checks)
//   ciresult <GH-N> <file>   (A427: the CI result of the delivery as its own comment, marker `<!-- proofline:ci:GH-N -->`, edited in place; written by proofline merge)
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STATUS_STATES, commentsText, die, importEngine, isFile, labelList, printSteps, readText, recordedIssue, requireRun, requireRunOrCreated, sha, statusCheck, statusComment, taskText, typedText, usage } from './lib.mjs';
import { latin1Buf } from '../wirebytes.mjs';
import { asciiLower } from '../shellglob.mjs';
import { commentMarkerStart, reportComment, safeLines } from './comment.mjs';
import { textHoldsSecret } from '../secretscan.mjs';

/** @typedef {import('./lib.mjs').Adapter} Adapter */
/** @typedef {{ status: number, out: string, err: string }} ToolResult */
/** @typedef {Adapter & { gh: (args: string[]) => ToolResult | null }} GhAdapter gh returns null when the tool is not usable */

/** @param {unknown} t */
const parse = (t) => { try { return JSON.parse(String(t)); } catch { return undefined; } };

/**
 * The tracker operations of GitHub (A390, A393): one small table that every adapter has with the same entries (setState, close, reopen, create, edit, comments, cancel),
 * so a further source implements the same list. `setState` keeps exactly one state
 * label: the mapped label of tasks.status_map, else `proofline:<state>`; only `proofline:` labels and the labels the map names are ever removed. `close` and `reopen`
 * read the issue first and change it only when it is not already so. Every change is pushed to `steps`.
 * @param {(args: string[]) => ToolResult} ghr @param {Record<string, string>} map @param {string} [cancelLabel] tasks.status_map.cancelled (A393): one of ours too
 * @param {{ repoKey?: string }} [opt] A396: the repository the label cache is keyed by
 */
export function githubOps(ghr, map, cancelLabel = '', opt = {}) {
  /** @type {string[]} */ const steps = [];
  let hint = ''; // A396: why the state labels could not be made, for the caller's one failure line
  const labelOf = (/** @type {string} */ st) => map[st] ?? `proofline:${st}`;
  const mapped = [...Object.values(map), ...(cancelLabel !== '' ? [cancelLabel] : [])];
  const ours = (/** @type {string} */ l) => l.startsWith('proofline:') || mapped.includes(l);
  const u8 = (/** @type {unknown} */ b) => Buffer.from(String(b ?? ''), 'utf8').toString('latin1');
  const js = (/** @type {string} */ t) => Buffer.from(t, 'latin1').toString('utf8'); // a byte string as the text gh takes in an argument
  /** 'OPEN', 'CLOSED' or null. @param {string} num */
  const state = (num) => { const v = ghr(['issue', 'view', num, '--json', 'state']); const s = v.status === 0 ? String(parse(v.out)?.state ?? '') : ''; return s === 'OPEN' || s === 'CLOSED' ? s : null; };
  /**
   * A396: the six `proofline:<state>` labels that the repository lacks are created (gh label create, never --force: a label the user recoloured stays as it is), once per
   * process and repository; only `proofline:` labels, never a label of tasks.status_map (the user's own). True when at least one was created. A failure is said in `hint`
   * (labelHint), which the caller's one failure line carries.
   */
  const ensureLabels = () => {
    const key = opt.repoKey ?? '';
    if (LABELS_TRIED.has(key)) return false;
    LABELS_TRIED.add(key);
    const missing = missingStateLabels(ghr);
    if (missing === null) { hint = ': the repository labels could not be read, so the missing proofline:<state> labels were not created'; return false; }
    /** @type {string[]} */ const failed = [];
    let made = 0;
    for (const l of missing) {
      if (ghr(['label', 'create', l, '--color', LABEL_COLOR, '--description', 'proofline task state']).status === 0) { made++; steps.push(`label created ${l}`); } else failed.push(l);
    }
    if (failed.length > 0) hint = `: the repository lacks ${failed.length === 1 ? `the label ${failed[0]}` : `${failed.length} proofline:<state> labels`} and gh could not create ${failed.length === 1 ? 'it' : 'them'} (it needs write access); create them once: gh label create ${failed[0]}${failed.length > 1 ? ' (and the others)' : ''}`;
    return made > 0;
  };
  return {
    steps,
    labelOf,
    /** A396: '' or the reason the state labels could not be made (starts with ': '). */
    labelHint: () => hint,
    /** exactly one state label. @param {string} num @param {string} st */
    setState(num, st) {
      const want = labelOf(st);
      const v = ghr(['issue', 'view', num, '--json', 'labels']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      if (!j) return false;
      const have = (Array.isArray(j.labels) ? j.labels : []).map((/** @type {{ name: string }} */ l) => l.name);
      const rm = have.filter((/** @type {string} */ l) => ours(l) && l !== want).join(',');
      const edit = () => (have.includes(want)
        ? rm === '' || ghr(['issue', 'edit', num, '--remove-label', rm]).status === 0
        : ghr(['issue', 'edit', num, '--add-label', want, ...(rm !== '' ? ['--remove-label', rm] : [])]).status === 0);
      let ok = edit();
      // A396: gh refuses a label the repository does not have (a fresh repository has none of proofline's): the state labels are made once, then the edit is tried again
      if (!ok && !have.includes(want) && want.startsWith('proofline:') && ensureLabels()) ok = edit();
      if (ok && (rm !== '' || !have.includes(want))) steps.push(`label ${rm !== '' ? rm : '-'} -> ${want}`);
      return ok;
    },
    /** closed as completed. @param {string} num */
    close(num) {
      const s = state(num);
      if (s === null) return false;
      if (s === 'CLOSED') return true;
      const ok = ghr(['issue', 'close', num, '--reason', 'completed']).status === 0;
      if (ok) steps.push('open -> closed');
      return ok;
    },
    /** open again. @param {string} num */
    reopen(num) {
      const s = state(num);
      if (s === null) return false;
      if (s === 'OPEN') return true;
      const ok = ghr(['issue', 'reopen', num]).status === 0;
      if (ok) steps.push('closed -> open');
      return ok;
    },
    /**
     * A393: a new issue; its number, or null. A label the repository does not have is left out and named in `dropped` (review REV-2: gh refuses the whole create for it).
     * @param {string} title @param {string} bodyFile @param {string[]} labels @param {string[]} [dropped]
     */
    create(title, bodyFile, labels, dropped = []) {
      let use = labels;
      if (labels.length > 0) {
        const l = ghr(['label', 'list', '--json', 'name', '--limit', '1000']);
        const have = l.status === 0 ? parse(l.out) : undefined;
        const names = Array.isArray(have) ? have.map((/** @type {any} */ x) => asciiLower(u8(x?.name))) : [];
        use = labels.filter((x) => names.includes(asciiLower(x)));
        dropped.push(...labels.filter((x) => !use.includes(x)));
      }
      const r = ghr(['issue', 'create', '--title', js(title), '--body-file', bodyFile, ...use.flatMap((l) => ['--label', js(l)])]);
      const m = r.status === 0 ? /\/issues\/([0-9]+)[ \t\r]*$/m.exec(r.out) : null;
      if (m) steps.push(`created ${m[1]}`);
      return m ? m[1] : null;
    },
    /** A393: a new title and/or body (a file); the comments and labels stay. @param {string} num @param {{ title?: string, bodyFile?: string }} what */
    edit(num, what) {
      const ok = ghr(['issue', 'edit', num, ...(what.title !== undefined ? ['--title', js(what.title)] : []), ...(what.bodyFile !== undefined ? ['--body-file', what.bodyFile] : [])]).status === 0;
      if (ok) steps.push(`edited ${[what.title !== undefined ? 'title' : '', what.bodyFile !== undefined ? 'body' : ''].filter((x) => x !== '').join(' and ')}`);
      return ok;
    },
    /** A393: every comment, oldest first, as byte strings (`own`: written by LOGIN, the account gh is logged in as); null when they cannot be read. @param {string} num @param {string | null} login */
    comments(num, login) {
      const v = ghr(['issue', 'view', num, '--json', 'comments']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      if (!j || !Array.isArray(j.comments)) return null;
      return j.comments.map((/** @type {any} */ c) => ({ author: u8(c?.author?.login), created: u8(c?.createdAt), body: u8(c?.body), own: login !== null && String(c?.author?.login ?? '') === login }));
    },
    /** A393: closed as not planned; the state labels of proofline go (the cancelled label of the map is set when there is one). @param {string} num */
    cancel(num) {
      const s = state(num);
      if (s === null) return false;
      if (s === 'OPEN') {
        if (ghr(['issue', 'close', num, '--reason', 'not planned']).status !== 0) return false;
        steps.push('open -> closed (not planned)');
      }
      const v = ghr(['issue', 'view', num, '--json', 'labels']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      if (!j) return false;
      const have = (Array.isArray(j.labels) ? j.labels : []).map((/** @type {{ name: string }} */ l) => l.name);
      const rm = have.filter((/** @type {string} */ l) => ours(l) && l !== cancelLabel).join(',');
      const add = cancelLabel !== '' && !have.includes(cancelLabel);
      if (rm === '' && !add) return true;
      const ok = ghr(['issue', 'edit', num, ...(add ? ['--add-label', cancelLabel] : []), ...(rm !== '' ? ['--remove-label', rm] : [])]).status === 0;
      if (ok) steps.push(`label ${rm !== '' ? rm : '-'} -> ${add ? cancelLabel : '-'}`);
      return ok;
    },
  };
}

/** The repositories (by key) whose state labels this process already tried to create (A396). @type {Set<string>} */
const LABELS_TRIED = new Set();
const LABEL_COLOR = 'ededed';
/** The most issues `list` reads (A427); a repository with more is refused, not cut. */
export const LIST_MAX = 2000;

/** The `proofline:<state>` labels the repository does not have, or null when its labels cannot be read (A396). @param {(args: string[]) => ToolResult} ghr @returns {string[] | null} */
export function missingStateLabels(ghr) {
  const l = ghr(['label', 'list', '--json', 'name', '--limit', '1000']);
  const have = l.status === 0 ? parse(l.out) : undefined;
  if (!Array.isArray(have)) return null;
  // GitHub compares label names without case: `Proofline:Todo` is the label proofline:todo (a create of it would fail)
  const names = have.map((/** @type {any} */ x) => asciiLower(String(x?.name ?? '')));
  return STATUS_STATES.map((st) => `proofline:${st}`).filter((x) => !names.includes(asciiLower(x)));
}

/** One run of the adapter. @param {GhAdapter} a @param {string[]} argv */
export function runGithub(a, argv) {
  const op = argv[0] ?? '';
  const n = argv.length;
  if (!['import', 'publish', 'verify', 'followup', 'status', 'statusblock', 'close', 'reopen', 'create', 'edit', 'comments', 'cancel', 'list', 'ciresult'].includes(op)) usage(a, 'github.sh <import|publish|verify|followup|status|statusblock|close|reopen|create|edit|comments|cancel|list|ciresult> ...');
  const map = a.statusMap ?? {};
  let ghRepo = '';
  /** @param {string[]} args @returns {ToolResult} */
  const ghr = (args) => {
    const r = a.gh(ghRepo !== '' ? [...args, '--repo', ghRepo] : args);
    return r ?? { status: 127, out: '', err: '' };
  };
  const ready = () => {
    if (a.gh(['--version']) === null) die(a, 'the gh CLI is not installed (https://cli.github.com); nothing was changed');
    if ((a.gh(['auth', 'status']) ?? { status: 1 }).status !== 0) die(a, "gh is not authenticated; run 'gh auth login' (this adapter never handles tokens); nothing was changed");
  };
  /** sets ghRepo; returns the issue number. @param {string} ref0 */
  const ref = (ref0) => {
    ghRepo = '';
    let gn;
    let m;
    if ((m = /^https:\/\/github\.com\/(.*)\/issues\/([0-9][^]*)$/.exec(ref0)) && m[1].includes('/')) { ghRepo = m[1]; gn = m[2].replace(/[^0-9].*$/, ''); }
    else if ((m = /^(.*\/.*)#([0-9].*)$/.exec(ref0))) { ghRepo = m[1].replace(/#.*/, ''); gn = ref0.slice(ref0.lastIndexOf('#') + 1); }
    else if (/^GH-[0-9]/.test(ref0)) gn = ref0.slice(3);
    else if (/^#[0-9]/.test(ref0)) gn = ref0.slice(1);
    else gn = ref0;
    if (gn === '' || /[^0-9]/.test(gn)) die(a, `not a GitHub issue reference (expected N, #N, GH-N, an issue URL or owner/repo#N): ${ref0}`);
    return gn;
  };
  /** the run task ID (GH-<n> only). @param {string} id */
  const idNumber = (id) => { if (!/^GH-[0-9]/.test(id)) die(a, `task id must be GH-<issue number>: ${id}`); return ref(id); };
  /** A369: a run that came from another repository's issue is never reported on this project's issue of the same number. @param {string} id */
  // A390 (review SEC-1): the source is the anchored first line of the run's `## Context` section (recordedSource), never the first look-alike anywhere in the
  // file (the issue's own text, the Goal, comes before it); its repository AND its number must be this project's and this run's
  const sourceRepoCheck = (id) => {
    const src = recordedIssue('github', readText(`${a.root}/.agents/runs/${id}/TASK.md`));
    if (src === null) return;
    if (src.repo === '' || `GH-${src.num}` !== id) die(a, `${id} is not the issue its run recorded as its source (${src.repo !== '' ? `${src.repo}#${src.num}` : 'an unreadable source line'}); nothing was posted or changed`);
    const r = a.gh(['repo', 'view', '--json', 'nameWithOwner']);
    const own = r !== null && r.status === 0 ? String(parse(r.out)?.nameWithOwner ?? '') : '';
    if (own === '') die(a, `cannot tell this project's repository, and ${id} came from ${src.repo}; nothing was posted`);
    if (asciiLower(own) !== asciiLower(src.repo)) die(a, `${id} came from an issue of ${src.repo}, this project's repository is ${own}; nothing was posted`);
  };
  const ops = githubOps(ghr, map, a.cancelState ?? '', { get repoKey() { return `${a.root}\0${ghRepo}`; } });
  const setState = ops.setState;
  /** A369: who gh is logged in as; a comment is ours only when this login wrote it. null when it cannot be told. */
  let viewerLogin = /** @type {string | null | undefined} */ (undefined);
  const viewer = () => {
    if (viewerLogin === undefined) {
      const r = a.gh(['api', 'user']);
      const l = r !== null && r.status === 0 ? String(parse(r.out)?.login ?? '') : '';
      viewerLogin = /^[A-Za-z0-9][A-Za-z0-9-]*(\[bot\])?$/.test(l) ? l : null;
    }
    return viewerLogin;
  };
  /** @param {{ author?: { login?: string } }} c */
  const mine = (c) => { const v = viewer(); return v !== null && String(c.author?.login ?? '') === v; };
  /** comment on the issue, editing our own earlier comment (found by the start of its body) in place. @param {string} num @param {string} id @param {string} startsWith @param {string} text */
  const upsertComment = (num, id, startsWith, text, hint = '') => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'gh-comment.'));
    try {
      const file = `${tmp}/body`;
      writeFileSync(file, latin1Buf(text));
      const v = ghr(['issue', 'view', num, '--json', 'comments']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      const own = (Array.isArray(j?.comments) ? j.comments : []).filter((/** @type {{ body: string, author?: { login?: string } }} */ c) => mine(c) && String(c.body).startsWith(startsWith));
      const last = own.length > 0 ? own[own.length - 1] : null;
      const cid = last ? String(last.url ?? '').replace(/^.*#issuecomment-/, '') : '';
      const slug = ghRepo !== '' ? ghRepo : '{owner}/{repo}';
      if (/^[0-9]+$/.test(cid) && a.gh(['api', '-X', 'PATCH', `repos/${slug}/issues/comments/${cid}`, '-F', `body=@${file}`])?.status === 0) return;
      if (ghr(['issue', 'comment', num, '--body-file', file]).status !== 0) die(a, `could not comment on issue ${num}${hint}`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  };

  switch (op) {
    case 'import': {
      if (n !== 3) usage(a, 'github.sh import <N|#N|GH-N|issue-url|owner/repo#N> <out TASK.md>');
      ready();
      const num = ref(argv[1]);
      const v = ghr(['issue', 'view', num, '--json', 'title,url,body,labels']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      if (!j) die(a, `cannot read issue ${num}`);
      let work = `${Buffer.from(String(j.body ?? ''), 'utf8').toString('latin1')}\n`;
      const labels = (Array.isArray(j.labels) ? j.labels : []).map((/** @type {{ name: string }} */ l) => Buffer.from(l.name, 'utf8').toString('latin1'));
      if (labels.length > 0 && !/^#+[ \t\n\v\f\r]+labels[ \t\n\v\f\r]*$/im.test(work)) work += `\n\n## Labels\n\n${labels.map((/** @type {string} */ l) => `- ${l}\n`).join('')}`;
      const text = importEngine(a, 'github', work, `GH-${num}`, Buffer.from(String(j.title ?? ''), 'utf8').toString('latin1'), `github ${j.url}`);
      writeFileSync(path.resolve(a.cwd, argv[2]), latin1Buf(text));
      return;
    }
    case 'publish': {
      if (n !== 3) usage(a, 'github.sh publish <GH-N> <report-file>');
      const id = argv[1];
      const num = idNumber(id);
      const rep = isFile(argv[2]) ? readText(argv[2]) : null;
      if (rep === null) die(a, `report file missing: ${argv[2]}`);
      ready();
      sourceRepoCheck(id);
      // A369: a report that holds a secret anywhere (a PEM block, a token split over two lines, a table cell) is not posted at all; it stays in the run
      if (textHoldsSecret(rep)) die(a, `the report holds what looks like a secret (a key, a token or a private key); nothing was posted. Remove it from .agents/runs/${id}/COMPLETION_REPORT.md and run publish-completion-report ${id} again`);
      if (viewer() === null) die(a, 'cannot tell which GitHub account gh is logged in as (gh api user failed); nothing was posted');
      const hash = sha(rep);
      // the body is made safe first (mentions and remote content neutralised, size bounded); the issue body is never edited
      const c = reportComment(id, hash, rep);
      if (c.truncated) a.err(`${a.name}: the report is longer than one comment carries; the comment is cut and says where the full report is\n`);
      // idempotent: edit our earlier report comment (marker prefix) in place; comment anew only when there is none
      upsertComment(num, id, commentMarkerStart(id), c.body, `. The report is kept in .agents/runs/${id}/COMPLETION_REPORT.md; fix the cause (network, gh access) and run publish-completion-report ${id} again`);
      if (!setState(num, 'done')) a.err(`${a.name}: report published, but the ${ops.labelOf('done')} label could not be set on issue ${num}${ops.labelHint()}\n`);
      a.out(`${num}#${hash}\n`);
      return;
    }
    case 'verify': {
      if (n !== 3) usage(a, 'github.sh verify <GH-N> <receipt>');
      const id = argv[1];
      const num = idNumber(id);
      let receipt = argv[2];
      if (isFile(receipt)) receipt = `${num}#${sha(readText(receipt) ?? '')}`;
      const at = receipt.indexOf('#');
      const want = at < 0 ? receipt : receipt.slice(at + 1);
      if (!(receipt.slice(0, at < 0 ? receipt.length : at) === num && want !== '' && want !== receipt)) die(a, `malformed receipt: ${receipt}`);
      ready();
      const v = ghr(['issue', 'view', num, '--json', 'comments']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      // A369: the comment must be one gh's own account wrote, and (when the run still holds the report) its body must be exactly what publish makes of that report
      const given = isFile(argv[2]) ? readText(argv[2]) : null;
      const inRun = readText(`${a.root}/.agents/runs/${id}/COMPLETION_REPORT.md`);
      const rep = given ?? (inRun !== null && sha(inRun) === want ? inRun : null);
      const expect = rep !== null && sha(rep) === want ? reportComment(id, want, rep).body : null;
      const comments = Array.isArray(j?.comments) ? j.comments : [];
      // A388 (issue 379): gh gives the body as decoded UTF-8 text, `expect` is the report's bytes as a latin1 string (readText): compare the same form, as gitlab.mjs and import do
      const u8 = (/** @type {unknown} */ b) => Buffer.from(String(b ?? ''), 'utf8').toString('latin1');
      const ok = comments.some((/** @type {{ body: string, author?: { login?: string } }} */ c) => mine(c) && (expect !== null ? u8(c.body).replace(/\n+$/, '') === expect.replace(/\n+$/, '') : u8(c.body).startsWith(`${commentMarkerStart(id)}${want} -->`)));
      if (!ok) die(a, `no completion-report comment of this account with that hash${expect !== null ? ' and that exact text' : ''} on issue ${num}`);
      return;
    }
    case 'followup': {
      if (n !== 3) usage(a, 'github.sh followup <GH-N> <waiver-file>');
      const id = argv[1];
      idNumber(id);
      const wf = isFile(argv[2]) ? readText(argv[2]) : null;
      if (wf === null) die(a, `waiver file missing: ${argv[2]}`);
      ready();
      const h1 = wf.split('\n').find((l) => l.startsWith('# '));
      const title = h1 !== undefined ? h1.slice(2) : `Follow-up of ${id}`;
      const r = ghr(['issue', 'create', '--title', Buffer.from(title, 'latin1').toString('utf8'), '--body-file', argv[2]]);
      if (r.err !== '') a.err(Buffer.from(r.err, 'utf8').toString('latin1')); // what gh says (the shell adapter let it through)
      if (r.status !== 0) die(a, 'could not create the follow-up issue');
      a.out(Buffer.from(r.out, 'utf8').toString('latin1'));
      return;
    }
    case 'statusblock': {
      if (n !== 3) usage(a, 'github.sh statusblock <GH-N> <block-file>');
      const id = argv[1];
      const num = idNumber(id);
      const block = statusCheck(a, id, argv[2]);
      ready();
      sourceRepoCheck(id);
      // the marker is the first line of our comment: the newest comment that starts with it is edited in place; comment anew only when there is none
      upsertComment(num, id, `<!-- proofline:status:${id} -->`, statusComment(id, block));
      return;
    }
    case 'ciresult': {
      // A427 (issue #431): the CI result of the delivery, its own comment (never the report comment: the report's digest and verify stay as published). The text is
      // the core's (ciresult.mjs, from gh's checks); it must start with this run's marker, is refused when it holds a secret, and its mentions are broken.
      if (n !== 3) usage(a, 'github.sh ciresult <GH-N> <file>');
      const id = argv[1];
      const num = idNumber(id);
      if (!isFile(argv[2])) die(a, `CI result file not found: ${argv[2]}`);
      const text = readText(argv[2]);
      const marker = `<!-- proofline:ci:${id} -->`;
      if (!text.startsWith(`${marker}\n`)) die(a, `the CI result does not start with the marker of ${id}; nothing was posted`);
      if (textHoldsSecret(text)) die(a, 'the CI result holds a secret; nothing was posted');
      ready();
      sourceRepoCheck(id);
      upsertComment(num, id, marker, safeLines(text));
      return;
    }
    case 'close': {
      // A390: the delivery's close. The number is the run's (GH-N, which the core checked against the run's recorded source); a run from another repository is refused
      if (n !== 2) usage(a, 'github.sh close <GH-N>');
      const id = argv[1];
      const num = idNumber(id);
      ready();
      sourceRepoCheck(id);
      if (!setState(num, 'done')) a.err(`${a.name}: the ${ops.labelOf('done')} label could not be set on issue ${num}${ops.labelHint()}\n`);
      const closed = ops.close(num);
      printSteps(a, ops);
      if (!closed) die(a, `issue ${num} could not be closed`);
      a.out('closed\n');
      return;
    }
    case 'reopen': {
      // A390: the rollback of a reopened or cancelled run: the issue is opened again (when closed) and carries the label of STATE
      if (n !== 3) usage(a, 'github.sh reopen <GH-N> <state>');
      const id = argv[1];
      const num = idNumber(id);
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      requireRun(a, 'github', id); // A393 review SEC-1: only the issue a run recorded
      ready();
      sourceRepoCheck(id);
      const opened = ops.reopen(num);
      const labelled = opened && setState(num, argv[2]);
      printSteps(a, ops);
      if (!opened) die(a, `issue ${num} could not be reopened`);
      if (!labelled) die(a, `issue ${num} was reopened, but its labels could not be updated${ops.labelHint()}`);
      a.out(`${argv[2]}\n`);
      return;
    }
    case 'create': {
      // A393: the task author's new task as a new issue of this project's repository; prints its task id
      if (n !== 3 && n !== 4) usage(a, 'github.sh create <title> <body-file> [label,label...]');
      if (argv[1].trim() === '' || /[\x00-\x1f\x7f]/.test(argv[1])) die(a, 'the title is empty or holds a control character');
      taskText(a, argv[2]);
      typedText(a, [argv[1], ...labelList(argv[3])]);
      ready();
      /** @type {string[]} */ const dropped = [];
      const num = ops.create(argv[1], argv[2], labelList(argv[3]), dropped);
      for (const l of dropped) a.err(`${a.name}: the repository has no label named ${l}; it was left out\n`);
      if (num === null) die(a, 'could not create the issue');
      a.out(`GH-${num}\n`);
      return;
    }
    case 'edit': {
      // A393: only on request (the issue is what people wrote): a new title, a new body, or both; `-` keeps one
      if (n !== 4) usage(a, 'github.sh edit <GH-N> <title|-> <body-file|->');
      const id = argv[1];
      const num = idNumber(id);
      const what = /** @type {{ title?: string, bodyFile?: string }} */ ({});
      if (argv[2] !== '-') { if (argv[2].trim() === '' || /[\x00-\x1f\x7f]/.test(argv[2])) die(a, 'the title is empty or holds a control character'); typedText(a, [argv[2]]); what.title = argv[2]; }
      if (argv[3] !== '-') { taskText(a, argv[3]); what.bodyFile = argv[3]; }
      if (what.title === undefined && what.bodyFile === undefined) usage(a, 'github.sh edit <GH-N> <title|-> <body-file|->  (at least one of the two)');
      requireRunOrCreated(a, 'github', id); // A442: or an issue task-op create made here
      ready();
      sourceRepoCheck(id);
      const ok = ops.edit(num, what);
      printSteps(a, ops);
      if (!ok) die(a, `issue ${num} could not be edited`);
      a.out('edited\n');
      return;
    }
    case 'comments': {
      if (n !== 2) usage(a, 'github.sh comments <GH-N>');
      const id = argv[1];
      const num = idNumber(id);
      requireRun(a, 'github', id);
      ready();
      sourceRepoCheck(id);
      const list = ops.comments(num, viewer());
      if (list === null) die(a, `the comments of issue ${num} could not be read`);
      a.out(commentsText(id, list));
      return;
    }
    case 'list': {
      // A427 (issue #427): every issue, open and closed, for check-coverage, trace and validate-task (read only). The list is asked for one more than LIST_MAX: a
      // repository with more issues is refused, never silently cut. Each issue is { id, title, state, url, body } (the body is the issue's text, data only).
      if (n !== 1) usage(a, 'github.sh list');
      ready();
      const v = ghr(['issue', 'list', '--state', 'all', '--limit', String(LIST_MAX + 1), '--json', 'number,title,state,url,body']);
      const j = v.status === 0 ? parse(v.out) : undefined;
      if (!Array.isArray(j)) die(a, `the issues could not be listed (gh issue list ${v.status !== 0 ? `failed: ${v.err.trim().split('\n')[0] ?? ''}` : 'returned unreadable data'})`);
      if (j.length > LIST_MAX) die(a, `the repository has more than ${LIST_MAX} issues; the list would be cut, so it is not read`);
      const list = j.map((/** @type {any} */ x) => ({ id: `GH-${Number(x?.number)}`, title: String(x?.title ?? ''), state: String(x?.state ?? ''), url: String(x?.url ?? ''), body: String(x?.body ?? '') }));
      if (list.some((x) => !/^GH-[1-9][0-9]*$/.test(x.id))) die(a, 'gh issue list returned an issue without a number');
      a.out(Buffer.from(`${JSON.stringify(list)}\n`, 'utf8').toString('latin1'));
      return;
    }
    case 'cancel': {
      // A393: the task is cancelled: closed as not planned (never as completed)
      if (n !== 2) usage(a, 'github.sh cancel <GH-N>');
      const id = argv[1];
      const num = idNumber(id);
      requireRun(a, 'github', id);
      ready();
      sourceRepoCheck(id);
      const ok = ops.cancel(num);
      printSteps(a, ops);
      if (!ok) die(a, `issue ${num} could not be cancelled`);
      a.out('cancelled\n');
      return;
    }
    default: { // status
      if (n !== 3) usage(a, 'github.sh status <GH-N> <backlog|todo|in-progress|review|done|parked>');
      const num = idNumber(argv[1]);
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      ready();
      sourceRepoCheck(argv[1]);
      if (!setState(num, argv[2])) die(a, `could not update labels on issue ${num}${ops.labelHint()}`);
      if (Object.keys(map).length > 0) printSteps(a, ops);
      a.out(`${argv[2]}\n`);
    }
  }
}
