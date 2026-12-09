// @ts-check
// The Jira Cloud and Linear task-integration adapters in Node (stage 6B, A216; the former jira.sh and linear.sh). NOT TESTED against a real service:
// written to the adapter contract (task-integrations/README.md) and tested with a fake `fetch`. They use `fetch` (no curl, no jq). The credential is
// put into a request header and nowhere else: no argument list, no log, no error message ever holds it, and an HTTP failure reports only the status.
//   jira:   JIRA_BASE_URL (https), JIRA_EMAIL, JIRA_API_TOKEN       the task ID is the issue key
//   linear: LINEAR_API_KEY (and LINEAR_API_URL, https only)         the task ID is the issue identifier
//   create (A393) needs the project or team: JIRA_PROJECT_KEY (PROJ), LINEAR_TEAM_KEY (ENG)
//   create <title> <body-file> [labels] | edit <ID> <title|-> <body-file|-> | comments <ID> | cancel <ID>   (A393, both)
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { MAP_STATES, MAX_STEPS, STATUS_STATES, checkId, commentsText, die, importEngine, isFile, labelList, printSteps, readText, requireRun, requireRunOrCreated, sha, statusCheck, statusComment, taskText, typedText, usage } from './lib.mjs';
import { latin1Buf } from '../wirebytes.mjs';
import { asciiLower, asciiUpper } from '../shellglob.mjs';

/** @typedef {import('./lib.mjs').Adapter} Adapter */

const TIMEOUT_MS = 30000;
const utf8 = (/** @type {string} */ s) => Buffer.from(s, 'latin1').toString('utf8'); // a byte string as the JS text the API takes
const bs = (/** @type {unknown} */ s) => Buffer.from(String(s ?? ''), 'utf8').toString('latin1'); // API text as a byte string

/** Does the text hold a character the shell adapters refused in a credential? @param {string} s */
const unsupported = (s) => s.includes('"') || s.includes('\\');

/**
 * One HTTP call: the parsed JSON (or the text) of a 2xx answer; any other answer or a transport error is an Error whose message holds the status only.
 * @param {Adapter} a @param {string} method @param {string} url @param {Record<string, string>} headers @param {unknown} [json]
 * @returns {Promise<any>}
 */
async function http(a, method, url, headers, json) {
  const f = a.fetch ?? fetch;
  let res;
  try {
    res = await f(url, { method, headers: { Accept: 'application/json', ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: json !== undefined ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  } catch { throw new Error('the request failed'); }
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  try { return text === '' ? {} : JSON.parse(text); } catch { return text; }
}

/** The minimal ADF document: one paragraph per non-empty line. @param {string} text a JS text */
function adf(text) {
  return { type: 'doc', version: 1, content: text.split('\n').filter((l) => l.length > 0).map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l }] })) };
}
/** The pull of a list. @param {unknown} x */
const arr = (x) => (Array.isArray(x) ? x : []);
const lc = (/** @type {unknown} */ s) => asciiLower(String(s ?? ''));

/** @typedef {{ ok: boolean, steps: string[], notes: string[], why?: string, skipped?: string }} Moved the result of one state change (A390) */

/**
 * Print the result of a state change and end the operation: a skip is a warning and exit 0, a failure names the issue and exits 1 (the steps already applied are printed first).
 * @param {Adapter} a @param {string} id @param {string} state @param {Moved} r @param {string} word what stdout ends with on success
 */
function finish(a, id, state, r, word) {
  printSteps(a, r);
  if (r.skipped) { a.err(`${a.name}: ${id}: ${r.skipped}; nothing was changed\n`); a.out('skipped\n'); return; }
  if (!r.ok) die(a, `could not move ${id} to ${state}: ${r.why ?? 'the tracker refused'}`);
  a.out(`${word}\n`);
}

/**
 * The arguments of `create` and `edit` (A393), checked before any request: a title without control characters, the text of a file without a secret.
 * @param {Adapter} a @param {string} title @param {string} file `-` keeps it (edit) @returns {{ title?: string, body?: string }}
 */
function taskArgs(a, title, file) {
  /** @type {{ title?: string, body?: string }} */ const w = {};
  if (title !== '-') { if (title.trim() === '' || /[\x00-\x1f\x7f]/.test(title)) die(a, 'the title is empty or holds a control character'); typedText(a, [title]); w.title = title; }
  if (file !== '-') w.body = taskText(a, file);
  return w;
}

/** The output of a create, an edit or a cancel (A393). @param {Adapter} a @param {string} id @param {string} what @param {Moved} r @param {string} word */
function done(a, id, what, r, word) {
  printSteps(a, r);
  if (r.skipped) { a.err(`${a.name}: ${id}: ${r.skipped}; nothing was changed\n`); a.out('skipped\n'); return; }
  if (!r.ok) die(a, `could not ${what} ${id}: ${r.why ?? 'the tracker refused'}`);
  a.out(`${word}\n`);
}

// ---- Jira -----------------------------------------------------------------------------------------------------------------------

/** @param {Adapter} a @param {string[]} argv */
export async function runJira(a, argv) {
  const op = argv[0] ?? '';
  const n = argv.length;
  if (!['import', 'publish', 'verify', 'followup', 'status', 'statusblock', 'close', 'reopen', 'create', 'edit', 'comments', 'cancel'].includes(op)) usage(a, 'jira.sh <import|publish|verify|followup|status|statusblock|close|reopen|create|edit|comments|cancel> ...');
  const keyOk = (/** @type {string} */ k) => { checkId(a, k); if (!/^[A-Z].*-[0-9]/s.test(k)) die(a, `not a Jira issue key (expected PROJ-123): ${k}`); };
  const base = a.env.JIRA_BASE_URL ?? ''; const email = a.env.JIRA_EMAIL ?? ''; const token = a.env.JIRA_API_TOKEN ?? '';
  const ready = () => {
    if (base === '' || email === '' || token === '') die(a, 'JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN must be set');
    if (!base.startsWith('https://')) die(a, 'JIRA_BASE_URL must start with https://');
    if (unsupported(email + token)) die(a, 'JIRA_EMAIL / JIRA_API_TOKEN contain unsupported characters');
  };
  const auth = { Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` };
  /** @param {string} method @param {string} p @param {unknown} [json] */
  const api = (method, p, json) => http(a, method, `${base.replace(/\/$/, '')}${p}`, auth, json);
  /** @param {string} key @param {string} state */
  const transition = async (key, state) => {
    const names = /** @type {Record<string, string>} */ ({ backlog: 'backlog', todo: 'to do', 'in-progress': 'in progress', done: 'done' });
    const tn = names[state];
    if (tn === undefined) die(a, `unknown status: ${state} (backlog|todo|in-progress|done)`);
    try {
      const t = await api('GET', `/rest/api/3/issue/${key}/transitions`);
      const hit = arr(t?.transitions).find((x) => String(x?.name ?? '').toLowerCase() === tn);
      if (!hit) return false;
      await api('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: String(hit.id) } });
      return true;
    } catch { return false; }
  };
  const map = a.statusMap ?? {};
  const mapped = Object.keys(map).length > 0;
  const DEFAULT = /** @type {Record<string, string>} */ ({ backlog: 'backlog', todo: 'to do', 'in-progress': 'in progress', done: 'done' });
  const RANK = /** @type {Record<string, number>} */ ({ new: 0, indeterminate: 1, done: 2 });
  /**
   * A390: move KEY to the workflow state (or transition) named for STATE. A transition offered from the current status that is named like the target, or leads to it, is
   * taken. Otherwise the walk takes one of the offered transitions toward it and asks again, at most MAX_STEPS times and never to a status it has been in: first a status of
   * the project's line (the mapped or default names of todo, in-progress, review, done, in that order) between here and the target, nearest to the target; then one whose
   * status category (new, indeterminate, done) moves the least in the direction of the target (forward unless the target comes earlier on the line, or is todo or backlog);
   * then the tracker's own order. A status the map does not know is no stop: the walk starts from it and says so (`unmapped:`).
   * @param {string} key @param {string} state @returns {Promise<Moved>}
   */
  const walk = async (key, state) => {
    /** @type {Moved} */ const r = { ok: false, steps: [], notes: [] };
    const target = state === 'cancelled' ? (a.cancelState || undefined) : map[state] ?? DEFAULT[state];
    if (target === undefined) return { ...r, skipped: `no tracker state is mapped for ${state} (set tasks.status_map.${state})` };
    const line = MAP_STATES.filter((s) => s !== 'parked').map((s) => lc(map[s] ?? DEFAULT[s] ?? '')).filter((s) => s !== '');
    const ti = line.indexOf(lc(target));
    let cur = ''; let cat = '';
    try { const i = await api('GET', `/rest/api/3/issue/${key}?fields=status`); cur = String(i?.fields?.status?.name ?? ''); cat = String(i?.fields?.status?.statusCategory?.key ?? ''); } catch { return { ...r, why: 'its status could not be read' }; }
    if (lc(cur) === lc(target)) return { ...r, ok: true };
    const known = [...Object.values(map), ...Object.values(DEFAULT)].map(lc);
    if (cur !== '' && !known.includes(lc(cur))) r.notes.push(`unmapped: ${cur}`);
    const ci0 = line.indexOf(lc(cur));
    const forward = ci0 >= 0 && ti >= 0 ? ti > ci0 : state !== 'todo' && state !== 'backlog';
    const visited = new Set([lc(cur)]);
    const toName = (/** @type {any} */ x) => String(x?.to?.name ?? x?.name ?? '');
    for (let n2 = 0; n2 < MAX_STEPS; n2++) {
      let offered;
      try { offered = arr((await api('GET', `/rest/api/3/issue/${key}/transitions`))?.transitions); } catch { return { ...r, why: 'its transitions could not be read' }; }
      const hit = offered.find((x) => lc(x?.name) === lc(target) || lc(toName(x)) === lc(target));
      const ci = line.indexOf(lc(cur));
      const rank = (/** @type {string} */ k) => RANK[k] ?? RANK[cat] ?? 1;
      const scored = offered.map((x, i) => {
        const li = line.indexOf(lc(toName(x)));
        const onLine = ti >= 0 && li >= 0 && (forward ? li > ci && li < ti : li < ci && li > ti);
        const d = rank(String(x?.to?.statusCategory?.key ?? '')) - rank(cat);
        return { x, i, onLine, dist: onLine ? Math.abs(ti - li) : 0, d, ok: toName(x) !== '' && !visited.has(lc(toName(x))) && (onLine || (forward ? d >= 0 : d <= 0)) };
      }).filter((s) => s.ok).sort((p, q) => Number(q.onLine) - Number(p.onLine) || p.dist - q.dist || Math.abs(p.d) - Math.abs(q.d) || p.i - q.i);
      const pick = hit ?? scored[0]?.x;
      if (!pick) return { ...r, why: `no transition leads from ${cur} toward ${target}` };
      try { await api('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: String(pick.id) } }); } catch { return { ...r, why: `the transition from ${cur} to ${toName(pick)} was refused` }; }
      r.steps.push(`${cur} -> ${toName(pick)}`);
      if (pick === hit) return { ...r, ok: true };
      cur = toName(pick); cat = String(pick?.to?.statusCategory?.key ?? cat);
      visited.add(lc(cur));
    }
    return { ...r, why: `${target} was not reached in ${MAX_STEPS} steps` };
  };
  /**
   * The tracker operations of Jira (A390, A393; the same entries as github.mjs). Without tasks.status_map a state change is the transition named like the state, as
   * before. `cancel` walks to tasks.status_map.cancelled (a state or transition name); without it the cancel is skipped with a warning (no state is guessed).
   */
  const ops = {
    /** @param {string} key @param {string} state @returns {Promise<Moved>} */
    setState: async (key, state) => {
      if (mapped) return walk(key, state);
      if (DEFAULT[state] === undefined) return { ok: false, steps: [], notes: [], skipped: `no tracker state is mapped for ${state} (set tasks.status_map.${state})` };
      return (await transition(key, state)) ? { ok: true, steps: [], notes: [] } : { ok: false, steps: [], notes: [], why: `no matching workflow transition for ${state}` };
    },
    /** @param {string} key @returns {Promise<Moved>} */
    close: (key) => ops.setState(key, 'done'),
    /** @param {string} key @param {string} state @returns {Promise<Moved>} */
    reopen: (key, state) => ops.setState(key, state),
    /** @param {string} key @returns {Promise<Moved>} */
    cancel: (key) => walk(key, 'cancelled'),
    /** A393: a new issue (type Task) of JIRA_PROJECT_KEY; its key, or ''. @param {string} project @param {{ title?: string, body?: string }} w @param {string[]} labels */
    create: async (project, w, labels) => {
      try {
        const c = await api('POST', '/rest/api/3/issue', { fields: { project: { key: project }, summary: utf8(w.title ?? ''), issuetype: { name: 'Task' }, description: adf(utf8(w.body ?? '')), ...(labels.length > 0 ? { labels: labels.map((l) => utf8(l).replace(/[ \t]+/g, '-')) } : {}) } });
        return /^[A-Z][A-Z0-9_]*-[0-9]+$/.test(String(c?.key ?? '')) ? String(c.key) : '';
      } catch { return ''; }
    },
    /** A393: a new summary and/or description. @param {string} key @param {{ title?: string, body?: string }} w @returns {Promise<Moved>} */
    edit: async (key, w) => {
      try { await api('PUT', `/rest/api/3/issue/${key}`, { fields: { ...(w.title !== undefined ? { summary: utf8(w.title) } : {}), ...(w.body !== undefined ? { description: adf(utf8(w.body)) } : {}) } }); } catch { return { ok: false, steps: [], notes: [], why: 'the tracker refused the edit' }; }
      return { ok: true, steps: [`edited ${[w.title !== undefined ? 'title' : '', w.body !== undefined ? 'body' : ''].filter((x) => x !== '').join(' and ')}`], notes: [] };
    },
    /** A393: every comment as byte strings (API v2 gives the body as text; `own`: written by the account of JIRA_EMAIL, `myself`), or null. @param {string} key */
    comments: async (key) => {
      let me = '';
      try { me = String((await api('GET', '/rest/api/3/myself'))?.accountId ?? ''); } catch { me = ''; }
      try { return arr((await api('GET', `/rest/api/2/issue/${key}/comment?maxResults=1000&orderBy=created`))?.comments).map((c) => ({ author: bs(c?.author?.displayName ?? c?.author?.accountId), created: bs(c?.created), body: bs(typeof c?.body === 'string' ? c.body : JSON.stringify(c?.body ?? '')), own: me !== '' && String(c?.author?.accountId ?? '') === me })); } catch { return null; }
    },
  };
  const id = argv[1];
  switch (op) {
    case 'create': {
      if (n !== 3 && n !== 4) usage(a, 'jira.sh create <title> <body-file> [label,label...]');
      const w = taskArgs(a, argv[1], argv[2]);
      typedText(a, labelList(argv[3]));
      ready();
      const project = a.env.JIRA_PROJECT_KEY ?? '';
      if (!/^[A-Z][A-Z0-9_]*$/.test(project)) die(a, 'JIRA_PROJECT_KEY must be set to the key of the project the new issue goes to (PROJ)');
      const key = await ops.create(project, w, labelList(argv[3]));
      if (key === '') die(a, 'could not create the issue');
      a.out(`${key}\n`);
      return;
    }
    case 'edit': {
      if (n !== 4) usage(a, 'jira.sh edit <KEY-N> <title|-> <body-file|->');
      keyOk(id);
      const w = taskArgs(a, argv[2], argv[3]);
      if (w.title === undefined && w.body === undefined) usage(a, 'jira.sh edit <KEY-N> <title|-> <body-file|->  (at least one of the two)');
      requireRunOrCreated(a, 'jira', id); // A442: or an issue task-op create made here
      ready();
      done(a, id, 'edit', await ops.edit(id, w), 'edited');
      return;
    }
    case 'comments': {
      if (n !== 2) usage(a, 'jira.sh comments <KEY-N>');
      keyOk(id); requireRun(a, 'jira', id); ready();
      const list = await ops.comments(id);
      if (list === null) die(a, `the comments of ${id} could not be read`);
      a.out(commentsText(id, list));
      return;
    }
    case 'cancel': {
      if (n !== 2) usage(a, 'jira.sh cancel <KEY-N>');
      keyOk(id); requireRun(a, 'jira', id); ready();
      done(a, id, 'cancel', await ops.cancel(id), 'cancelled');
      return;
    }
    case 'close': {
      if (n !== 2) usage(a, 'jira.sh close <KEY-N>');
      keyOk(id); ready();
      finish(a, id, 'done', await ops.close(id), 'closed');
      return;
    }
    case 'reopen': {
      if (n !== 3) usage(a, 'jira.sh reopen <KEY-N> <state>');
      keyOk(id);
      requireRun(a, 'jira', id); // A393 review SEC-1: only the issue a run recorded
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      ready();
      finish(a, id, argv[2], await ops.reopen(id, argv[2]), argv[2]);
      return;
    }
    case 'import': {
      if (n !== 3) usage(a, 'jira.sh import <KEY-N> <out TASK.md>');
      keyOk(id); ready();
      let raw;
      try { raw = await api('GET', `/rest/api/2/issue/${id}?fields=summary,description,labels,components`); } catch { die(a, `cannot read issue ${id}`); }
      const f = raw?.fields ?? {};
      const desc = typeof f.description === 'string' ? f.description : f.description ? JSON.stringify(f.description) : '';
      const work = `## Description\n\n${bs(desc)}\n\n\n## Labels\n\n${arr(f.labels).map((l) => `- ${bs(l)}\n`).join('')}\n\n## Components\n\n${arr(f.components).map((c) => `- ${bs(c?.name)}\n`).join('')}`;
      const text = importEngine(a, 'jira', work, id, bs(f.summary), `jira ${base.replace(/\/$/, '')}/browse/${id}`);
      writeFileSync(path.resolve(a.cwd, argv[2]), latin1Buf(text));
      return;
    }
    case 'publish': {
      if (n !== 3) usage(a, 'jira.sh publish <KEY-N> <report-file>');
      keyOk(id);
      const rep = isFile(argv[2]) ? readText(argv[2]) : null;
      if (rep === null) die(a, `report file missing: ${argv[2]}`);
      ready();
      const hash = sha(rep);
      try { await api('POST', `/rest/api/3/issue/${id}/comment`, { body: adf(utf8(`proofline-completion-report ${id} sha256:${hash}\n${rep}`)) }); } catch { die(a, `could not comment on ${id}`); }
      if (!(await ops.setState(id, 'done')).ok) a.err(`${a.name}: report published, but the Done transition could not be applied to ${id}\n`);
      a.out(`${id}#${hash}\n`);
      return;
    }
    case 'verify': {
      if (n !== 3) usage(a, 'jira.sh verify <KEY-N> <receipt>');
      keyOk(id);
      let receipt = argv[2];
      if (isFile(receipt)) receipt = `${id}#${sha(readText(receipt) ?? '')}`;
      const at = receipt.indexOf('#');
      const want = at < 0 ? receipt : receipt.slice(at + 1);
      if (!(receipt.slice(0, at < 0 ? receipt.length : at) === id && want !== '' && want !== receipt)) die(a, `malformed receipt: ${receipt}`);
      ready();
      let text;
      try { text = JSON.stringify(await api('GET', `/rest/api/3/issue/${id}/comment?maxResults=1000`)); } catch { die(a, `no completion-report comment with that hash on ${id}`); }
      if (!text.includes(`proofline-completion-report ${id} sha256:${want}`)) die(a, `no completion-report comment with that hash on ${id}`);
      return;
    }
    case 'followup': {
      if (n !== 3) usage(a, 'jira.sh followup <KEY-N> <waiver-file>');
      keyOk(id);
      const wf = isFile(argv[2]) ? readText(argv[2]) : null;
      if (wf === null) die(a, `waiver file missing: ${argv[2]}`);
      ready();
      const h1 = wf.split('\n').find((l) => l.startsWith('# '));
      const title = h1 !== undefined ? h1.slice(2) : `Follow-up of ${id}`;
      let created;
      try { created = await api('POST', '/rest/api/3/issue', { fields: { project: { key: id.split('-')[0] }, summary: utf8(title), issuetype: { name: 'Task' }, description: adf(utf8(wf)) } }); } catch { die(a, 'could not create the follow-up issue'); }
      if (!created?.key) die(a, 'Jira returned no issue key');
      a.out(`${created.key}\n`);
      return;
    }
    case 'statusblock': {
      if (n !== 3) usage(a, 'jira.sh statusblock <KEY-N> <block-file>');
      keyOk(id);
      const block = statusCheck(a, id, argv[2]);
      ready();
      const payload = { body: adf(utf8(statusComment(id, block))) };
      // the marker text opens our comment: the newest comment whose body starts with it is edited in place (PUT); a new one only when there is none
      let cid = '';
      try {
        const c = await api('GET', `/rest/api/3/issue/${id}/comment?maxResults=1000`);
        const mine = arr(c?.comments).filter((x) => String(x?.body?.content?.[0]?.content?.[0]?.text ?? '').startsWith(`<!-- proofline:status:${id} -->`));
        cid = mine.length > 0 ? String(mine[mine.length - 1].id ?? '') : '';
      } catch { cid = ''; }
      if (/[^0-9]/.test(cid)) cid = '';
      if (cid !== '') { try { await api('PUT', `/rest/api/3/issue/${id}/comment/${cid}`, payload); } catch { die(a, `could not update the status comment on ${id}`); } } else { try { await api('POST', `/rest/api/3/issue/${id}/comment`, payload); } catch { die(a, `could not comment on ${id}`); } }
      return;
    }
    default: {
      if (n !== 3) usage(a, 'jira.sh status <KEY-N> <backlog|todo|in-progress|review|done|parked>');
      keyOk(id); ready();
      if (!mapped) {
        // unchanged without tasks.status_map (the golden calls of A390)
        if (DEFAULT[argv[2]] === undefined && STATUS_STATES.includes(argv[2])) { finish(a, id, argv[2], await ops.setState(id, argv[2]), argv[2]); return; }
        if (!(await transition(id, argv[2]))) die(a, `no matching workflow transition for ${argv[2]} on ${id}`);
        a.out(`${argv[2]}\n`);
        return;
      }
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      finish(a, id, argv[2], await ops.setState(id, argv[2]), argv[2]);
    }
  }
}

// ---- Linear ---------------------------------------------------------------------------------------------------------------------

/** @param {Adapter} a @param {string[]} argv */
export async function runLinear(a, argv) {
  const op = argv[0] ?? '';
  const n = argv.length;
  if (!['import', 'publish', 'verify', 'followup', 'status', 'statusblock', 'close', 'reopen', 'create', 'edit', 'comments', 'cancel'].includes(op)) usage(a, 'linear.sh <import|publish|verify|followup|status|statusblock|close|reopen|create|edit|comments|cancel> ...');
  const keyOk = (/** @type {string} */ k) => { checkId(a, k); if (!/^[A-Za-z].*-[0-9]/s.test(k)) die(a, `not a Linear issue identifier (expected TEAM-123): ${k}`); };
  const key = a.env.LINEAR_API_KEY ?? '';
  const url = a.env.LINEAR_API_URL || 'https://api.linear.app/graphql'; // an empty value is unset (the shell's :-)
  const ready = () => {
    if (key === '') die(a, 'LINEAR_API_KEY must be set');
    if (unsupported(key)) die(a, 'LINEAR_API_KEY contains unsupported characters');
    if (!url.startsWith('https://')) die(a, 'LINEAR_API_URL must start with https:// (the API key is sent there)');
  };
  /** the response data; fails on a transport error and on a GraphQL `errors` member. @param {string} query @param {Record<string, unknown>} variables @returns {Promise<any>} */
  const gql = async (query, variables) => {
    const r = await http(a, 'POST', url, { Authorization: key }, { query, variables });
    if (r === null || typeof r !== 'object' || r.errors !== undefined && r.errors !== null) throw new Error('GraphQL error');
    return r;
  };
  /** @param {string} id @param {string} state */
  const setState = async (id, state) => {
    const types = /** @type {Record<string, string>} */ ({ backlog: 'backlog', todo: 'unstarted', 'in-progress': 'started', done: 'completed' });
    const st = types[state];
    if (st === undefined) die(a, `unknown status: ${state} (backlog|todo|in-progress|done)`);
    try {
      const r = await gql('query($id:String!){issue(id:$id){team{states{nodes{id type}}}}}', { id });
      const hit = arr(r?.data?.issue?.team?.states?.nodes).find((x) => x?.type === st);
      if (!hit?.id) return false;
      await gql('mutation($id:String!,$s:String!){issueUpdate(id:$id,input:{stateId:$s}){success}}', { id, s: hit.id });
      return true;
    } catch { return false; }
  };
  const map = a.statusMap ?? {};
  const mapped = Object.keys(map).length > 0;
  const TYPES = /** @type {Record<string, string>} */ ({ backlog: 'backlog', todo: 'unstarted', 'in-progress': 'started', done: 'completed' });
  /**
   * A390: Linear has no transition rules (any workflow state can be set), so a mapped state is always one step: the team's state of that name, else (no mapping) the first
   * state of the default type. A current state the map does not name is no stop (`unmapped:`); a name the team lacks is a failure.
   * @param {string} id @param {string} state @returns {Promise<Moved>}
   */
  const moveTo = async (id, state) => {
    /** @type {Moved} */ const r = { ok: false, steps: [], notes: [] };
    // A393: `cancelled` is the cancel's own key (tasks.status_map.cancelled), else the first state of type canceled
    const want = state === 'cancelled' ? (a.cancelState || undefined) : map[state];
    const type = state === 'cancelled' ? 'canceled' : TYPES[state];
    if (want === undefined && type === undefined) return { ...r, skipped: `no tracker state is mapped for ${state} (set tasks.status_map.${state})` };
    let q;
    try { q = await gql('query($id:String!){issue(id:$id){state{id name} team{states{nodes{id name type position}}}}}', { id }); } catch { return { ...r, why: 'its workflow states could not be read' }; }
    const nodes = arr(q?.data?.issue?.team?.states?.nodes).slice().sort((x, y) => Number(x?.position ?? 0) - Number(y?.position ?? 0));
    const cur = q?.data?.issue?.state ?? {};
    const hit = want !== undefined ? nodes.find((x) => lc(x?.name) === lc(want)) : nodes.find((x) => x?.type === type);
    if (!hit?.id) return { ...r, why: want !== undefined ? `the team has no workflow state named ${want}` : `the team has no ${type} state` };
    if (String(cur.id ?? '') === String(hit.id)) return { ...r, ok: true };
    const curName = String(cur.name ?? '');
    if (mapped && curName !== '' && !Object.values(map).map(lc).includes(lc(curName))) r.notes.push(`unmapped: ${curName}`);
    try { await gql('mutation($id:String!,$s:String!){issueUpdate(id:$id,input:{stateId:$s}){success}}', { id, s: hit.id }); } catch { return { ...r, why: `setting ${String(hit.name ?? '')} was refused` }; }
    r.steps.push(`${curName} -> ${String(hit.name ?? '')}`);
    return { ...r, ok: true };
  };
  /**
   * The tracker operations of Linear (A390, A393; the same entries as github.mjs). Without tasks.status_map a state change is the first state of the default type, as
   * before; `cancel` sets tasks.status_map.cancelled, else the team's first state of type canceled. Every value goes in as a GraphQL variable.
   */
  const ops = {
    /** @param {string} id @param {string} state @returns {Promise<Moved>} */
    setState: async (id, state) => {
      if (mapped) return moveTo(id, state);
      if (TYPES[state] === undefined) return { ok: false, steps: [], notes: [], skipped: `no tracker state is mapped for ${state} (set tasks.status_map.${state})` };
      return (await setState(id, state)) ? { ok: true, steps: [], notes: [] } : { ok: false, steps: [], notes: [], why: `no ${TYPES[state]} state could be set` };
    },
    /** @param {string} id @returns {Promise<Moved>} */
    close: (id) => ops.setState(id, 'done'),
    /** @param {string} id @param {string} state @returns {Promise<Moved>} */
    reopen: (id, state) => ops.setState(id, state),
    /** @param {string} id @returns {Promise<Moved>} */
    cancel: (id) => moveTo(id, 'cancelled'),
    /** A393: a new issue of the team LINEAR_TEAM_KEY; its identifier, or ''. A label the team does not have is left out with a warning. @param {string} teamKey @param {{ title?: string, body?: string }} w @param {string[]} labels */
    create: async (teamKey, w, labels) => {
      let team;
      try { team = arr((await gql('query($k:String!){teams(filter:{key:{eq:$k}}){nodes{id labels{nodes{id name}}}}}', { k: teamKey }))?.data?.teams?.nodes)[0]; } catch { return ''; }
      if (!team?.id) return '';
      const have = arr(team.labels?.nodes);
      /** @type {string[]} */ const ids = [];
      for (const l of labels) { const hit = have.find((x) => lc(x?.name) === lc(utf8(l))); if (hit?.id) ids.push(String(hit.id)); else a.err(`${a.name}: the team has no label named ${l}; it was left out\n`); }
      try {
        const c = await gql('mutation($in:IssueCreateInput!){issueCreate(input:$in){issue{identifier}}}', { in: { teamId: String(team.id), title: utf8(w.title ?? ''), description: utf8(w.body ?? ''), ...(ids.length > 0 ? { labelIds: ids } : {}) } });
        const k = String(c?.data?.issueCreate?.issue?.identifier ?? '');
        return /^[A-Za-z][A-Za-z0-9]*-[0-9]+$/.test(k) ? k : '';
      } catch { return ''; }
    },
    /** A393: a new title and/or description. @param {string} id @param {{ title?: string, body?: string }} w @returns {Promise<Moved>} */
    edit: async (id, w) => {
      try { await gql('mutation($id:String!,$in:IssueUpdateInput!){issueUpdate(id:$id,input:$in){success}}', { id, in: { ...(w.title !== undefined ? { title: utf8(w.title) } : {}), ...(w.body !== undefined ? { description: utf8(w.body) } : {}) } }); } catch { return { ok: false, steps: [], notes: [], why: 'the tracker refused the edit' }; }
      return { ok: true, steps: [`edited ${[w.title !== undefined ? 'title' : '', w.body !== undefined ? 'body' : ''].filter((x) => x !== '').join(' and ')}`], notes: [] };
    },
    /** A393: the comments as byte strings, oldest first, or null. @param {string} id */
    comments: async (id) => {
      try {
        const r = await gql('query($id:String!){viewer{id} issue(id:$id){comments(first:250){nodes{body createdAt user{id name}}}}}', { id });
        const me = String(r?.data?.viewer?.id ?? '');
        return arr(r?.data?.issue?.comments?.nodes).map((c) => ({ author: bs(c?.user?.name), created: bs(c?.createdAt), body: bs(c?.body), own: me !== '' && String(c?.user?.id ?? '') === me })).sort((x, y) => (x.created < y.created ? -1 : x.created > y.created ? 1 : 0));
      } catch { return null; }
    },
  };
  const id = argv[1];
  switch (op) {
    case 'create': {
      if (n !== 3 && n !== 4) usage(a, 'linear.sh create <title> <body-file> [label,label...]');
      const w = taskArgs(a, argv[1], argv[2]);
      typedText(a, labelList(argv[3]));
      ready();
      const team = a.env.LINEAR_TEAM_KEY ?? '';
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(team)) die(a, 'LINEAR_TEAM_KEY must be set to the key of the team the new issue goes to (ENG)');
      const key = await ops.create(team, w, labelList(argv[3]));
      if (key === '') die(a, 'could not create the issue');
      a.out(`${asciiUpper(key)}\n`);
      return;
    }
    case 'edit': {
      if (n !== 4) usage(a, 'linear.sh edit <TEAM-N> <title|-> <body-file|->');
      keyOk(id);
      const w = taskArgs(a, argv[2], argv[3]);
      if (w.title === undefined && w.body === undefined) usage(a, 'linear.sh edit <TEAM-N> <title|-> <body-file|->  (at least one of the two)');
      requireRunOrCreated(a, 'linear', id); // A442: or an issue task-op create made here
      ready();
      done(a, id, 'edit', await ops.edit(id, w), 'edited');
      return;
    }
    case 'comments': {
      if (n !== 2) usage(a, 'linear.sh comments <TEAM-N>');
      keyOk(id); requireRun(a, 'linear', id); ready();
      const list = await ops.comments(id);
      if (list === null) die(a, `the comments of ${id} could not be read`);
      a.out(commentsText(id, list));
      return;
    }
    case 'cancel': {
      if (n !== 2) usage(a, 'linear.sh cancel <TEAM-N>');
      keyOk(id); requireRun(a, 'linear', id); ready();
      done(a, id, 'cancel', await ops.cancel(id), 'cancelled');
      return;
    }
    case 'close': {
      if (n !== 2) usage(a, 'linear.sh close <TEAM-N>');
      keyOk(id); ready();
      finish(a, id, 'done', await ops.close(id), 'closed');
      return;
    }
    case 'reopen': {
      if (n !== 3) usage(a, 'linear.sh reopen <TEAM-N> <state>');
      keyOk(id);
      requireRun(a, 'linear', id); // A393 review SEC-1: only the issue a run recorded
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      ready();
      finish(a, id, argv[2], await ops.reopen(id, argv[2]), argv[2]);
      return;
    }
    case 'import': {
      if (n !== 3) usage(a, 'linear.sh import <TEAM-N> <out TASK.md>');
      keyOk(id); ready();
      let raw;
      try { raw = await gql('query($id:String!){issue(id:$id){title description url labels{nodes{name}}}}', { id }); } catch { die(a, `cannot read issue ${id}`); }
      const i = raw?.data?.issue ?? {};
      const work = `${bs(i.description)}\n\n\n## Labels\n\n${arr(i.labels?.nodes).map((l) => `- ${bs(l?.name)}\n`).join('')}`;
      const text = importEngine(a, 'linear', work, id, bs(i.title), `linear ${bs(i.url)}`);
      writeFileSync(path.resolve(a.cwd, argv[2]), latin1Buf(text));
      return;
    }
    case 'publish': {
      if (n !== 3) usage(a, 'linear.sh publish <TEAM-N> <report-file>');
      keyOk(id);
      const rep = isFile(argv[2]) ? readText(argv[2]) : null;
      if (rep === null) die(a, `report file missing: ${argv[2]}`);
      ready();
      const hash = sha(rep);
      const text = `<!-- proofline:completion-report ${id} sha256:${hash} -->\n${rep.replace(/\n+$/, '')}`; // a command substitution drops the trailing newlines
      try { await gql('mutation($i:String!,$b:String!){commentCreate(input:{issueId:$i,body:$b}){success}}', { i: id, b: utf8(text) }); } catch { die(a, `could not comment on ${id}`); }
      if (!(await ops.setState(id, 'done')).ok) a.err(`${a.name}: report published, but the completed state could not be set on ${id}\n`);
      a.out(`${id}#${hash}\n`);
      return;
    }
    case 'verify': {
      if (n !== 3) usage(a, 'linear.sh verify <TEAM-N> <receipt>');
      keyOk(id);
      let receipt = argv[2];
      if (isFile(receipt)) receipt = `${id}#${sha(readText(receipt) ?? '')}`;
      const at = receipt.indexOf('#');
      const want = at < 0 ? receipt : receipt.slice(at + 1);
      if (!(receipt.slice(0, at < 0 ? receipt.length : at) === id && want !== '' && want !== receipt)) die(a, `malformed receipt: ${receipt}`);
      ready();
      let bodies = [];
      try { const r = await gql('query($id:String!){issue(id:$id){comments(first:250){nodes{body}}}}', { id }); bodies = arr(r?.data?.issue?.comments?.nodes).map((c) => String(c?.body ?? '')); } catch { bodies = []; }
      if (!bodies.some((b) => b.includes(`<!-- proofline:completion-report ${id} sha256:${want} -->`))) die(a, `no completion-report comment with that hash on ${id}`);
      return;
    }
    case 'followup': {
      if (n !== 3) usage(a, 'linear.sh followup <TEAM-N> <waiver-file>');
      keyOk(id);
      const wf = isFile(argv[2]) ? readText(argv[2]) : null;
      if (wf === null) die(a, `waiver file missing: ${argv[2]}`);
      ready();
      const h1 = wf.split('\n').find((l) => l.startsWith('# '));
      const title = h1 !== undefined ? h1.slice(2) : `Follow-up of ${id}`;
      let team = '';
      try { team = String((await gql('query($id:String!){issue(id:$id){team{id}}}', { id }))?.data?.issue?.team?.id ?? ''); } catch { die(a, `cannot read issue ${id}`); }
      if (team === '') die(a, `cannot resolve the team of ${id}`);
      let created = '';
      try { created = String((await gql('mutation($t:String!,$s:String!,$d:String!){issueCreate(input:{teamId:$t,title:$s,description:$d}){issue{identifier}}}', { t: team, s: utf8(title), d: utf8(wf) }))?.data?.issueCreate?.issue?.identifier ?? ''); } catch { die(a, 'could not create the follow-up issue'); }
      if (created === '') die(a, 'Linear returned no identifier');
      a.out(`${created}\n`);
      return;
    }
    case 'statusblock': {
      if (n !== 3) usage(a, 'linear.sh statusblock <TEAM-N> <block-file>');
      keyOk(id);
      const block = statusCheck(a, id, argv[2]);
      ready();
      const text = utf8(statusComment(id, block).replace(/\n+$/, ''));
      // the marker is the first line of our comment: the newest comment that starts with it is edited in place (commentUpdate); a new one only when there is none
      let cid = '';
      try {
        const r = await gql('query($id:String!){issue(id:$id){comments(first:250){nodes{id body}}}}', { id });
        const mine = arr(r?.data?.issue?.comments?.nodes).filter((c) => String(c?.body ?? '').startsWith(`<!-- proofline:status:${id} -->`));
        cid = mine.length > 0 ? String(mine[mine.length - 1].id ?? '') : '';
      } catch { cid = ''; }
      if (cid !== '') { try { await gql('mutation($i:String!,$b:String!){commentUpdate(id:$i,input:{body:$b}){success}}', { i: cid, b: text }); } catch { die(a, `could not update the status comment on ${id}`); } } else { try { await gql('mutation($i:String!,$b:String!){commentCreate(input:{issueId:$i,body:$b}){success}}', { i: id, b: text }); } catch { die(a, `could not comment on ${id}`); } }
      return;
    }
    default: {
      if (n !== 3) usage(a, 'linear.sh status <TEAM-N> <backlog|todo|in-progress|review|done|parked>');
      keyOk(id); ready();
      if (!mapped) {
        // unchanged without tasks.status_map (the golden calls of A390)
        if (TYPES[argv[2]] === undefined && STATUS_STATES.includes(argv[2])) { finish(a, id, argv[2], await ops.setState(id, argv[2]), argv[2]); return; }
        if (!(await setState(id, argv[2]))) die(a, `could not set ${argv[2]} on ${id}`);
        a.out(`${argv[2]}\n`);
        return;
      }
      if (!STATUS_STATES.includes(argv[2])) die(a, `unknown status: ${argv[2]} (${STATUS_STATES.join('|')})`);
      finish(a, id, argv[2], await ops.setState(id, argv[2]), argv[2]);
    }
  }
}
