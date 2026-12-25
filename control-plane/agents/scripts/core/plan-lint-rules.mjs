// @ts-check
const WS = '[ \\t\\n\\v\\f\\r]';
export const RISK_PLAN_FLAGS = 'contract_change concurrency performance_critical';

// Paths that require a ## Data section. Declarations alone do not imply persistence.
export const DATA_PATH = /(^|\/)(migrations?|schema|db|database|prisma|sql)(\/|\.|$)|\.sql$/i;
export const persistencePath = (path) => !/\.d\.[mc]?ts$/i.test(path) && DATA_PATH.test(path);

/** `plan_risk_invalid PLAN`: the first `## Risk` line that is not a flag line or the rollback note. @param {string} text */
export function planRiskProblem(text) {
  let inside = false; let rb = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) { inside = new RegExp(`^## Risk${WS}*$`).test(line); rb = false; continue; }
    if (!inside || !new RegExp(`[^ \\t\\n\\v\\f\\r]`).test(line)) continue;
    const l = line.replace(/^[-*][ \t\n\v\f\r]*/, '');
    if (new RegExp(`^rollback:${WS}*[^ \\t\\n\\v\\f\\r]`).test(l)) { rb = true; continue; }
    if (rb && new RegExp(`^${WS}+[^ \\t\\n\\v\\f\\r]`).test(line)) continue;
    rb = false;
    if (!new RegExp(`^(${RISK_PLAN_FLAGS.replaceAll(' ', '|')}):${WS}*(yes|no)(${WS}.*)?$`).test(l)) return `PLAN.md '## Risk' holds only flag lines '<flag>: yes|no' (flags: ${RISK_PLAN_FLAGS}); not one: ${line}`;
  }
  return '';
}

/**
 * The paths that spend the pipeline scope limit, with the rule that counted each one.
 * @param {string[]} paths
 * @param {Map<string, string | undefined>} claims
 * @param {{pathKind(p: string): string, testOrFixture(p: string): boolean, generated(p: string): boolean, executable(p: string): boolean}} kinds
 */
export function countedScope(paths, claims, kinds) {
  return paths.flatMap((path) => {
    if (kinds.pathKind(path) !== 'code') return [];
    const claim = claims.get(path) ?? '';
    const test = kinds.testOrFixture(path);
    if (test && ['', 'test'].includes(claim)) return [];
    const generated = kinds.generated(path);
    if (generated && ['', 'code'].includes(claim)) return [];
    const rule = test || generated ? `kind claim "${claim}" prevents the test, fixture or generated exclusion`
      : kinds.executable(path) ? 'matches review.executable_code' : 'defaults to code outside document and content paths';
    return [{ path, rule }];
  });
}

/** The control plane's own bound on a package name or version, whatever the ecosystem data says: no character with a meaning in a shell, in XML or in a project file (A495). */
export const SAFE_TOKEN = /^[A-Za-z0-9@_][A-Za-z0-9@/_.+-]{0,199}$/;
/** What may follow an item's package: nothing, or a dash, a colon, a parenthesis or an AC id with the reason (the dashes as text and as UTF-8 bytes). */
const ITEM_TAIL = /^(?:$|\u2014|\u2013|\xe2\x80[\x93\x94]|--?|:|\(|AC-\d)/;

/**
 * The non-empty lines of the level-2 section `## Dependencies` (A495): up to the next `#` or `##` heading, with what stands under its sub-headings, without closed HTML comments. A `###
 * Dependencies` of another section is not it. @param {string} text
 */
export function dependencyLines(text) {
  let on = false; const kept = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^##?[ \t]/.test(line)) { on = /^##[ \t]+dependencies[ \t]*$/i.test(line); kept.push(''); continue; }
    if (on && !/^#{3,6}[ \t]/.test(line)) kept.push(line);
  }
  return kept.join('\n').replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, '')).split('\n').map((l) => l.trim()).filter((l) => l !== '');
}

const EXACT_NONE = /^(?:[-*][ \t]+)?`?none`?\.?$/i;
/** Does the section hold anything but exactly `none`? @param {string} text */
export function dependenciesStated(text) { return dependencyLines(text).some((l) => !EXACT_NONE.test(l)); }

/** Does the free text of an ecosystem without a restore name a dependency? A line that begins with the word none (`- none added`) names none, unless it holds an `@` (`none, except B@1.0.0`); `None.Core@1.0.0` names one. @param {string} text */
export function namesDependencies(text) {
  return dependencyLines(text).some((l) => l.includes('@') || !/^[`*_(]*none[`*_).,;:!]*$/i.test(l.replace(/^[-*][ \t]+/, '').split(/[ \t]/)[0]));
}

/**
 * The items of `## Dependencies` for an ecosystem whose packages the freeze restores (A495). No line is dropped: each is an item `- <package>@<exact version>` (backticks and a reason after a
 * dash are fine), an item without a version (A492: reported, never restored) or exactly `none`; the first other line is the `problem`.
 * @param {string} text @param {{ eco: string, name: RegExp, version: RegExp }} grammar
 * @returns {{ packages: Array<{ name: string, version: string }>, unversioned: string[], problem: string }}
 */
export function dependencyItems(text, { eco, name, version }) {
  /** @type {Map<string, { name: string, version: string }>} */ const packages = new Map();
  /** @type {string[]} */ const unversioned = [];
  const stop = (/** @type {string} */ problem) => ({ packages: [], unversioned: [], problem: `PLAN.md ## Dependencies: ${problem} (A495)` });
  for (const line of dependencyLines(text)) {
    if (EXACT_NONE.test(line)) continue;
    const m = /^[-*][ \t]+(?:`([^`]+)`|([^\s`]+))(.*)$/.exec(line);
    const token = m?.[1] ?? m?.[2] ?? '';
    const at = token.lastIndexOf('@');
    const p = at > 0 ? { name: token.slice(0, at), version: token.slice(at + 1) } : { name: token, version: '' };
    const tail = (m?.[3] ?? '').trim();
    if (m === null || !SAFE_TOKEN.test(p.name) || !name.test(p.name) || (at > 0 && (!SAFE_TOKEN.test(p.version) || !version.test(p.version))) || !ITEM_TAIL.test(tail) || tail.includes('@')) {
      return stop(`\`${line.replace(/[^\x20-\x7e]+/g, '?').slice(0, 80)}\` is not <package>@<exact version> of ${eco}: the freeze restores exactly the packages the user approves, so write one package per line as '- <package>@<exact version> -- <criterion>' (no range, no floating version), or exactly 'none'`);
    }
    if (at <= 0) { unversioned.push(p.name); continue; }
    const key = p.name.replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (packages.has(key) && packages.get(key)?.version !== p.version) return stop(`${p.name} is named in two versions; keep one`);
    packages.set(key, p);
  }
  return { packages: [...packages.keys()].sort().map((k) => /** @type {{ name: string, version: string }} */ (packages.get(k))), unversioned, problem: '' };
}
