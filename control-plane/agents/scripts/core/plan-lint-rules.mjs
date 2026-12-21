// @ts-check
const WS = '[ \\t\\n\\v\\f\\r]';
export const RISK_PLAN_FLAGS = 'contract_change concurrency performance_critical';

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
