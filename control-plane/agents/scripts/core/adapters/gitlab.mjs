// @ts-check
// The GitLab Issues task-integration adapter (issue #370). Only the `glab` CLI is used, and of it only `glab api` (argument arrays, JSON read in process): no token
// is read, stored or logged here, authentication is glab's own (`glab auth login`, or GITLAB_TOKEN in the user's environment). NOT TESTED against a real GitLab:
// written to the adapter contract and to the GitLab REST API v4, tested with a fake glab. The task ID of a run is GL-<issue iid>.
//   import <N|#N|GL-N|group/project#N> <out> | publish <GL-N> <report> | verify <GL-N> <receipt|report> | followup <GL-N> <waiver-file>
//   status <GL-N> <backlog|todo|in-progress|review|done|parked> | statusblock <GL-N> <block-file> | close <GL-N> | reopen <GL-N> <state>
//   create <title> <body-file> [labels] | edit <GL-N> <title|-> <body-file|-> | comments <GL-N> | cancel <GL-N>   (A393)
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STATUS_STATES, commentsText, die, importEngine, isFile, labelList, printSteps, readText, recordedIssue, requireRun, requireRunOrCreated, sha, statusCheck, statusComment, taskText, typedText, usage } from './lib.mjs';
import { latin1Buf } from '../wirebytes.mjs';
import { asciiLower } from '../shellglob.mjs';
import { commentMarkerStart, reportComment } from './comment.mjs';
import { textHoldsSecret } from '../secretscan.mjs';

/** @typedef {import('./lib.mjs').Adapter} Adapter */
/** @typedef {{ status: number, out: string, err: string }} ToolResult */
/** @typedef {Adapter & { glab: (args: string[]) => ToolResult | null }} GlabAdapter glab returns null when the tool is not usable */

/** @param {unknown} t */
const parse = (t) => { try { return JSON.parse(String(t)); } catch { return undefined; } };
const u8 = (/** @type {unknown} */ s) => Buffer.from(String(s ?? ''), 'utf8').toString('latin1'); // API text as a byte string
const arr = (/** @type {unknown} */ x) => (Array.isArray(x) ? x : []);

/** One run of the adapter. @param {GlabAdapter} a @param {string[]} argv */
export function runGitlab(a, argv) {
  const op = argv[0] ?? '';
  const n = argv.length;
  if (!['import', 'publish', 'verify', 'followup', 'status', 'statusblock', 'close', 'reopen', 'create', 'edit', 'comments', 'cancel'].includes(op)) usage(a, 'gitlab <import|publish|verify|followup|status|statusblock|close|reopen|create|edit|comments|cancel> ...');
  const map = a.statusMap ?? {};
  const cancelLabel = a.cancelState ?? '';
  const ours = (/** @type {string} */ l) => l.startsWith('proofline:') || Object.values(map).includes(l) || (cancelLabel !== '' && l === cancelLabel);
  const js = (/** @type {string} */ t) => Buffer.from(t, 'latin1').toString('utf8'); // a byte string as the text glab takes in an argument
  let proj = ':id'; // glab fills :id with the project of the current remote
  /** @param {string[]} args @returns {ToolResult} */
  const api = (args) => a.glab(['api', ...args]) ?? { status: 127, out: '', err: '' };
  /** @param {string} p @returns {any} */
  const get = (p) => { const r = api([p]); return r.status === 0 ? parse(r.out) : undefined; };
  const ready = () => {
    if (a.glab(['--version']) === null) die(a, 'the glab CLI is not installed (https://gitlab.com/gitlab-org/cli); nothing was changed');
    if ((a.glab(['auth', 'status']) ?? { status: 1 }).status !== 0) die(a, "glab is not authenticated; run 'glab auth login' (this adapter never handles tokens); nothing was changed");
  };
  /** sets proj; returns the issue iid. @param {string} ref0 */
  const ref = (ref0) => {
    proj = ':id';
    let m; let iid = '';
    if ((m = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+)#([0-9]+)$/.exec(ref0))) { proj = encodeURIComponent(m[1]); iid = m[2]; }
    else if ((m = /^(?:GL-|#)?([0-9]+)$/.exec(ref0))) iid = m[1];
    if (iid === '') die(a, `not a GitLab issue reference (expected N, #N, GL-N or group/project#N): ${ref0}`);
    return iid;
  };
  /** the run task ID (GL-<n> only). @param {string} id */
  const idNumber = (id) => { if (!/^GL-[0-9]+$/.test(id)) die(a, `task id must be GL-<issue iid>: ${id}`); return ref(id); };
  const issue = (/** @type {string} */ iid) => `projects/${proj}/issues/${iid}`;
  /** a run imported from another project's issue is never reported on this project's issue of the same number (as github, A369). @param {string} id */
  const sourceProjectCheck = (id) => {
    // A390 (review SEC-1): the anchored first line of the run's `## Context` section only (recordedSource); its project AND its number must match
    const src = recordedIssue('gitlab', readText(`${a.root}/.agents/runs/${id}/TASK.md`));
    if (src === null) return;
    if (src.repo === '' || `GL-${src.num}` !== id) die(a, `${id} is not the issue its run recorded as its source (${src.repo !== '' ? `${src.repo}#${src.num}` : 'an unreadable source line'}); nothing was posted or changed`);
    const own = String(get('projects/:id')?.path_with_namespace ?? '');
    if (own === '') die(a, `cannot tell this project's GitLab project, and ${id} came from ${src.repo}; nothing was posted`);
    if (asciiLower(own) !== asciiLower(src.repo)) die(a, `${id} came from an issue of ${src.repo}, this project is ${own}; nothing was posted`);
  };
  /**
   * The tracker operations of GitLab (A390, A393; the same entries as github.mjs: setState, close, reopen, create, edit, comments, cancel): exactly one state label (the mapped one, else `proofline:<state>`; only `proofline:` labels and
   * labels the map names are removed), close and reopen through `state_event`, each only when the issue is not already so. Changes are pushed to `steps`.
   */
  const ops = {
    steps: /** @type {string[]} */ ([]),
    labelOf: (/** @type {string} */ st) => map[st] ?? `proofline:${st}`,
    /** @param {string} iid @param {string} st */
    setState(iid, st) {
      const want = ops.labelOf(st);
      const j = get(issue(iid));
      if (!j) return false;
      const have = arr(j.labels).map(String);
      const rm = have.filter((l) => ours(l) && l !== want);
      if (have.includes(want) && rm.length === 0) return true;
      const ok = api(['-X', 'PUT', issue(iid), '-f', `add_labels=${want}`, ...(rm.length > 0 ? ['-f', `remove_labels=${rm.join(',')}`] : [])]).status === 0;
      if (ok) ops.steps.push(`label ${rm.length > 0 ? rm.join(',') : '-'} -> ${want}`);
      return ok;
    },
    /** @param {string} iid @param {'close' | 'reopen'} ev */
    stateEvent(iid, ev) {
      const s = String(get(issue(iid))?.state ?? '');
      if (s !== 'opened' && s !== 'closed') return false;
      if ((ev === 'close') === (s === 'closed')) return true;
      const ok = api(['-X', 'PUT', issue(iid), '-f', `state_event=${ev}`]).status === 0;
      if (ok) ops.steps.push(ev === 'close' ? 'open -> closed' : 'closed -> open');
      return ok;
    },
    /** @param {string} iid @returns {boolean} */
    close: (iid) => ops.stateEvent(iid, 'close'),
    /** @param {string} iid @returns {boolean} */
    reopen: (iid) => ops.stateEvent(iid, 'reopen'),
    /** A393: a new issue of this project; its iid, or null. @param {string} title @param {string} bodyFile @param {string[]} labels */
    create(title, bodyFile, labels) {
      const r = api(['-X', 'POST', 'projects/:id/issues', '-f', `title=${js(title)}`, '-F', `description=@${bodyFile}`, ...(labels.length > 0 ? ['-f', `labels=${js(labels.join(','))}`] : [])]);
      const iid = r.status === 0 ? String(parse(r.out)?.iid ?? '') : '';
      if (!/^[0-9]+$/.test(iid)) return null;
      ops.steps.push(`created ${iid}`);
      return iid;
    },
    /** A393: a new title and/or description (a file). @param {string} iid @param {{ title?: string, bodyFile?: string }} what */
    edit(iid, what) {
      const ok = api(['-X', 'PUT', issue(iid), ...(what.title !== undefined ? ['-f', `title=${js(what.title)}`] : []), ...(what.bodyFile !== undefined ? ['-F', `description=@${what.bodyFile}`] : [])]).status === 0;
      if (ok) ops.steps.push(`edited ${[what.title !== undefined ? 'title' : '', what.bodyFile !== undefined ? 'body' : ''].filter((x) => x !== '').join(' and ')}`);
      return ok;
    },
    /** A393: the notes people wrote (system notes left out), oldest first, as byte strings. @param {string} iid */
    comments: (iid) => notesOf(iid).filter((c) => c?.system !== true).map((c) => ({ author: u8(c?.author?.username), created: u8(c?.created_at), body: u8(c?.body), own: mine(c) })),
    /** A393: closed (GitLab has no close reason); proofline's state labels go, the cancelled label of the map is set when there is one. @param {string} iid */
    cancel(iid) {
      if (!ops.stateEvent(iid, 'close')) return false;
      const j = get(issue(iid));
      if (!j) return false;
      const have = arr(j.labels).map(String);
      const rm = have.filter((l) => ours(l) && l !== cancelLabel);
      const add = cancelLabel !== '' && !have.includes(cancelLabel);
      if (rm.length === 0 && !add) return true;
      const ok = api(['-X', 'PUT', issue(iid), ...(add ? ['-f', `add_labels=${cancelLabel}`] : []), ...(rm.length > 0 ? ['-f', `remove_labels=${rm.join(',')}`] : [])]).status === 0;
      if (ok) ops.steps.push(`label ${rm.length > 0 ? rm.join(',') : '-'} -> ${add ? cancelLabel : '-'}`);
      return ok;
    },
  };
  const setState = ops.setState;
  let viewerName = /** @type {string | null | undefined} */ (undefined);
  const viewer = () => {
    if (viewerName === undefined) { const l = String(get('user')?.username ?? ''); viewerName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(l) ? l : null; }
    return viewerName;
  };
  /** @param {{ author?: { username?: string } }} c */
  const mine = (c) => { const v = viewer(); return v !== null && String(c?.author?.username ?? '') === v; };
  /** every note of the issue: GitLab returns at most 100 per page, so pages are read until a short one (bounded at 100 pages). @param {string} iid */
  const notesOf = (iid) => {
    /** @type {any[]} */ const all = [];
    for (let page = 1; page <= 100; page++) {
      const got = arr(get(`${issue(iid)}/notes?per_page=100&sort=asc&page=${page}`));
      all.push(...got);
      if (got.length < 100) break;
    }
    return all;
  };
  /** a note on the issue, editing our own earlier note (found by the start of its body) in place. @param {string} iid @param {string} startsWith @param {string} text */
  const upsertNote = (iid, startsWith, text, hint = '') => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'glab-note.'));
    try {
      const file = `${tmp}/body`;
      writeFileSync(file, latin1Buf(text));
      const own = notesOf(iid).filter((c) => mine(c) && u8(c.body).startsWith(startsWith));
      const last = own.length > 0 ? own[own.length - 1] : null;
      if (last && /^[0-9]+$/.test(String(last.id)) && api(['-X', 'PUT', `${issue(iid)}/notes/${last.id}`, '-F', `body=@${file}`]).status === 0) return;
      if (api(['-X', 'POST', `${issue(iid)}/notes`, '-F', `body=@${file}`]).status !== 0) die(a, `could not comment on issue ${iid}${hint}`);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  };

  switch (op) {
    case 'import': {
      if (n !== 3) usage(a, 'gitlab import <N|#N|GL-N|group/project#N> <out TASK.md>');
      const iid = ref(argv[1]);
      ready();
      const j = get(issue(iid));
      if (!j) die(a, `cannot read issue ${iid}`);
      let work = `${u8(j.description)}\n`;
      const labels = arr(j.labels).map(u8);
      if (labels.length > 0 && !/^#+[ \t\n\v\f\r]+labels[ \t\n\v\f\r]*$/im.test(work)) work += `\n\n## Labels\n\n${labels.map((l) => `- ${l}\n`).join('')}`;
      const text = importEngine(a, 'gitlab', work, `GL-${iid}`, u8(j.title), `gitlab ${u8(j.web_url)}`);
      writeFileSync(path.resolve(a.cwd, argv[2]), latin1Buf(text));
      return;
    }
    case 'publish': {
      if (n !== 3) usage(a, 'gitlab publish <GL-N> <report-file>');
      const id = argv[1];
      const iid = idNumber(id);
      const rep = isFile(argv[2]) ? readText(argv[2]) : null;
      if (rep === null) die(a, `report file missing: ${argv[2]}`);
      if (textHoldsSecret(rep)) die(a, `the report holds what looks like a secret (a key, a token or a private key); nothing was posted. Remove it from .agents/runs/${id}/COMPLETION_REPORT.md and run publish-completion-report ${id} again`);
      ready();
      sourceProjectCheck(id);
      if (viewer() === null) die(a, 'cannot tell which GitLab account glab is logged in as (glab api user failed); nothing was posted');
      const hash = sha(rep);
      const c = reportComment(id, hash, rep);
      if (c.truncated) a.err(`${a.name}: the report is longer than one note carries; the note is cut and says where the full report is\n`);
      upsertNote(iid, commentMarkerStart(id), c.body, `. The report is kept in .agents/runs/${id}/COMPLETION_REPORT.md; fix the cause (network, glab access) and run publish-completion-report ${id} again`);
      if (!setState(iid, 'done')) a.err(`${a.name}: report published, but the ${ops.labelOf('done')} label could not be set on issue ${iid}\n`);
      a.out(`${iid}#${hash}\n`);
      return;
    }
    case 'verify': {
      if (n !== 3) usage(a, 'gitlab verify <GL-N> <receipt>');
      const id = argv[1];
      const iid = idNumber(id);
      let receipt = argv[2];
      if (isFile(receipt)) receipt = `${iid}#${sha(readText(receipt) ?? '')}`;
      const at = receipt.indexOf('#');
      const want = at < 0 ? '' : receipt.slice(at + 1);
      if (!(at > 0 && receipt.slice(0, at) === iid && want !== '')) die(a, `malformed receipt: ${receipt}`);
      ready();
      const given = isFile(argv[2]) ? readText(argv[2]) : null;
      const inRun = readText(`${a.root}/.agents/runs/${id}/COMPLETION_REPORT.md`);
      const rep = given ?? (inRun !== null && sha(inRun) === want ? inRun : null);
      const expect = rep !== null && sha(rep) === want ? reportComment(id, want, rep).body : null;
      const ok = notesOf(iid).some((c) => mine(c) && (expect !== null ? u8(c.body).replace(/\n+$/, '') === expect.replace(/\n+$/, '') : u8(c.body).startsWith(`${commentMarkerStart(id)}${want} -->`)));
      if (!ok) die(a, `no completion-report note of this account with that hash${expect !== null ? ' and that exact text' : ''} on issue ${iid}`);
      return;
    }
    case 'followup': {
      if (n !== 3) usage(a, 'gitlab followup <GL-N> <waiver-file>');
      const id = argv[1];
      idNumber(id);
      const wf = isFile(argv[2]) ? readText(argv[2]) : null;
      if (wf === null) die(a, `waiver file missing: ${argv[2]}`);
      ready();
      const h1 = wf.split('\n').find((l) => l.startsWith('# '));
      const title = h1 !== undefined ? h1.slice(2) : `Follow-up of ${id}`;
      const r = api(['-X', 'POST', 'projects/:id/issues', '-f', `title=${Buffer.from(title, 'latin1').toString('utf8')}`, '-F', `description=@${argv[2]}`]);
      const url = r.status === 0 ? String(parse(r.out)?.web_url ?? '') : '';
      if (url === '') die(a, 'could not create the follow-up issue');
      a.out(`${u8(url)}\n`);
      return;
    }
    case 'statusblock': {
      if (n !== 3) usage(a, 'gitlab statusblock <GL-N> <block-file>');
      const id = argv[1];
      const iid = idNumber(id);
      const block = statusCheck(a, id, argv[2]);
      ready();
      sourceProjectCheck(id);
      upsertNote(iid, `<!-- proofline:status:${id} -->`, statusComment(id, block));
      return;
    }
    case 'close': {
      // A390: the delivery's close (the core checked the number against the run's recorded source); a run from another project is refused
      if (n !== 2) usage(a, 'gitlab close <GL-N>');
      const id = argv[1];
      const iid = idNumber(id);
      ready();
      sourceProjectCheck(id);
      if (!setState(iid, 'done')) a.err(`${a.name}: the ${ops.labelOf('done')} label could not be set on issue ${iid}\n`);
      const closed = ops.close(iid);
      printSteps(a, ops);
      if (!closed) die(a, `issue ${iid} could not be closed`);
      a.out('closed\n');
      return;
    }
    case 'reopen': {
      // A390: the rollback of a reopened or cancelled run
      if (n !== 3) usage(a, 'gitlab reopen <GL-N> <state>');
      const id = argv[1];
      const iid = idNumber(id);
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      requireRun(a, 'gitlab', id); // A393 review SEC-1: only the issue a run recorded
      ready();
      sourceProjectCheck(id);
      const opened = ops.reopen(iid);
      const labelled = opened && setState(iid, argv[2]);
      printSteps(a, ops);
      if (!opened) die(a, `issue ${iid} could not be reopened`);
      if (!labelled) die(a, `issue ${iid} was reopened, but its labels could not be updated`);
      a.out(`${argv[2]}\n`);
      return;
    }
    case 'create': {
      // A393: the task author's new task as a new issue of this project; prints its task id
      if (n !== 3 && n !== 4) usage(a, 'gitlab create <title> <body-file> [label,label...]');
      if (argv[1].trim() === '' || /[\x00-\x1f\x7f]/.test(argv[1])) die(a, 'the title is empty or holds a control character');
      taskText(a, argv[2]);
      typedText(a, [argv[1], ...labelList(argv[3])]);
      ready();
      const iid = ops.create(argv[1], argv[2], labelList(argv[3]));
      if (iid === null) die(a, 'could not create the issue');
      a.out(`GL-${iid}\n`);
      return;
    }
    case 'edit': {
      // A393: only on request: a new title, a new description, or both; `-` keeps one
      if (n !== 4) usage(a, 'gitlab edit <GL-N> <title|-> <body-file|->');
      const id = argv[1];
      const iid = idNumber(id);
      const what = /** @type {{ title?: string, bodyFile?: string }} */ ({});
      if (argv[2] !== '-') { if (argv[2].trim() === '' || /[\x00-\x1f\x7f]/.test(argv[2])) die(a, 'the title is empty or holds a control character'); typedText(a, [argv[2]]); what.title = argv[2]; }
      if (argv[3] !== '-') { taskText(a, argv[3]); what.bodyFile = argv[3]; }
      if (what.title === undefined && what.bodyFile === undefined) usage(a, 'gitlab edit <GL-N> <title|-> <body-file|->  (at least one of the two)');
      requireRunOrCreated(a, 'gitlab', id); // A442: or an issue task-op create made here
      ready();
      sourceProjectCheck(id);
      const ok = ops.edit(iid, what);
      printSteps(a, ops);
      if (!ok) die(a, `issue ${iid} could not be edited`);
      a.out('edited\n');
      return;
    }
    case 'comments': {
      if (n !== 2) usage(a, 'gitlab comments <GL-N>');
      const id = argv[1];
      const iid = idNumber(id);
      requireRun(a, 'gitlab', id);
      ready();
      sourceProjectCheck(id);
      if (!get(issue(iid))) die(a, `the comments of issue ${iid} could not be read`);
      a.out(commentsText(id, ops.comments(iid)));
      return;
    }
    case 'cancel': {
      if (n !== 2) usage(a, 'gitlab cancel <GL-N>');
      const id = argv[1];
      const iid = idNumber(id);
      requireRun(a, 'gitlab', id);
      ready();
      sourceProjectCheck(id);
      const ok = ops.cancel(iid);
      printSteps(a, ops);
      if (!ok) die(a, `issue ${iid} could not be cancelled`);
      a.out('cancelled\n');
      return;
    }
    default: { // status
      if (n !== 3) usage(a, 'gitlab status <GL-N> <backlog|todo|in-progress|review|done|parked>');
      const iid = idNumber(argv[1]);
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      ready();
      sourceProjectCheck(argv[1]);
      if (!setState(iid, argv[2])) die(a, `could not update labels on issue ${iid}`);
      if (Object.keys(map).length > 0) printSteps(a, ops);
      a.out(`${argv[2]}\n`);
    }
  }
}
