// @ts-check
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { A, accepted, cleanEnv, qaBind, say } from '../lib/harness.mjs';
import { run as coreRun } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { RUN, rd, rrun } from './risk-s2-lib.mjs';

/** @typedef {{ program: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, file: string, text: string }} Call */
/** @typedef {{ status?: number, out?: string, started?: boolean, timedOut?: boolean, overflow?: boolean, during?: () => void }} Answer */
export const VULN = "restore.csproj : warning NU1903: Package 'Deep.Transitive' 1.0.1 has a known high severity vulnerability, https://github.com/advisories/GHSA-aaaa-bbbb-cccc\r\n";
export const FOUND = 'NU1903:Deep.Transitive:1.0.1:high:GHSA-aaaa-bbbb-cccc';

/** @param {Answer} a */
export function result(a = {}) {
  return { status: a.status ?? 0, stdout: Buffer.from(a.out ?? ''), stderr: Buffer.alloc(0), started: a.started ?? true, timedOut: a.timedOut ?? false, overflow: a.overflow ?? false };
}
/** A fake restore: it keeps each call with the project file as it was at that moment, does what `during` says, and gives the answers in turn (the last one again). @param {...Answer} answers */
export function fake(...answers) {
  /** @type {Call[]} */ const calls = [];
  /** @type {string[][]} */ const probes = [];
  const f = (/** @type {string} */ program, /** @type {string[]} */ args, /** @type {any} */ o) => {
    const file = args.find((a) => path.isAbsolute(a)) ?? '';
    if (args.includes('-p:NuGetAudit=false')) {
      probes.push(args);
      return result({ status: 1, out: 'error NU1101: Deep.Transitive' });
    }
    calls.push({ program, args, cwd: o.cwd, env: o.env, file, text: readFileSync(file, 'utf8') });
    const a = answers[Math.min(calls.length, answers.length) - 1] ?? {};
    a.during?.();
    return result(a);
  };
  return Object.assign(f, { calls, probes });
}
/** One command of the control plane in this process, with the fake restore. @param {string} d @param {string[]} args @param {typeof import('../../control-plane/agents/scripts/core/proc.mjs').run} restore */
export function core(d, args, restore) {
  if (!args.includes('--rebind-qa')) qaBind(d, 'LC');
  /** @type {Buffer[]} */ const out = [];
  const before = process.cwd();
  const w = { write: (/** @type {Buffer} */ b) => out.push(b) };
  let status;
  try {
    process.chdir(d);
    status = coreRun(args, { env: /** @type {NodeJS.ProcessEnv} */ (cleanEnv({})), cwd: d, stdout: w, stderr: w, scriptPath: path.join(d, '.agents/scripts/agent.sh'), restore });
  } finally { process.chdir(before); }
  const text = Buffer.concat(out).toString('utf8');
  return { status, out: text, err: '', text };
}
export const freeze = (/** @type {string} */ d, /** @type {typeof import('../../control-plane/agents/scripts/core/proc.mjs').run} */ f) => core(d, ['freeze', 'LC'], f);
/** A run whose plan names DEPS and whose scope adds PATHS. @param {string} deps @param {{ cls?: string, paths?: string }} [o] */
export const plan = (deps, o = {}) => rrun(o.cls ?? 'COMPLEX', o.paths ?? 'src/App.csproj', `\n## Dependencies\n\n${deps}\n`);
export const rows = (/** @type {string} */ d) => rd(d, `${RUN}/LEDGER.log`).split('\n').filter((l) => / event=dependency-restore /.test(l)).map((l) => l.slice(l.indexOf(' detail=') + 8));
export const frozenNow = (/** @type {string} */ d) => /^ {2}plan_sha256: "[0-9a-f]{64}"/m.test(rd(d, `${RUN}/RUN.yaml`));
export const ask = (/** @type {string} */ d, /** @type {string} */ ...kinds) => accepted(core(d, ['request-approval', 'LC', ...kinds], fake()), 'request');
export const approve = (/** @type {string} */ d, kind = 'plan') => {
  ask(d, kind);
  say(d, `approve ${kind}`);
  accepted(A(d, ['approve', 'LC', kind]), `approve ${kind}`);
};
export const OK = '- Contoso.Core@1.2.3 — AC-1\n- `Contoso.Json@2.0.0-rc.1` — AC-1';

