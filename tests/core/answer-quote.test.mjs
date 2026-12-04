// @ts-check
// Issue 420 AC-3, AC-4: the user's own words in an answer file are written as `> ` quote lines by `agent.sh answer` (the lead records the reply to a free-text question the prompt hook
// does not record), in any language, so the language check of `handoff DONE` passes them without a hand edit. The boundary (AC-4): a `> ` line of an answer file is exempt only when it is a
// captured message of the user; a quote of any other text, or a non-English line outside a quote, is refused with its path and line.
// Fixture: GH-60 (proofline-site, proofline 0.0.240): questions 001 and 002 were answered in Turkish and recorded with `agent.sh answer` (answered_by: lead), stored raw; `handoff DONE` refused
// them until the user ran a sed that put `> ` in front. The issue quotes only the start of each reply; the rest of each message here is written in the same style.
import { tempDir } from '../lib/tempdir.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { storePrompt } from '../../control-plane/agents/scripts/core/capture.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { verifyRunLanguage } from '../../control-plane/agents/scripts/core/handoff.mjs';
import { cleanEnv } from '../hook/harness.mjs';
import { buildRecipe } from '../lib/recipe.mjs';

let template = '';
let base = '';
let counter = 0;
before(() => {
  base = tempDir('ansq-');
  template = tempDir('ansq-fx-');
  buildRecipe('scaffold standalone no COMPLEX manual', template, { errexit: false });
  appendFileSync(path.join(template, '.git/info/exclude'), '.agents/local/\n');
});
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

const project = () => { const d = path.join(base, `p${++counter}`); cpSync(template, d, { recursive: true }); return d; };
/** @param {string} dir @param {string[]} args @param {string} [input] */
function agent(dir, args, input = '') {
  const r = spawnSync('sh', ['.agents/scripts/agent.sh', ...args], { cwd: dir, env: cleanEnv({ CLAUDE_CODE_SESSION_ID: 's1' }), input, encoding: 'utf8', timeout: 60000 });
  return { status: r.status, out: r.stdout, text: r.stdout + r.stderr };
}
const Q = (/** @type {string} */ dir) => `${dir}/.agents/runs/LC/questions`;
const read = (/** @type {string} */ f) => readFileSync(f, 'utf8');
/** The asked_at of question N. @param {string} dir @param {number} n */
const askedAt = (dir, n) => Number(/^asked_at: ([0-9]+)$/m.exec(read(`${Q(dir)}/${String(n).padStart(3, '0')}.md`))?.[1]);
/** A message of the user as the prompt hook stores it (capture and history copy). @param {string} dir @param {string} text @param {number} time */
const said = (dir, text, time) => assert.ok(storePrompt(`${dir}/.agents/local`, 's1', time, text));
/** The language check `handoff DONE` runs on the run folder (handoff.mjs verifyRunLanguage), in process: '' when it passes, else its refusal. @param {string} dir */
function runLanguage(dir) {
  const ctx = new Context({ env: cleanEnv({}), cwd: dir, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: `${dir}/.agents/scripts/agent.sh` }, `${dir}/.agents/scripts/agent.sh`);
  try { verifyRunLanguage(ctx, 'LC'); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

// the two GH-60 questions of a specialist: free text, so the prompt hook records nothing and the lead types the user's reply
const Q1 = '1. The plan deviates from AC-6 in two places. Accept the deviations, or say how AC-6 is measured?\n   recommended: accept deviations\n   why: AC-6 and the QA scenarios depend on it\n';
const Q2 = '1. Which time limit holds for the test run: per file or in total?\n   recommended: 60 s per file\n   why: the budget of the test review depends on it\n';
const A1 = '1: accept deviations, ama AC-6 şöyle ölçülsün: her dosyanın süresi ayrı ayrı yazılsın';
const A2 = '60 sn per file kalsın; toplam süre için ayrı bir sınır koymayalım';

test('AC-3: the Turkish replies of GH-60 typed with agent.sh answer are stored as quote lines and pass the language check of handoff DONE with no hand edit', () => {
  const d = project();
  assert.equal(agent(d, ['ask', 'LC'], Q1).status, 0);
  assert.equal(agent(d, ['ask', 'LC'], Q2).status, 0);
  said(d, A1, askedAt(d, 2) + 1);
  said(d, `${A2}\n`, askedAt(d, 2) + 2);
  for (const [n, a] of /** @type {Array<[string, string]>} */ ([['1', A1], ['2', A2]])) {
    const r = agent(d, ['answer', 'LC', n], `${a}\n`);
    assert.equal(r.status, 0, r.text);
  }
  for (const [n, a] of /** @type {Array<[string, string]>} */ ([['001', A1], ['002', A2]])) {
    const f = read(`${Q(d)}/${n}.answer.md`);
    assert.match(f, /^answered_by: lead$/m, 'the lead typed it: the answer stays the lead\'s');
    assert.deepEqual(f.slice(f.indexOf('---\n') + 4).split('\n').filter((l) => l !== ''), [`> ${a}`], `${n}: every line of the user's words starts with "> "`);
  }
  assert.equal(runLanguage(d), '');
  // before the fix: the same files with the words raw (what agent.sh answer wrote at 0.0.240) are refused at the line of the words
  for (const n of ['001', '002']) writeFileSync(`${Q(d)}/${n}.answer.md`, read(`${Q(d)}/${n}.answer.md`).replace(/^> /m, ''));
  assert.match(runLanguage(d), /\.agents\/runs\/LC\/questions\/001\.answer\.md:5 .*\.agents\/runs\/LC\/questions\/002\.answer\.md:5/);
});

test('AC-3: only the user\'s words are quoted: a line of the lead\'s own, and a message older than the question, stay as written', () => {
  const d = project();
  said(d, 'eski bir mesaj: bunu daha önce söylediğim gibi', 1000);
  assert.equal(agent(d, ['ask', 'LC'], Q2).status, 0);
  said(d, A2, askedAt(d, 1) + 1);
  const r = agent(d, ['answer', 'LC', '1'], `The user replied:\n${A2}\neski bir mesaj: bunu daha önce söylediğim gibi\n`);
  assert.equal(r.status, 0, r.text);
  const f = read(`${Q(d)}/001.answer.md`);
  assert.deepEqual(f.slice(f.indexOf('---\n') + 4).split('\n'), ['The user replied:', `> ${A2}`, 'eski bir mesaj: bunu daha önce söylediğim gibi', '']);
  assert.match(runLanguage(d), /questions\/001\.answer\.md:7\b/, 'the Turkish line that is not a reply to this question is refused');
});

test('AC-4: the quote rule of an answer file, at the approval and language boundary (path and line on every refusal)', () => {
  const d = project();
  const tr = 'Bence şu şekilde olsun: ığüşöç çok güzel';
  said(d, `ilk satır burada\n${tr}\n`, 2000);
  appendFileSync(`${d}/.agents/runs/LC/TASK.md`, '\n> Görevin metninde geçen bir cümle: çğış.\n');
  mkdirSync(Q(d), { recursive: true });
  const head = 'answered_by: lead\ntime: 2026-12-01T10:00:00Z\nanswered_epoch: 2001\n---\n';
  /** @type {Array<[string, string, string, RegExp | null]>} name, file, body, refusal (null: passes) */
  const table = [
    ['a line of a captured message, quoted', '001.answer.md', `> ${tr}\n`, null],
    ['a piece of a captured message on word boundaries, quoted', '002.answer.md', '> şu şekilde olsun: ığüşöç\n', null],
    ['the user\'s words through the hook (answered_by user)', '003.answer.md', `> ilk satır burada\n> ${tr}\n`, null],
    ['an English line beside a quote', '004.answer.md', `The user chose the first option.\n> ${tr}\n`, null],
    ['a quote no message of the user holds', '005.answer.md', '> Bunu kullanıcı hiç söylemedi: çğışöü\n', /005\.answer\.md:5\b/],
    ['a quote of a piece cut inside a word', '006.answer.md', '> u şekilde olsun: ığüşöç\n', /006\.answer\.md:5\b/],
    ['a quote of TASK.md text that is not the user\'s', '007.answer.md', '> Görevin metninde geçen bir cümle: çğış.\n', /007\.answer\.md:5\b/],
    ['the user\'s words outside a quote (an agent wrote them raw)', '008.answer.md', `${tr}\n`, /008\.answer\.md:5\b/],
    ['an agent\'s non-English line after a real quote', '009.answer.md', `> ${tr}\nBu satırı ajan yazdı: çğışöü\n`, /009\.answer\.md:6\b/],
    ['an amended record keeps the same rule', '010.answer.amended-1.md', '> Bunu kullanıcı hiç söylemedi: çğışöü\n', /010\.answer\.amended-1\.md:5\b/],
  ];
  for (const [name, file, body, refusal] of table) {
    writeFileSync(`${Q(d)}/${file}`, `${head}${body}`);
    const out = runLanguage(d);
    if (refusal === null) assert.equal(out, '', name);
    else { assert.match(out, refusal, name); assert.match(out, /^language: run artifacts are English/, name); }
    rmSync(`${Q(d)}/${file}`);
    // the single-file check (agent.sh language-check) gives the same verdict
    writeFileSync(`${Q(d)}/${file}`, `${head}${body}`);
    assert.equal(agent(d, ['language-check', `.agents/runs/LC/questions/${file}`]).status, refusal === null ? 0 : 1, `${name} (language-check)`);
    rmSync(`${Q(d)}/${file}`);
  }
  // approvals and TASK.md keep their own rules (out of scope): a quote line there is exempt as before
  mkdirSync(`${d}/.agents/runs/LC/approvals`, { recursive: true });
  writeFileSync(`${d}/.agents/runs/LC/approvals/900-x.yaml`, 'reply: |\n  > Bunu kullanıcı hiç söylemedi: çğışöü\n');
  assert.equal(runLanguage(d), '');
});

// review of A425 (fix round 1): a whole line of a captured message is the user's words at any length and white space normalised, for `answer` (the lead types it) and for the language check
// of an answer file (a quote line a hook or an agent wrote); a message sent before the question was asked does not count for the check either
test('A425 review: a long line, a trailing space, a CRLF line and an indented line of the user are quoted by answer and pass handoff DONE; a quote of an older message is refused', () => {
  const d = project();
  const long = `Uzun bir satır: ${'her dosyanın süresi ayrı ayrı yazılsın, '.repeat(30)}son`;
  assert.ok(Buffer.byteLength(long) > 1000);
  /** @type {Array<[string, string, string]>} name, the message as sent, the line the lead types */
  const rows = [
    ['a line over 1000 bytes', `${long}\n`, long],
    ['a line with a trailing space', 'Şöyle kalsın lütfen, değiştirmeyelim \nikinci satır\n', 'Şöyle kalsın lütfen, değiştirmeyelim'],
    ['a CRLF line', 'Önce testleri düzeltelim\r\nsonra ölçelim\r\n', 'Önce testleri düzeltelim'],
    ['an indented line', 'liste:\n    - süre dosya başına ölçülsün\n', '- süre dosya başına ölçülsün'],
  ];
  rows.forEach(([, msg], k) => assert.equal(agent(d, ['ask', 'LC'], Q2.replace('Which', `(${k + 1}) Which`)).status, 0));
  rows.forEach(([, msg], k) => said(d, msg, askedAt(d, rows.length) + 1 + k));
  rows.forEach(([name, , typed], k) => {
    const r = agent(d, ['answer', 'LC', String(k + 1)], `${typed}\n`);
    assert.equal(r.status, 0, r.text);
    const f = read(`${Q(d)}/00${k + 1}.answer.md`);
    assert.deepEqual(f.slice(f.indexOf('---\n') + 4).split('\n').filter((l) => l !== ''), [`> ${typed}`], name);
  });
  assert.equal(runLanguage(d), '');
  // the same lines as the hook or an agent writes them: the quote keeps the message's own white space (a trailing space, a CR, the indentation)
  writeFileSync(`${Q(d)}/002.answer.md`, read(`${Q(d)}/002.answer.md`).replace(/^> .*$/m, '> Şöyle kalsın lütfen, değiştirmeyelim '));
  writeFileSync(`${Q(d)}/003.answer.md`, read(`${Q(d)}/003.answer.md`).replace(/^> .*$/m, '> Önce testleri düzeltelim\r'));
  writeFileSync(`${Q(d)}/004.answer.md`, read(`${Q(d)}/004.answer.md`).replace(/^> .*$/m, '>     - süre dosya başına ölçülsün'));
  assert.equal(runLanguage(d), '');
  // a message sent before question 1 was asked is not an answer to it: its words quoted there are refused
  said(d, 'eski mesaj: kullanıcı bunu soru sorulmadan önce yazdı', askedAt(d, 1) - 100);
  writeFileSync(`${Q(d)}/001.answer.md`, read(`${Q(d)}/001.answer.md`).replace(/^> .*$/m, '> eski mesaj: kullanıcı bunu soru sorulmadan önce yazdı'));
  assert.match(runLanguage(d), /questions\/001\.answer\.md:5\b/);
});

test('A425 review: a Turkish reply that does not accept the assumption of an ASSUMPTION question, typed by the lead, is quoted and passes handoff DONE', () => {
  const d = project();
  assert.equal(agent(d, ['ask', 'LC'], `${Q2}   ASSUMPTION: AS-1@abc123def456\n`).status, 0);
  const no = 'hayır, bu varsayımı kabul etmiyorum: süre toplamda ölçülsün';
  said(d, no, askedAt(d, 1) + 1);
  const r = agent(d, ['answer', 'LC', '1'], `${no}\n`);
  assert.equal(r.status, 0, r.text);
  const f = read(`${Q(d)}/001.answer.md`);
  assert.match(f, /^answered_by: lead$/m);
  assert.deepEqual(f.slice(f.indexOf('---\n') + 4).split('\n').filter((l) => l !== ''), [`> ${no}`]);
  assert.equal(runLanguage(d), '');
});
