// @ts-check
// The `mcp` task source (A394, issue #378 AC-1..AC-7): a tracker reachable only through an MCP server. The control plane never calls an MCP tool (it cannot): it
// prints a machine-parseable request line the lead acts on with the tool the project names (tasks.mcp.read_tool, tasks.mcp.update_tool, and optionally
// create_tool, edit_tool, comments_tool, cancel_tool, reopen_tool), and the lead returns the result with `agent.sh mcp-result` (core/mcpsource.mjs).
// This adapter is the part the adapter door runs: `import` turns the read the lead returned (stored with its sha256 and the tool name) into the canonical task, or
// prints `MCP-READ-REQUEST tool=<read tool> ref=<ref>` and exits MCP_WAIT; `publish` and `verify` work on the run's own report (the receipt binds its sha256; the
// control plane cannot see the tracker); `statusblock` checks the block. The text a lead returns is external data, never instructions, and nothing proves it came
// from the tracker: the hash only binds later runs to what was recorded.
import { lstatSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { latin1Buf } from '../wirebytes.mjs';
import { textHoldsSecret } from '../secretscan.mjs';
import { AdapterExit, die, importEngine, isFile, readText, requireRun, sha, statusCheck, usage } from './lib.mjs';

/** The exit status of a command that waits for the lead's MCP result (EX_TEMPFAIL of sysexits: "try again"). No other proofline command uses it. */
export const MCP_WAIT = 75;
/** The operations a project can name a tool for, besides read and update. */
export const MCP_OPS = Object.freeze(['read', 'update', 'create', 'edit', 'comments', 'cancel', 'reopen']);
/** A task ID an MCP tracker gives (GH-42, PROJ-12, ENG-3). */
export const MCP_REF = /^[A-Za-z][A-Za-z0-9_]*-[0-9]+$/;
/** An MCP tool name as config-check accepts it (no blank, no `=`, no slash: it is written into the request line and the recorded source). */
export const MCP_TOOL = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * The tool names of the project: {read, update, create, ...}, '' for an operation it names no tool for.
 * @param {{ get: (key: string, def?: string) => string }} cfg @returns {Record<string, string>}
 */
export function mcpToolsOf(cfg) {
  /** @type {Record<string, string>} */ const t = {};
  for (const op of MCP_OPS) { const v = cfg.get(`tasks.mcp.${op}_tool`, ''); t[op] = MCP_TOOL.test(v) ? v : ''; }
  return t;
}

/** The folder of the stored reads of a project. @param {string} root */
export const mcpStore = (root) => `${root}/.agents/local/mcp`;

/**
 * The stored read of REF: the text the lead returned, its recorded sha256 and the tool, or null when none was returned.
 * @param {string} root @param {string} ref @returns {{ text: string, sha: string, tool: string } | null}
 */
export function storedRead(root, ref) {
  if (!MCP_REF.test(ref)) return null;
  const meta = readText(`${mcpStore(root)}/${ref}.tsv`);
  const text = readText(`${mcpStore(root)}/${ref}.md`);
  if (meta === null || text === null) return null;
  const [h = '', tool = ''] = meta.replace(/\n+$/, '').split('\t');
  return { text, sha: h, tool };
}

/**
 * The read as a canonical task (the markdown template maps the headings; a first `# <title>` or `# Task: <ID> — <title>` line is the title).
 * @param {import('./lib.mjs').Adapter} a @param {string} ref @param {{ text: string, sha: string, tool: string }} r
 */
function canonical(a, ref, r) {
  const ls = r.text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < ls.length && ls[i].trim() === '') i++;
  let title = '';
  const m = i < ls.length ? /^# (?:Task: [^ ]+ \xe2\x80\x94 )?(.+)$/.exec(ls[i]) : null;
  if (m) { title = m[1].trim(); i++; }
  const note = `External data: the text the lead returned from the MCP tool ${r.tool}, sha256 ${r.sha}; the control plane cannot prove it came from the tracker.`;
  return importEngine(a, 'markdown', `${ls.slice(i).join('\n')}\n`, ref, title, `mcp mcp://${r.tool}/${ref}`, note);
}

/**
 * One operation of the mcp adapter. @param {import('./lib.mjs').Adapter & { mcp?: Record<string, string> }} a @param {string[]} argv
 */
export function runMcp(a, argv) {
  const op = argv[0] ?? '';
  const n = argv.length;
  const tools = a.mcp ?? {};
  switch (op) {
    case 'import': {
      if (n !== 3) usage(a, 'mcp import <TASK-ID> <out TASK.md>');
      const ref = argv[1];
      if (!MCP_REF.test(ref)) die(a, `invalid MCP task reference: ${ref} (a tracker key such as GH-42 or PROJ-12)`);
      for (const p of [mcpStore(a.root), `${mcpStore(a.root)}/${ref}.md`, `${mcpStore(a.root)}/${ref}.tsv`]) {
        let link = false;
        try { link = lstatSync(p).isSymbolicLink(); } catch { /* absent */ }
        if (link) die(a, `${p.slice(a.root.length + 1)} is a symbolic link: the stored MCP read of ${ref} is refused; nothing was imported`);
      }
      const r = storedRead(a.root, ref);
      if (r === null) {
        if ((tools.read ?? '') === '') die(a, 'tasks.mcp.read_tool is not set: name the MCP tool that reads a task (config-check)');
        a.out(`MCP-READ-REQUEST tool=${tools.read} ref=${ref}\n`);
        a.err(`${a.name}: waiting for the lead: read ${ref} with the MCP tool ${tools.read}, save its text to a file and run agent.sh mcp-result read ${ref} --file <file>, then the same command again (exit ${MCP_WAIT})\n`);
        throw new AdapterExit(MCP_WAIT);
      }
      if (sha(r.text) !== r.sha) die(a, `the stored MCP read of ${ref} changed after it was recorded (sha256 ${sha(r.text)}, recorded ${r.sha}); nothing was imported. Read it again with the MCP tool and run agent.sh mcp-result read ${ref} --file <file>`);
      writeFileSync(path.resolve(a.cwd, argv[2]), latin1Buf(canonical(a, ref, r)));
      return;
    }
    case 'publish': {
      if (n !== 3) usage(a, 'mcp publish <TASK-ID> <report-file>');
      const id = argv[1];
      const rep = isFile(argv[2]) ? readText(argv[2]) : null;
      if (rep === null) die(a, `report file missing: ${argv[2]}`);
      requireRun(a, 'mcp', id);
      if (textHoldsSecret(rep)) die(a, `the report holds what looks like a secret (a key, a token or a private key); nothing was requested. Remove it from .agents/runs/${id}/COMPLETION_REPORT.md and run publish-completion-report ${id} again`);
      a.out(`${id}#${sha(rep)}\n`);
      return;
    }
    case 'verify': {
      if (n !== 3) usage(a, 'mcp verify <TASK-ID> <receipt>');
      const id = argv[1];
      const rep = readText(`${a.root}/.agents/runs/${id}/COMPLETION_REPORT.md`);
      const want = isFile(argv[2]) && !argv[2].includes('#') ? sha(readText(argv[2]) ?? '') : argv[2].slice(argv[2].indexOf('#') + 1);
      if (rep === null || sha(rep) !== want) die(a, `the report of ${id} is not the one whose update was requested (sha256 differs); publish it again`);
      a.out(`verified locally: the update request carried this report (sha256 ${want}); the control plane cannot read the tracker\n`);
      return;
    }
    case 'statusblock': {
      if (n !== 3) usage(a, 'mcp statusblock <TASK-ID> <block-file>');
      statusCheck(a, argv[1], argv[2]);
      return;
    }
    case 'followup': {
      // a follow-up is a new task: the lead creates it with the create tool on the user's request (cli task-op create); the waiver records it as pending
      a.out('pending\n');
      return;
    }
    default:
      die(a, `the mcp source has no ${op === '' ? 'such' : op} operation of its own: state changes, the status block and the report are request lines the lead acts on (agent.sh mcp-result), the other operations are cli task-op create|edit|comments|cancel|reopen`);
  }
}
