// @ts-check
// A500: attribute both sides of a contract edit. Every changed line must name its target as `path` or `path:symbol`;
// an unrecognized edit has no path-level proof. The word and name rules below only add paths to the reset.
import { fileText } from './records.mjs';
import { persistencePath } from './plan-lint-rules.mjs';
import { asciiLower, asciiUpper } from './shellglob.mjs';
import { migrationFile } from './signals.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {{ section: string, lines: string[], primary?: Set<string>, criteria: Set<string> }} ContractEdit */
/** Either `reason` (the edit cannot be attributed) or the edit. @typedef {Partial<ContractEdit> & { reason?: string }} EditResult */

export const criterionId = (/** @type {string} */ value) => asciiUpper(value).replace(/^AC-0+(?=\d)/, 'AC-');
export const criterionIds = (/** @type {string} */ line) => (line.match(/\bAC-\d+\b/gi) ?? []).map(criterionId);
const plainNumber = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const planBullet = /^([-*][ \t]+(AC-\d+):)[ \t]*\S/i;
// An indented criterion belongs to the one above it, so it is no criterion of its own here.
const taskBullet = /^((?:(?:[-*]|\d+\.)[ \t]*)?(AC-\d+):)[ \t]*\S/i;
// `AC-1..AC-3`, `AC-1 to 3`, `AC-1, 2`, `AC 1`, `ACs 1-2`, `AC no. 1` and `criteria 1 and 2` cite criteria that criterionIds does not list.
const citationShorthand = new RegExp([
  /\bAC-\d+[ \t]*(?:\.{2,}|[-~]|[^\x00-\x7f]+|(?:to|through|thru|until|till|up to|ile)\b)[ \t]*(?:AC-)?\d/,
  /\bAC-\d+[ \t]*(?:[/,;&+]|(?:and|or|plus)\b)[ \t]*-?\d/,
  /\bAC-\d+[a-z_]/,
  /\bAC(?:\d|s-?\d|s?(?:[^a-z\d-]|-(?!\d))[^a-z\d]{0,4}\d)/,
  /\b(?:ACs?|crit(?:eria|erion)?)(?![a-z])[^a-z\d]{0,4}(?:(?:nos?|numbers?)\b[^a-z\d]{0,4})?(?<!AC-)\d/,
].map((part) => part.source).join('|'), 'i');
const unmarked = (/** @type {string} */ text) => text.replace(/[`*_()[\]"']/g, ' ');

/** Does the text cite a criterion that criterionIds does not list? Two ids in one statement that a plain list does not join
 * can be the ends of a range in any wording. A list item, a table cell, `: `, `;` or a full stop ends a statement. @param {string} text */
export function uncertainCitation(text) {
  const joined = text.replace(/\n[ \t]*/g, ' ');
  if (citationShorthand.test(joined) || citationShorthand.test(unmarked(joined))) return true;
  const statements = unmarked(text.replace(/\n[ \t]*(?=(?:[-+*]|\d+[.)])[ \t]|\|)/g, '|').replace(/\n[ \t]*/g, ' '))
    .split(/[|;]|:[ \t]|(?<!\.)\.(?:[ \t]|$)/);
  return statements.some((statement) => {
    const ids = criterionIds(statement);
    return statement.split(/\bAC-\d+\b/i).slice(1, -1).some((gap, i) => ids[i] !== ids[i + 1] && !/^[\s,/&+]*(?:(?:and|or)\b[\s,/&+]*)*$/i.test(gap));
  });
}

// The text of a comment is no contract, and a comment can span bullets.
export const htmlComment = (/** @type {string} */ line) => /<!--|-->/.test(line);

/** @param {string[]} before @param {string[]} after @param {boolean} [task] @returns {EditResult} */
export function criterionEdits(before, after, task = false) {
  const pattern = task ? taskBullet : planBullet;
  const section = task ? 'TASK.md ## Acceptance criteria' : 'PLAN.md ## Behavior';
  const failure = { reason: `${section} changed outside a single one-line criterion, or a criterion moved or was renamed` };
  if (before.length !== after.length) return failure;
  const start = task ? before.findIndex((line) => /^## Acceptance criteria[ \t\r]*$/.test(line)) : -1;
  if (task && (start < 0 || before.filter((line) => /^## Acceptance criteria[ \t\r]*$/.test(line)).length !== 1)) return failure;
  const sectionEnd = before.findIndex((line, i) => i > start && line.startsWith('## '));
  const end = sectionEnd < 0 ? before.length : sectionEnd;
  if ([before, after].some((body) => body.slice(start + 1, end).some(htmlComment))) return { reason: `${section} has an HTML comment` };
  const bullets = before.slice(start + 1, end).filter((line) => line.trim());
  const ids = bullets.flatMap((line) => {
    const match = pattern.exec(line);
    return match ? [criterionId(match[2])] : [];
  });
  if ((!task && bullets.length !== ids.length) || new Set(ids).size !== ids.length) return failure;
  const changed = before.flatMap((line, i) => line === after[i] ? [] : [i]);
  if (!changed.length) return failure;
  const primary = new Set();
  const lines = [];
  for (const i of changed) {
    const old = pattern.exec(before[i]);
    const next = pattern.exec(after[i]);
    if (i <= start || i >= end || !old || old[1] !== next?.[1] || before.includes(after[i]) || after.includes(before[i])) return failure;
    // An attached continuation (such as a feasibility note) makes this a multi-line criterion.
    const following = before.slice(i + 1, end).find((line) => line.trim());
    if (following !== undefined && !pattern.test(following)) return failure;
    primary.add(criterionId(old[2]));
    lines.push(before[i], after[i]);
  }
  return primary.size === 1 ? { primary, criteria: new Set(lines.flatMap(criterionIds)), lines, section } : failure;
}

const dataVocabulary = {
  storage: /\b(?:columns?|tables?|index(?:es)?|indices|migrations?|(?:foreign|primary) keys?|constraints?|nullable|schemas?)\b/i,
  words: new Set(('column table index migration foreign primary key constraint nullable schema ' +
    'null integer int bigint smallint decimal numeric boolean text string char varchar date timestamp uuid length size ' +
    'add drop rename create map maps a an the and or of in on to from with as by beside').split(' ')),
  // These prose words remain ambiguous even if they happen to match a file's name.
  ambiguous: new Set('for when if unless only except not empty stores'.split(' ')),
};
const storageCode = 'persistence repository configuration entity model dbcontext context mapping dao store schema'.split(' ');
// A Data line holds words, names and plain punctuation. A comparison or another sign states a rule.
const dataSign = /[^\w$\s.,:;()+/\\-]/;

const basename = (/** @type {string} */ path) => path.split('/').at(-1) ?? '';
const stem = (/** @type {string} */ path) => basename(path).replace(/\.[^.]+$/, '');
const wordParts = (/** @type {string} */ word) => asciiLower(word.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')).match(/[a-z0-9]+/g) ?? [];

/** The word and every singular it can stand for; a wrong guess only resets more. @param {string} word */
function wordForms(word) {
  const forms = [word];
  if (word.length > 2 && word.endsWith('s')) forms.push(word.slice(0, -1));
  if (word.length > 3 && word.endsWith('es')) forms.push(word.slice(0, -2));
  if (word.endsWith('ies')) forms.push(word.slice(0, -3) + 'y');
  if (word.endsWith('ices')) forms.push(word.slice(0, -4) + 'ex', word.slice(0, -4) + 'ix');
  return forms;
}

const sameWord = (/** @type {string} */ a, /** @type {string} */ b) => wordForms(a).some((form) => wordForms(b).includes(form));
/** Joined names such as `orderservice` hold the word without a separator, and `error404` holds the number 404. @param {string} name @param {string} word */
const holdsWord = (name, word) => sameWord(name, word) || (/^\d+$/.test(word) && name.split(/\D+/).includes(word)) || (!/^(?:test|spec)s?$/.test(name)
  && wordForms(name).some((a) => wordForms(word).some((b) => (b.length > 3 && a.includes(b)) || (a.length > 3 && b.includes(a)))));

const normalName = (/** @type {string} */ name) => asciiLower(name).replace(/[^a-z0-9]/g, '');
// Prose and keywords that stand in nearly every file and name nothing. Every other plain word is looked up in the files.
const commonWords = new Set(('a an the and or of in on to from with as by at for when if unless only except not no is are be has have it its this that these those ' +
  'then than into each every all any after before without must should shall will can may return new else while case do null true false').split(' '));

/** The normalized identifiers of a file and their parts, in every form of wordForms. NUL bytes are dropped so that UTF-16 text is read too.
 * @param {Context} ctx @param {string} path @returns {{ names: string, parts: Set<string> }} */
function fileNames(ctx, path) {
  return ctx.once(`file:evidence-names:${path}`, () => {
    const text = (fileText(ctx, fsAt(ctx.root, path)) ?? '').replace(/\0/g, '');
    /** @type {Set<string>} */ const names = new Set();
    /** @type {Set<string>} */ const parts = new Set();
    // `order-total` is one name in some formats and two in others.
    for (const name of new Set([...(text.match(/[\w$]+(?:-[\w$]+)+/g) ?? []), ...(text.match(/[\w$]+/g) ?? [])])) {
      for (const form of wordForms(normalName(name))) if (form) names.add(form);
      for (const part of wordParts(name.replace(/_/g, ' '))) for (const form of wordForms(part)) parts.add(form);
    }
    return { names: `\n${[...names].join('\n')}\n`, parts };
  });
}

/** Does the file hold the normalized name; with `within`, also as a part of a longer identifier? @param {Context} ctx @param {string} path @param {string} name @param {boolean} within */
function holdsName(ctx, path, name, within) {
  const { names, parts } = fileNames(ctx, path);
  return wordForms(name).some((form) => names.includes(`\n${form}\n`) || (within && (parts.has(form) || (form.length > 3 && names.includes(form)))));
}

/** The normalized names a code reference stands for: a file's stem, or the whole name, its last component and (`all`) every other one.
 * @param {string} token @param {string[]} paths @param {boolean} [all] @returns {string[]} */
function tokenNames(token, paths, all = false) {
  const [name, symbol = ''] = token.replaceAll('\\', '/').split(':');
  const file = name.includes('/') || paths.some((path) => basename(path) === name);
  const found = [file ? stem(name) : name];
  for (const dotted of [file ? '' : name, symbol]) found.push(dotted, ...(all ? dotted.split('.') : dotted.split('.').slice(-1)));
  return [...new Set(found.map(normalName))].filter(Boolean);
}

/** Does a text name the file, or an identifier the file holds? Backticked names and code-like words count. @param {Context} ctx @param {string} text @param {string} path */
export function namesCode(ctx, text, path) {
  const spans = [...text.matchAll(/`+([^`]+)`+/g)].map((span) => span[1].trim()).filter((span) => /^[\w$./\\:-]+$/.test(span) && /[A-Za-z]/.test(span));
  const words = (text.match(/[\w$]+(?:[./\\:][\w$]+)*/g) ?? []).filter((word) => /[a-z][A-Z]|[A-Za-z][_./\\:$][A-Za-z]/.test(word));
  return [...spans, ...words].some((token) => tokenNames(token, [path]).some((name) => name === normalName(stem(path)) || holdsName(ctx, path, name, true)));
}

/** @param {string} line @param {boolean} data */
function mentions(line, data) {
  const spans = [...line.matchAll(/`+([^`]+)`+/g)];
  const prose = line.replace(/`+[^`]+`+/g, ' ').replace(/\bAC-\d+\b/gi, '');
  if (data && dataSign.test(prose.replace(/^[-+*]/, ''))) return null;
  if (prose.includes('`') || (!data && /[|"\[\]{}]|(?<![\w])'[^']*'/.test(prose))) return null;
  const words = prose.match(/(?:\.{1,2}[/\\]|[/\\]|\.)?[A-Za-z0-9_$+-]+(?:[./\\][A-Za-z0-9_$+-]+)*(?::[A-Za-z_$][\w$]*(?:\.[\w$]+)*)?/g) ?? [];
  const firstWord = words.find((word) => /[A-Za-z]/.test(word));
  const tokens = new Set(spans.map((span) => span[1].trim()));
  const plain = [];
  // Literals need no file, but a file can carry one in its name.
  const literals = [];
  for (const word of words) {
    if (plainNumber.test(word) || (!data && /^(?:HTTP|JSON|null|true|false)$/.test(word))) {
      literals.push(word);
      continue;
    }
    if (data && dataVocabulary.words.has(asciiLower(word))) {
      plain.push(word);
      continue;
    }
    if (/[./\\_:$]|[a-z][A-Z]|^[A-Z]{2,}/.test(word) || (word !== firstWord && /^[A-Z][a-z][a-z0-9]*$/.test(word))) {
      tokens.add(word);
      // A capital letter alone does not make a prose word a name.
      if (data && /^[A-Z]+[a-z0-9]*$/.test(word)) plain.push(word);
    } else {
      plain.push(word);
    }
  }
  return { tokens, plain, literals };
}

/** Splits `name` or `name:symbol`; `path` is the name as a repository-relative path. @param {string} token */
function codeReference(token) {
  const [name, symbol, extra] = token.split(':');
  if (extra !== undefined || !name || (symbol !== undefined && !/^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$/.test(symbol))) return null;
  return { name, symbol, path: name.replace(/^\.[/\\]/, '').replaceAll('\\', '/') };
}

/** The files a line names in full, as `path` or `path:symbol`. A basename, a stem, a symbol, a prose word or a double-quoted text
 * names none; a root file without an extension reads like a word, so it counts only as `./name`. @param {string} line @param {string[]} paths @returns {string[]} */
export function namedPaths(line, paths) {
  const text = line.replace(/"[^"]*"/g, '"');
  const tokens = [...text.matchAll(/`+([^`]+)`+/g)].map((span) => span[1].trim());
  // Only ASCII blanks split: run text is latin1, where a byte of a non-ASCII letter can look like a space.
  for (const word of text.replace(/`+[^`]+`+/g, '`').split(/[ \t\r]+/)) tokens.push(word.replace(/^['(]+|['),.;:!?]+$/g, ''));
  const named = new Set(tokens.flatMap((token) => {
    const reference = codeReference(token);
    return reference && /[./\\]/.test(reference.name) ? [reference.path] : [];
  }));
  return paths.filter((path) => named.has(path));
}

export const noReference = (/** @type {string} */ section) => `${section} changed on a line that names no scope or test file as \`path\` or \`path:symbol\``;

/** @param {Context} ctx @param {string} token @param {string[]} paths */
function resolveToken(ctx, token, paths) {
  const reference = codeReference(token);
  if (!reference) return [];
  const { name, symbol } = reference;
  if (/[/\\]/.test(name)) return paths.filter((file) => file === reference.path);
  const matches = paths.filter((file) => file === name || basename(file) === name || stem(file) === name);
  if (symbol !== undefined) return matches;
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name)) return matches;
  // A dotted filename needs a path match. Qualified names can also match source text.
  if (paths.some((file) => name.endsWith(basename(file).slice(stem(file).length)) && basename(file).includes('.'))) return matches;
  const escaped = name.replace(/[.$]/g, '\\$&');
  const identifier = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
  return paths.filter((file) => matches.includes(file) || identifier.test(fileText(ctx, fsAt(ctx.root, file)) ?? ''));
}

/** Does `name:symbol` name a symbol that none of the matched files holds? Each part of a dotted symbol must stand in the file. @param {Context} ctx @param {string} token @param {string[]} matches */
function symbolMissing(ctx, token, matches) {
  const symbol = codeReference(token)?.symbol;
  return symbol !== undefined && !matches.some((path) => {
    const names = new Set((fileText(ctx, fsAt(ctx.root, path)) ?? '').replace(/\0/g, '').match(/[\w$]+/g));
    return symbol.split('.').every((part) => names.has(part));
  });
}

/** A Tests bullet without its quoted test titles and its `test_kind`, and the names in those titles, which need not exist yet. @param {string} line */
function testMentions(line) {
  const titles = [...line.matchAll(/"([^"]*)"/g)].map((title) => title[1].replace(/[^\w$\s./\\:+-]/g, ' '));
  const refs = mentions(line.replace(/"[^"]*"/g, ' ').replace(/\(test_kind:[ \t]*(?:unit|integration|e2e)[ \t]*\)/g, ' '), false);
  return refs && { ...refs, titles: mentions(titles.join(' '), false) };
}

// Folders that hold every file of a project say nothing about one of them.
const rootFolders = new Set(['src', 'lib', 'app', 'test', 'tests']);

/** @param {Context} ctx @param {ContractEdit} edit @param {string[]} scope
 * @param {Iterable<string>} testFiles @param {string[]} knownTests test files that declare or prove a scope path @param {Set<string>} unavailable */
export function attributedPaths(ctx, { lines, section }, scope, testFiles, knownTests, unavailable) {
  const data = section === 'PLAN.md ## Data';
  const tests = section === 'PLAN.md ## Tests';
  const paths = [...new Set([...scope, ...testFiles])];
  const persistence = new Set(data ? scope.filter((path) => persistencePath(path) || migrationFile(ctx, path)) : []);
  const affected = new Set(persistence);
  const named = lines.map((line) => namedPaths(line, paths));
  if (named.some((targets) => !targets.length)) return { reason: noReference(section) };
  const failure = { reason: `${section} changed on a line that cannot be attributed safely` };
  if (data && !persistence.size) return failure;
  if (data) {
    for (const path of scope) {
      if (wordParts(path.slice(0, -basename(path).length) + stem(path)).some((part) => storageCode.some((name) => sameWord(part, name) || (name.length > 3 && wordForms(part).some((form) => form.includes(name)))))) affected.add(path);
    }
  }
  const nameParts = new Map(paths.map((path) => [path, wordParts(stem(path))]));
  // Plain words are looked up in the files the evidence rests on. An unrelated test file that shares a word is no reason to reset.
  const evidenceFiles = [...new Set([...scope, ...knownTests])];
  const folderParts = new Map(evidenceFiles.map((path) => [path, path.split('/').slice(0, -1)
    .filter((folder) => !rootFolders.has(asciiLower(folder))).flatMap(wordParts)]));
  // A name with non-ASCII letters cannot be compared with the ASCII words of a line.
  for (const path of paths) if (/[^\x00-\x7f]/.test(stem(path))) affected.add(path);
  for (const path of named.flat()) affected.add(path);
  for (const line of lines) {
    // Run text is stored in latin1 byte strings. Treat all non-ASCII bytes in Data as uncertain.
    if (data && /[^\x09\x0d\x20-\x7e]/.test(line)) return failure;
    const bullet = tests ? testMentions(line) : null;
    const refs = tests ? bullet : mentions(line, data);
    if (!refs) return failure;
    const explicit = new Set();
    for (const token of refs.tokens) {
      const matches = resolveToken(ctx, token, paths);
      if (!matches.length || matches.some((path) => unavailable.has(path))) return { reason: `${section} changed with an unresolved code reference` };
      if (symbolMissing(ctx, token, matches)) return { reason: `${section} changed with a symbol that its file does not hold (${token})` };
      for (const path of matches) { explicit.add(path); affected.add(path); }
      // The strict match above shows that the name is known. Every file that uses it in any spelling is reset.
      const names = tokenNames(token, paths, data);
      for (const path of paths) if (names.some((name) => holdsName(ctx, path, name, true))) affected.add(path);
    }
    for (const token of bullet?.titles?.tokens ?? []) {
      for (const path of resolveToken(ctx, token, paths)) affected.add(path);
      for (const path of paths) if (tokenNames(token, paths).some((name) => holdsName(ctx, path, name, true))) affected.add(path);
    }
    const resolvedWords = new Set();
    // A Tests bullet names a test file, whose folder and `test` suffix every other test file shares: its full paths are no words.
    const spoken = [refs, ...(bullet?.titles ? [bullet.titles] : [])].flatMap((text) => [...text.plain, ...text.tokens, ...text.literals])
      .filter((word) => !tests || !namedPaths(word, paths).length);
    const words = new Set(wordParts(spoken.join(' ')).filter((word) => !tests || !/^(?:test|spec)s?$/.test(word)));
    for (const [path, parts] of nameParts) {
      for (const part of parts) {
        for (const word of words) {
          if (holdsWord(part, word)) affected.add(path);
          if (sameWord(part, word) && !unavailable.has(path)) resolvedWords.add(word);
        }
      }
    }
    for (const [path, parts] of folderParts) {
      if (parts.some((part) => [...words].some((word) => holdsWord(part, word)))) affected.add(path);
    }
    // Test files share ordinary words, so the prose of a Tests bullet is compared with file and folder names only.
    if (tests) continue;
    const plain = refs.plain.map((word) => asciiLower(word));
    const lookups = plain.flatMap((word) => word.split('-')).filter((word) => !wordForms(word).some((form) => commonWords.has(form) || (data && dataVocabulary.words.has(form))));
    // Two adjacent words can be one identifier: "order total" and `orderTotal`.
    for (let i = 1; i < plain.length; i++) lookups.push(plain[i - 1] + plain[i]);
    const names = [...new Set(lookups.map(normalName))].filter((name) => /[a-z]/.test(name));
    for (const path of evidenceFiles) if (names.some((name) => holdsName(ctx, path, name, data))) affected.add(path);
    if (data && (!allowedDataWords(refs.plain, resolvedWords)
      || (!dataVocabulary.storage.test(refs.plain.join(' ')) && ![...explicit].some((path) => persistence.has(path))))) return failure;
  }
  return { paths: affected };
}

/** @param {string[]} words @param {Set<string>} resolved */
function allowedDataWords(words, resolved) {
  return words.every((word) => {
    if (/^[-+*]$/.test(word)) return true;
    // Dashes can join prose words, but each component must be attributable.
    return asciiLower(word).split('-').every((part) => {
      return part && !dataVocabulary.ambiguous.has(part)
        && (wordForms(part).some((form) => dataVocabulary.words.has(form)) || wordParts(part).every((name) => resolved.has(name)));
    });
  });
}
