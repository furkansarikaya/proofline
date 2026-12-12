// @ts-check
// FROZEN TEST FIXTURE, never imported by product code: `scrub` of core/statusblock.mjs before A464, as it was at the parent of commit 34745c5a (840e4e08b,
// `git show 34745c5a^:control-plane/agents/scripts/core/statusblock.mjs`). tests/core/run4a-records.test.mjs runs a corpus through it and through the live scrub:
// nothing this copy redacts may appear in the live output (A464, review round 1). Do not edit it to follow the live scrub.
import { asciiLower } from '../../../control-plane/agents/scripts/core/shellglob.mjs';

/** The word after a credential word is redacted. */
const CRED = /^(password|passwd|secret|token|apikey|api_key|bearer|authorization|credential|credentials)s?:?$/;

/**
 * `sb_scrub`: any text to one safe line. IPv4 and IPv6 addresses are replaced first; a word with a slash, a backslash, a leading ~, a drive letter,
 * an at sign, an `=`, a known key prefix, a word over 40 characters or 24+ letters-and-digits is replaced; a word naming a credential redacts the word after
 * it; only letters, digits and `. _ % + - ! ? & #` remain; 160 characters at most.
 * @param {string} text a byte string
 */
export function scrub(text) {
  let s = text.replace(/[^\x20-\x7e]/g, ' ')
    .replace(/[0-9]{1,3}(\.[0-9]{1,3}){3}/g, 'REDACTEDX')
    .replace(/([0-9A-Fa-f]{0,4}:){3,}[0-9A-Fa-f]{0,4}/g, 'REDACTEDX')
    .replace(/[Ff][Ee]80::[0-9A-Fa-f:]*/g, 'REDACTEDX');
  s = s.replace(/[<>`|()[\]{}"',;:]/g, ' ');
  let out = '';
  let nx = false;
  for (let t of s.split(/[ \t\n\v\f\r]+/).filter((w) => w !== '')) {
    if (nx) { nx = false; t = '[redacted]'; }
    else if (t.includes('REDACTEDX') || t.length > 40) t = '[redacted]';
    else if (/[/\\]/.test(t) || t.startsWith('~') || /^[A-Za-z]:/.test(t)) t = '[path]';
    else if (t.includes('@') || t.includes('=')) t = '[redacted]';
    else if (/^(ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|sk-|sk_|pk_|rk_|AKIA|xox|AIza|eyJ)/.test(t) || t.includes('BEGIN') || /_(live|test)_/.test(t)) t = '[redacted]';
    else if (t.length >= 24 && /[0-9]/.test(t) && /[A-Za-z]/.test(t)) t = '[redacted]';
    else if (CRED.test(asciiLower(t))) { t = t.replace(/:$/, ''); nx = true; }
    if (t !== '[redacted]' && t !== '[path]') t = t.replace(/[^A-Za-z0-9._%+!?&#-]/g, '');
    if (t === '') continue;
    out += (out === '' ? '' : ' ') + t;
  }
  return out.slice(0, 160);
}
