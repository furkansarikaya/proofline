// @ts-check
// A500: attribute both sides of a contract edit. An unrecognized edit has no path-level proof.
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
// `AC-1..AC-3`, `AC-1 to 3`, `AC-1, 2` and `AC 1` cite criteria that criterionIds does not list.
export const uncertainCitation = (/** @type {string} */ text) =>
  /\bAC-\d+[ \t]*(?:(?:\.{2,}|[-~]|[^\x00-\x7f]+|(?:to|through|until)\b)[ \t]*(?:AC-)?\d|(?:[/,&+]|(?:and|or)\b)[ \t]*\d)|\bAC[ _]?\d/i.test(text);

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
/** Joined names such as `orderservice` hold the word without a separator. @param {string} name @param {string} word */
const holdsWord = (name, word) => sameWord(name, word) || (!/^(?:test|spec)s?$/.test(name)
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
  for (const word of words) {
    if (plainNumber.test(word)) continue;
    if (!data && /^(?:HTTP|JSON|null|true|false)$/.test(word)) continue;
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
  return { tokens, plain };
}

/** @param {Context} ctx @param {string} token @param {string[]} paths */
function resolveToken(ctx, token, paths) {
  const [name, symbol, extra] = token.split(':');
  if (extra !== undefined || !name || (symbol !== undefined && !/^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$/.test(symbol))) return [];
  if (/[/\\]/.test(name)) {
    const path = name.replace(/^\.[/\\]/, '').replaceAll('\\', '/');
    return paths.filter((file) => file === path);
  }
  const matches = paths.filter((file) => file === name || basename(file) === name || stem(file) === name);
  if (symbol !== undefined) return matches;
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name)) return matches;
  // A dotted filename needs a path match. Qualified names can also match source text.
  if (paths.some((file) => name.endsWith(basename(file).slice(stem(file).length)) && basename(file).includes('.'))) return matches;
  const escaped = name.replace(/[.$]/g, '\\$&');
  const identifier = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
  return paths.filter((file) => matches.includes(file) || identifier.test(fileText(ctx, fsAt(ctx.root, file)) ?? ''));
}

// Folders that hold every file of a project say nothing about one of them.
const rootFolders = new Set(['src', 'lib', 'app', 'test', 'tests']);

/** @param {Context} ctx @param {ContractEdit} edit @param {string[]} scope
 * @param {Iterable<string>} testFiles @param {string[]} knownTests test files that declare or prove a scope path @param {Set<string>} unavailable */
export function attributedPaths(ctx, { lines, section }, scope, testFiles, knownTests, unavailable) {
  const data = section === 'PLAN.md ## Data';
  const paths = [...new Set([...scope, ...testFiles])];
  const persistence = new Set(data ? scope.filter((path) => persistencePath(path) || migrationFile(ctx, path)) : []);
  const affected = new Set(persistence);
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
  for (const line of lines) {
    // Run text is stored in latin1 byte strings. Treat all non-ASCII bytes in Data as uncertain.
    if (data && /[^\x09\x0d\x20-\x7e]/.test(line)) return failure;
    const refs = mentions(line, data);
    if (!refs) return failure;
    const explicit = new Set();
    for (const token of refs.tokens) {
      const matches = resolveToken(ctx, token, paths);
      if (!matches.length || matches.some((path) => unavailable.has(path))) return { reason: `${section} changed with an unresolved code reference` };
      for (const path of matches) explicit.add(path);
      // The strict match above shows that the name is known. Every file that uses it in any spelling is reset.
      const names = tokenNames(token, paths, data);
      for (const path of paths) if (names.some((name) => holdsName(ctx, path, name, true))) affected.add(path);
    }
    const resolvedWords = new Set();
    const words = new Set([...wordParts(refs.plain.join(' ')), ...wordParts([...refs.tokens].join(' '))]);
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
    const plain = refs.plain.map((word) => asciiLower(word));
    const lookups = plain.flatMap((word) => word.split('-')).filter((word) => !wordForms(word).some((form) => commonWords.has(form) || (data && dataVocabulary.words.has(form))));
    // Two adjacent words can be one identifier: "order total" and `orderTotal`.
    for (let i = 1; i < plain.length; i++) lookups.push(plain[i - 1] + plain[i]);
    const names = [...new Set(lookups.map(normalName))].filter((name) => /[a-z]/.test(name));
    for (const path of evidenceFiles) if (names.some((name) => holdsName(ctx, path, name, data))) affected.add(path);
    if (data && (!allowedDataWords(refs.plain, resolvedWords)
      || (!dataVocabulary.storage.test(refs.plain.join(' ')) && ![...explicit].some((path) => persistence.has(path))))) return failure;
    // Without a named table, column or file nothing says which readers the edit reaches. A storage word alone names none.
    if (data && ![...explicit].some((path) => evidenceFiles.includes(path)) && !plain.flatMap((word) => word.split('-')).some((word) =>
      !wordForms(word).some((form) => dataVocabulary.words.has(form))
      && evidenceFiles.some((path) => nameParts.get(path)?.some((part) => sameWord(part, word))))) return { reason: `${section} changed on a line that names no storage target` };
    for (const path of explicit) affected.add(path);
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
