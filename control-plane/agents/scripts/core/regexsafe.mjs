// @ts-check
// A456 (issue 488 T3, T6): the check every regular expression taken from data passes before the core applies it to text (the result lines of a runner, the migration file shapes):
// it compiles, cannot backtrack badly, and under the m flag does not start with ^ and \s* or \s+. A byte-identical copy of REPEAT_LIMIT, backtracks and unsafePattern of
// control-plane/agents/ecosystems.mjs (the validator and the skills use that one): the core must run when a project has no .agents/ecosystems.mjs (ecodata.mjs keeps its flatten here
// for the same reason). tests/core/tdd-paths-488.test.mjs keeps the copies equal.
/* eslint-disable */
export const REPEAT_LIMIT = 100;
export function backtracks(src) {
  if (/\\[1-9]|\\k</.test(src)) return true;
  for (const m of src.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) if (m[2] === "" || Math.max(Number(m[1]), m[2] === undefined ? 0 : Number(m[2])) > REPEAT_LIMIT) return true;
  const IN = String.raw`(?:[^()\\]|\\.)*`;
  const UNB = String.raw`(?:[*+]|\{\d+,\})`;          // an open-ended repeat
  const ANY = String.raw`(?:[*+?]|\{\d+(?:,\d*)?\})`; // any repeat
  if (new RegExp(`\\(${IN}${UNB}${IN}\\)${ANY}`).test(src) || new RegExp(`\\(${IN}${ANY}${IN}\\)${UNB}`).test(src)) return true;
  if (new RegExp(String.raw`\(${IN}\|${IN}\)(?:[*+]|\{\d+(?:,\d*)?\})`).test(src)) return true;
  // adjacent large repeats: tokens of atom + optional quantifier; a group edge or an alternation breaks the run
  let prev = null; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "(" || c === ")" || c === "|") { prev = null; i++; continue; }
    let atom;
    if (c === "\\") { atom = src.slice(i, i + 2); i += 2; }
    else if (c === "[") { let k = i + 1; while (k < src.length && src[k] !== "]") k += src[k] === "\\" ? 2 : 1; atom = src.slice(i, k + 1); i = k + 1; }
    else { atom = c; i++; }
    const q = /^(?:[*+]|\{\d+(?:,\d*)?\})/.exec(src.slice(i));
    let big = false;
    if (q) { i += q[0].length; big = q[0] === "*" || q[0] === "+" || /^\{\d+,\d*\}$/.test(q[0]) && (q[0].endsWith(",}") || Number(/,(\d+)/.exec(q[0])?.[1]) > 1); if (src[i] === "?") i++; }
    const wide = atom === "." || atom[0] === "[" || /^\\[A-Za-z]/.test(atom);
    if (big && prev && (prev.atom === atom || prev.wide || wide)) return true;
    prev = big ? { atom, wide } : null;
  }
  return false;
}
// A456 (issue 488 T3, T6): THE check of a regular expression taken from data before it is applied to text a command or a file printed: it compiles, `backtracks` is false, and under
// the m flag `^` is not followed by \s* or \s+ (that start can span blank lines from every line start: quadratic). The core holds a byte-identical copy of `REPEAT_LIMIT`, `backtracks`
// and this function (core/regexsafe.mjs: the core must run without this file), and tests/core/tdd-paths-488.test.mjs keeps the copies equal.
export function unsafePattern(src, flags = "") {
  try { new RegExp(src, flags); } catch { return "does not compile"; }
  if (backtracks(src)) return `can backtrack badly (a repeat or an alternation inside a repeated group, a backreference, an unbounded {n,} or a repeat over ${REPEAT_LIMIT}, or two large repeats in a row)`;
  if (flags.includes("m") && /\^\\s[*+]/.test(src)) return "starts with ^ and \\s* or \\s+ under the m flag (it spans blank lines from every line start); write [ \\t]* or trim the line";
  return "";
}
