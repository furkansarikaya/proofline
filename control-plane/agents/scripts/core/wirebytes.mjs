// @ts-check
// A284 (round 3): the one conversion of a JavaScript string to the bytes a control-plane file holds. The core keeps text as byte strings (one char per byte);
// text that came from argv (or utf8 decoding) can still hold a char above 0xFF, and `Buffer.from(s, 'latin1')` keeps only its LOW BYTE (U+0165 becomes `e`,
// U+013D `=`, U+010A a newline), so such a char could rebuild a key, a quote or a line break after a check. Here each char above 0xFF becomes its UTF-8
// bytes (all of them >= 0x80, so never a control character, quote, `=` or newline), the same mapping as `bytes()` of config.mjs; chars up to 0xFF are kept.

/** @param {string} s @returns {string} the byte string (every char <= 0xFF) */
export function wire(s) {
  return /[^\x00-\xff]/.test(s) ? s.replace(/[^\x00-\xff]/gu, (c) => Buffer.from(c, 'utf8').toString('latin1')) : s;
}

/** @param {string | Buffer} s a Buffer is returned unchanged @returns {Buffer} the bytes of a file write */
export function latin1Buf(s) { return Buffer.isBuffer(s) ? s : Buffer.from(wire(s), 'latin1'); }

// ---- A475 (issue 521): the one rule at the file system boundary -------------------------------------------------------------------------------------------------------
// A path the core read from a plan, a record, a ledger, a manifest or git output is a byte string (one char per byte) holding the name's UTF-8 bytes (A464): `ü` is the
// two chars `Ã¼`. Handing that string to `fs` encodes it to UTF-8 AGAIN (C3 83 C2 BC) and names a file that does not exist. `fsPath` turns such a path into what `fs` needs:
// on POSIX a Buffer of exactly those bytes (byte-exact, also for a name that is not valid UTF-8); on Windows, whose names are UTF-16 text, the decoded text when the bytes
// are valid UTF-8, else the string as it is (each byte one character, the behaviour before A475: it names no file git wrote, so a lookup finds nothing and the caller's
// "missing" path decides). An ASCII path, and a string that already holds a char above U+00FF (real text, from argv or a UTF-8 decode), are returned unchanged.
// NFC and NFD spellings are different byte strings and are kept apart; only a file system that folds them itself (APFS lookups) treats them as one.

// ignoreBOM: a leading U+FEFF is part of the name (without it the decoder drops it and `\ufeffkey.js` would name `key.js`, A475 fix round 1)
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The real text of a byte string when its bytes are valid UTF-8 (a string that is ASCII or already holds a char above U+00FF is returned as it is), else null. @param {string} s @returns {string | null} */
export function utf8Text(s) {
  if (/[^\x00-\xff]/.test(s) || !/[\x80-\xff]/.test(s)) return s;
  try { return UTF8.decode(Buffer.from(s, 'latin1')); } catch { return null; }
}

/** A475: the `fs` argument for a whole path that is a core byte string. @param {string} p @param {string} [platform] @returns {string | Buffer} */
export function fsPath(p, platform = process.platform) {
  if (!/[\x80-\xff]/.test(p) || /[^\x00-\xff]/.test(p)) return p;
  if (platform !== 'win32') return Buffer.from(p, 'latin1');
  return utf8Text(p) ?? p;
}

/** A475: `${root}/${rel}` for `fs`, where ROOT is real text (a directory of the host) and REL a core byte string. @param {string} root @param {string} rel @param {string} [platform] @returns {string | Buffer} */
export function fsAt(root, rel, platform = process.platform) {
  const r = fsPath(rel, platform);
  return typeof r === 'string' ? `${root}/${r}` : Buffer.concat([Buffer.from(`${root}/`, 'utf8'), r]);
}

/** A475: a core byte-string path as a process argument (an argument is text, encoded to UTF-8 by the runtime): the decoded text when valid UTF-8, else as it is. @param {string} p */
export function argText(p) { return utf8Text(p) ?? p; }
