// @ts-check
// A386 (issue 370): the PreToolUse hook refused legitimate work because a rule matched words anywhere in the command text: a commit message, a pull request title, a data
// here-document body that only NAMED what the rule guards (the dispatch marker, a test seam, a self-test switch, `git stash`, `rm -rf /tmp/x`, `proofline config`).
// Such text is data for git, gh, cat or grep and never runs. The rules now read the command without it; every spelling that sets, runs or reads the guarded thing is still
// refused, and a search that names a seam or a switch stays refused on purpose (a model has no use for it outside proofline's own repository). The hook only
// judges the command text; nothing is executed.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildTemplate, copyProject, rmSync, nodeHook, cleanEnv } from './harness.mjs';

const hookDir = dirname(nodeHook);
const { buildContext, finish } = await import(pathToFileURL(join(hookDir, 'lib/context.mjs')).href);
const { handle } = await import(pathToFileURL(join(hookDir, 'events/pretool.mjs')).href);
const { inertMessages } = await import(pathToFileURL(join(hookDir, 'guards/bash.mjs')).href);
const { withoutDataBodies } = await import(pathToFileURL(join(hookDir, 'guards/readonly-git.mjs')).href);

let template = '';
let base = '';
let dir = '';
before(() => { template = buildTemplate(); base = tempDir('hook-mention-'); dir = copyProject(template, base); });
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

/** @param {string} command @param {Record<string, string>} who @param {Record<string, string>} env @returns {Promise<string | null>} the refusal text, or null when allowed */
async function pre(command, who, env) {
  const raw = Buffer.from(JSON.stringify({ cwd: dir, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...who }));
  const c = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: dir, TMPDIR: '/var/proofline-mention-tmp', ...env }));
  assert.ok(c, 'no hook context');
  try {
    const out = await handle(c);
    if (typeof out !== 'string' || out === '') return null;
    return /** @type {string} */ (JSON.parse(out).hookSpecificOutput.permissionDecisionReason);
  } finally { finish(c); }
}

const LEAD = /** @type {const} */ (['lead', {}, {}]);
const IMPL = /** @type {const} */ (['implementer', { agent_type: 'proofline-implementer', agent_id: 'u1' }, { AGENT_ROLE: 'implementer' }]);
const REV = /** @type {const} */ (['reviewer', { agent_type: 'proofline-reviewer', agent_id: 'u1' }, { AGENT_ROLE: 'reviewer' }]);
// the names are built here so that this file's own text does not trip a hook of the session that edits it
const P = 'PROOF' + 'LINE_';
const DISP = `${P}DISPATCH`; const SELF = `${P}SELF` + 'TEST'; const SEAM = `${P}TEST`; const PROBE = `${P}PROBE_ROOT`;

/** each was refused before A386 for the role named; each only mentions the guarded word */
const MENTIONS = /** @type {Array<[string, ReadonlyArray<typeof LEAD | typeof IMPL | typeof REV>]>} */ ([
  [`git commit -m "docs: explain ${DISP}"`, [LEAD, IMPL, REV]],
  ['git commit -m "fix: nonce-based check"', [LEAD, IMPL, REV]],
  ['git commit -m "docs: .agents/local/dispatch folder"', [LEAD, IMPL, REV]],
  [`git commit -m "test: ${SEAM} seam"`, [LEAD, IMPL, REV]],
  [`git commit -m "docs: ${PROBE}"`, [LEAD, IMPL, REV]],
  ['git commit -m "docs: run node .agents/scripts/proofline-core.mjs only via agent.sh"', [LEAD, IMPL, REV]],
  ['git commit -m "docs: DISPATCH=1 is gone"', [LEAD, IMPL, REV]],
  ['git commit -m "fix: git reset in docs"', [IMPL, REV]],
  ['git commit -m "docs: git stash is refused"', [IMPL, REV]],
  ['git commit -m "docs: git merge is the lead job"', [IMPL, REV]],
  ['git commit -m "docs: rm -rf /tmp/x example"', [LEAD, IMPL, REV]],
  ['git commit -m "docs: NODE_OPTIONS=--require x is refused"', [LEAD, IMPL, REV]],
  ['git commit -am \'docs: proofline config <key> in the guide\'', [LEAD, IMPL]],
  [`git -C . commit --message="docs: ${DISP}"`, [LEAD, IMPL]],
  [`gh pr create --title "docs: ${DISP}" --body "see git stash"`, [LEAD, IMPL]],
  [`git tag -a v1 -m "${SEAM} gone"`, [LEAD]],
  [`git commit -F - <<'EOF'\nfix: ${DISP} and ${SELF} docs\n\nnode .agents/scripts/proofline-core.mjs\nEOF`, [LEAD, IMPL]],
  [`cat > .agents/runs/LC/scratch/r.md <<'EOF'\n${SEAM} seam and ${SELF}\nEOF`, [LEAD, IMPL]],
  [`cat > .agents/runs/LC/scratch/r.md <<'EOF'\n${DISP} docs\nEOF\ncat .agents/runs/LC/scratch/r.md`, [LEAD, IMPL]],
]);

/** review round 1: a data here-document whose file the same command then RUNS is a program, not data: its body is still read */
const BODY_RUN = [
  `cat > x.sh <<'EOF'\n${DISP}=1 true\nEOF\nsh x.sh`, `cat > x.sh <<'EOF'\nexport ${SEAM}_X=1\nEOF\nchmod +x x.sh && ./x.sh`, `tee f <<'EOF'\nexport ${SEAM}_X=1\nEOF\n. f`,
  `tee -a lib.sh <<'EOF'\n${SELF}=1 true\nEOF\nsource ./lib.sh`, `cat > x.mjs <<'EOF'\nprocess.env.${DISP} = '1'\nEOF\nnode x.mjs`, `cat >> s/x.sh <<'EOF'\n${DISP}=1 true\nEOF\nbash < s/x.sh`,
  `cat <<'EOF' > x.py\nimport os; os.environ['${DISP}'] = '1'\nEOF\npython3 x.py`,
  // review round 2: another name for the file, or a runner the exact-name match missed
  ...['sh a.s?', 'cp a.sh b && sh b', 'mv a.sh b; sh b', 'busybox sh a.sh', 'find . -name a.sh -exec sh {} \\;', 'make -f a.sh', 'ln -s a.sh b; sh b', 'git -c alias.x=!sh x', 'env sh a.sh', 'xargs sh < a.sh']
    .map((r) => `cat > a.sh <<'EOF'\n${DISP}=1 true\nEOF\n${r}`),
];
/** the plain data cases: the body is still dropped (no command after the write may run a file) */
const BODY_DATA = [
  `cat > r.md <<'EOF'\n${DISP} docs\nEOF`, `cat > r.md <<'EOF'\n${DISP} docs\nEOF\ncat r.md && ls -l r.md`, `git commit -F - <<'EOF'\nfix: ${DISP}\nEOF`,
  `mkdir -p d && tee d/r.md <<'EOF'\n${SEAM}\nEOF\necho done`, `cat > r.md <<'EOF'\n${DISP}\nEOF\nsh .agents/scripts/agent.sh submit LC --report r.md`,
  `gh pr create --title t --body-file - <<'EOF'\n${DISP}\nEOF`, `cat > r.md <<'EOF'\n${DISP}\nEOF\ngit add r.md && git commit -m x`,
];

/** each sets, runs or reads what the rule guards (or hides text from the lexer): still refused for the lead and the implementer */
const STILL_REFUSED = [
  `${DISP}=1 sh .agents/scripts/agent.sh decide LC implementer`, `export ${SEAM}_X=1`, 'grep -r nonce- .agents/local/dispatch', 'cat .agents/local/dispatch/x',
  `grep -r ${DISP} .agents/local`, `rg --pre "sh -c" ${DISP} .`, `${SELF}=1 proofline merge 1`, `python3 - <<'EOF'\nimport os; os.environ['${DISP}']='x'\nEOF`,
  `git commit -m "$(env ${DISP}=1 true)"`, `git commit -m "x" && ${DISP}=1 true`, `git commit -m 'x' # '; ${DISP}=1 true '`, `git commit -m "a\\" ; ${DISP}=1 true ; echo \\""`,
  `git commit -m 'x'; eval "${DISP}=1"`, `grep x f > out; ${DISP}=1 true`, `grep ${SEAM} f | sh`, `git log --output=/tmp/x --grep ${DISP}`,
  `echo "${DISP}=1" >> .env`, `git commit -m "$${DISP}"`,
  // kept on purpose (A386 narrowed only text no program reads): a search that names a seam, the marker or a switch
  `git log --grep "${DISP}"`, `grep -rn "${SEAM}" tests`, `grep -n "${SELF}" adapters/x.mjs`, `rg ${PROBE} docs`,
];

test('A386: a commit message, a title or a data here-document body that only names a guarded word is not refused (each was before)', async () => {
  for (const [c, roles] of MENTIONS) for (const [name, who, env] of roles) {
    const r = await pre(c, who, env);
    assert.equal(r, null, `[${name}] ${c}: ${r}`);
  }
});

test('A386: every spelling that sets, runs or reads the guarded thing is still refused', async () => {
  for (const c of STILL_REFUSED) for (const [name, who, env] of [LEAD, IMPL]) {
    const r = await pre(c, who, env);
    assert.ok(r !== null, `[${name}] ${c} was allowed`);
  }
});

test('A386 review round 1: a data here-document body is still read when the same command runs the file it wrote (sh, ., source, an interpreter, the file as command word, bash < file)', async () => {
  for (const c of BODY_RUN) {
    assert.equal(withoutDataBodies(c), c, `the body of ${JSON.stringify(c)} was dropped`);
    for (const [name, who, env] of [LEAD, IMPL]) assert.ok((await pre(c, who, env)) !== null, `[${name}] ${c} was allowed`);
  }
  for (const c of BODY_DATA) assert.ok(!withoutDataBodies(c).includes(c.includes(SEAM) ? SEAM : DISP), `the data body of ${JSON.stringify(c)} was kept`);
});

test('inertMessages: only one quoted span after a message option of git commit/tag or gh is blanked; any text the lexer cannot read exactly is returned unchanged', () => {
  assert.equal(inertMessages('git commit -m "a b" && git status'), 'git commit -m "message" && git status');
  assert.equal(inertMessages("git commit -qam 'x y'"), "git commit -qam 'message'");
  assert.equal(inertMessages('git -C sub -c a=b commit --message="x"'), 'git -C sub -c a=b commit --message="message"');
  assert.equal(inertMessages('gh pr create --title "t" -b \'b\''), 'gh pr create --title "message" -b \'message\'');
  for (const c of [
    'git commit -m "$x"', 'git commit -m "a"b', 'git commit -m a', 'git status -m "x"', 'echo git commit -m "x"', 'env git commit -m "x"', 'sh -c "git commit -m \'x\'"',
    'git commit -m "x\\" y"', 'git commit -m "x" `true`', 'git commit -m "x" $(true)', 'git commit -m $\'x\'', 'git commit -m "x" # c', 'git commit -m "x" <<EOF\nEOF',
    'f() { true; }; git commit -m "x"', 'git commit -m "x"; eval y', 'git commit -m "unterminated', 'gh pr view -t "x"',
  ]) assert.equal(inertMessages(c), c, c);
});
