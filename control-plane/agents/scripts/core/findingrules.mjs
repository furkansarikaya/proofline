// @ts-check
// A424 (issue 421 AC-4, AC-5): the shipped list of finding rule ids. A reviewer, security reviewer or QA result writes one id from this list on every blocking row, as the evidence
// segment `rule: <id>` (beside `scan:`, `instances:` and the edge-case marks of A423); `submit` refuses a blocking row without one. The id is the mechanical part of a finding's waiver key
// (gates.mjs findingWaiverKey): a reworded finding with the same gate, file, cited line content, rule id and any recognized code keeps the user's waiver. A different rule id makes it a new finding. A `security` row has no key.
// `other` is allowed but carries nothing (the key then keeps the finding's words, as before). The list is small on purpose: an id names a CLASS of problem, so two different problems on
// one line rarely share one; when they do, the count rule of A414 asks again for the entire group if more findings share the key than were waived.

/** id -> what a finding of it says. */
export const FINDING_RULES = /** @type {const} */ ({
  'criterion-missing': 'an acceptance criterion or plan claim is not implemented, or only in part',
  'plan-deviation': 'a change the frozen plan does not allow (a dependency, a contract, a path or a behaviour it does not name)',
  'project-rule': 'a written project rule (AGENTS.md, CLAUDE.md, a rule file) is broken by the diff',
  'design-mismatch': 'the change differs from a design document, UI spec or ADR the plan follows',
  'docs-mismatch': 'documentation, comments or examples say something the code does not do',
  'wrong-result': 'a concrete input gives a wrong output or state',
  'error-handling': 'an error, a failure path or a bad input is not handled as it must be',
  'data-loss': 'stored data can be lost, corrupted or migrated wrongly',
  'contract-break': 'an API, event, schema or file format changes incompatibly',
  'concurrency': 'a race, lost update, ordering or retry problem',
  'performance': 'a measured or proven slowdown, unbounded work or resource use',
  'config': 'a configuration, build or CI setting is wrong or missing',
  'test-missing': 'a criterion or a changed behaviour has no test that would fail without it',
  'test-weak': 'a test passes without proving its claim (hollow, a surviving mutant, a wrong assertion)',
  'test-slow': 'a test over its budget, a real wait or a clock that is not injected',
  'test-flaky': 'a test whose result changes between runs on the same content',
  'accessibility': 'an accessibility requirement is not met',
  'visual': 'a measured or judged visual check fails',
  'security': 'an exploitable security problem (never carried to a later round, never waived by a reasoned waive message: asked every round)',
  'other': 'none of the above (allowed, but a waiver never carries over a reworded finding of this id)',
});

/** The ids, in the order of the list, for messages. */
export const FINDING_RULE_IDS = Object.keys(FINDING_RULES);

/**
 * The rule id of a finding's evidence column: the value of its `rule:` segment ('' when it has none). `bad` is set when a `rule:` segment is not one id of the list (refused at submit).
 * @param {string} evidence @returns {{ id: string, bad: string }}
 */
export function findingRuleId(evidence) {
  let id = ''; let bad = '';
  for (const seg of evidence.split(';')) {   // `;`-separated segments, like the A423 marks (edgecases.mjs findingMarks): a path with `/rule: x` in it is no segment
    const x = seg.trim();
    if (!/^rule:/i.test(x)) continue;
    const m = /^rule:[ \t]*([a-z-]+)$/.exec(x);
    if (m && Object.hasOwn(FINDING_RULES, m[1])) id = m[1]; else bad = x;
  }
  return { id, bad };
}
