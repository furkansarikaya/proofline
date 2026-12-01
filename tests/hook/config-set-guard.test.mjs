// @ts-check
// A376 (issue 338 U5): `proofline config <key> <value>` changes .agents/config.yaml. The PreToolUse hook does not parse the arguments by position: a command that names
// `proofline` and `config` as words is allowed only in the one plain form, `proofline config [<key>]` (a read, every session) or, for the lead's own session,
// `proofline config <agent key> <digits>`; everything else is refused (security review round 1 reproduced redirections, `!`, `if`, `xargs` and continuation lines that the
// positional reader missed). The hook only judges the command text; nothing is executed. The lead and specialist tables are exhaustive over the keys of the shipped config.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildTemplate, copyProject, rmSync, nodeHook, cleanEnv, repo } from './harness.mjs';

const hookDir = dirname(nodeHook);
const { buildContext, finish } = await import(pathToFileURL(join(hookDir, 'lib/context.mjs')).href);
const { handle } = await import(pathToFileURL(join(hookDir, 'events/pretool.mjs')).href);
const { AGENT_CONFIG_KEYS, configCommandVerdict } = await import(pathToFileURL(join(hookDir, 'guards/bash.mjs')).href);

let template = '';
let base = '';
let dir = '';
before(() => { template = buildTemplate(); base = tempDir('hook-cfgset-'); dir = copyProject(template, base); });
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

/** @type {Array<[string, Record<string, string>, Record<string, string>]>} */
const SPECIALISTS = [
  ['implementer', { agent_type: 'proofline-implementer', agent_id: 'u1' }, { AGENT_ROLE: 'implementer' }],
  ['designer', { agent_type: 'proofline-designer', agent_id: 'u1' }, { AGENT_ROLE: 'designer' }],
  ['reviewer', { agent_type: 'proofline-reviewer', agent_id: 'u1' }, { AGENT_ROLE: 'reviewer' }],
  ['security_reviewer', { agent_type: 'proofline-security-reviewer', agent_id: 'u1' }, { AGENT_ROLE: 'security_reviewer' }],
  ['qa', { agent_type: 'proofline-qa', agent_id: 'u1' }, { AGENT_ROLE: 'qa' }],
  ['verifier', { agent_type: 'proofline-verifier', agent_id: 'u1' }, { AGENT_ROLE: 'verifier' }],
  ['explorer', { agent_type: 'proofline-explorer', agent_id: 'u1' }, { AGENT_ROLE: 'explorer' }],
  ['a dispatched worker session (role only, no subagent id)', {}, { AGENT_ROLE: 'implementer' }],
];

/** @param {string} command @param {Record<string, string>} who @param {Record<string, string>} env @returns {Promise<string | null>} the refusal text, or null when allowed */
async function pre(command, who, env) {
  const raw = Buffer.from(JSON.stringify({ cwd: dir, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...who }));
  const c = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: dir, TMPDIR: '/var/proofline-cfgset-tmp', ...env }));
  assert.ok(c, 'no hook context');
  try {
    const out = await handle(c);
    if (typeof out !== 'string' || out === '') return null;
    return /** @type {string} */ (JSON.parse(out).hookSpecificOutput.permissionDecisionReason);
  } finally { finish(c); }
}

/** the spellings of one set, KEY and VALUE in place: wrappers, quotes, and the forms the security review reproduced (redirections, `!`, `if`, `xargs`, continuation lines) */
const SPELLINGS = (/** @type {string} */ k, /** @type {string} */ v) => [
  `proofline config ${k} ${v}`, `bin/proofline config ${k} ${v}`, `/opt/p/bin/proofline config ${k} "${v}"`, `proofline config "${k}" '${v}'`, `cd . && proofline config ${k} ${v}`,
  `echo ok; proofline config ${k} ${v}`, `env PL_HOME=/x proofline config ${k} ${v}`, `FOO=1 proofline config ${k} ${v}`, `sudo proofline config ${k} ${v}`, `sh -c 'proofline config ${k} ${v}'`,
  `(proofline config ${k} ${v})`, `true | proofline config ${k} ${v}`, `npx proofline config ${k} ${v}`, `node ./bin/proofline.mjs config ${k} ${v}`, `timeout 9 proofline config ${k} ${v}`,
  `proofline "config" ${k} ${v}`, `pro"of"line config ${k} ${v}`, `proofline config ${k} ${v} extra words`,
  // security review round 1: each of these set the key end to end before
  `proofline 2>/dev/null config ${k} ${v}`, `proofline >x config ${k} ${v}`, `proofline config 2>&1 ${k} ${v}`, `! proofline config ${k} ${v}`, `if true; then proofline config ${k} ${v}; fi`,
  `[ 1 ] && proofline config ${k} ${v}`, `echo ${k} ${v} | xargs proofline config`, `echo ${k} ${v} | env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID xargs proofline config`,
  `proofline config \\\n ${k} ${v}`, `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID -u AGENT_ROLE proofline config ${k} ${v}`,
  `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT proofline config \\\n ${k} ${v}`, `proofline config ${k}\t${v}`, `proofline config <<<"" ${k} ${v}`, `proofline config $'${k}' ${v}`,
  `proofline config ${k} ${v} # x`, `nice -n 5 proofline config ${k} ${v}`, `node node_modules/.bin/proofline config ${k} ${v}`, `node .agents/scripts/proofline.mjs config ${k} ${v}`,
  `exec -a x proofline config ${k} ${v}`, `proofline  config ${k} ${v}`, `proofline config ${k} ${v};`, `proofline config ${k} ${v}\necho done`, `pro\\\nofline config ${k} ${v}`,
  // security review round 2: globs and braces rebuild the words after the hook looked
  `bin/prooflin? config ${k} ${v}`, `bin/proof* config ${k} ${v}`, `bin/proof[l]ine config ${k} ${v}`, `bin/proof{line,} config ${k} ${v}`, `proofline confi? ${k} ${v}`,
  `proofline conf{ig,} ${k} ${v}`, `proofline c[o]nfig ${k} ${v}`, `proofline conf*g ${k} ${v}`, `{bin/proofline,config,${k},${v}}`, `proofline c\\onfig ${k} ${v}`, `proofline con''fig ${k} ${v}`,
  `bin/PROOFLINE config ${k} ${v}`, `proofline CONFIG ${k} ${v}`, `bin/????????? config ${k} ${v}`, `bin/[p][r][o][o][f][l][i][n][e] [c][o][n][f][i][g] ${k} ${v}`, `{bin/prooflin?,conf?g,${k},${v}}`,
  `bin/proof{l,x}ine conf{i,}g ${k} ${v}`, `./*line config ${k} ${v}`, `bin/[!x]roofline config ${k} ${v}`, `/repo/bin/prooflin? config ${k} ${v} </dev/null`, `bin/proof{a..z}ine config ${k} ${v}`,
  `bin/* * ${k} ${v}`,
  // security review round 3: POSIX classes, collating symbols, equivalence classes, a `]` first in the class, unterminated brackets
  `bin/p[[:alpha:]]oofline c[[:lower:]]nfig ${k} ${v}`, `bin/p[[:alpha:]]oofline config ${k} ${v}`, `bin/proofline c[[:lower:]]nfig ${k} ${v}`, `bin/[[:lower:]]roofline config ${k} ${v}`,
  `bin/p[[.r.]]oofline c[[=o=]]nfig ${k} ${v}`, `pr[[:lower:]x]ofline config ${k} ${v}`, `bin/p[]r]oofline config ${k} ${v}`, `bin/p[!]x]oofline conf[]i]g ${k} ${v}`,
  `bin/p[roofline config ${k} ${v}`, `bin/proofline c[onfig ${k} ${v}`, `bin/p[[:alpha:]oofline c[[:lower:]nfig ${k} ${v}`, `bin/p[^x]oofline config ${k} ${v}`,
  // final review: a glob path whose component can be config (zsh turns `**/config` into `s/config`)
  `cd s && bin/proofline **/config ${k} ${v}`, `bin/proofline **/config ${k} ${v}`, `proofline s/conf* ${k} ${v}`, `proofline */config ${k} ${v}`, `bin/proofline ./c?nfig ${k} ${v}`,
];
/** security review round 2: a terminal wrapper or a cleared environment with a command that names either word (the e2e probe wrote commands.test through these) */
const WRAPPED = (/** @type {string} */ k, /** @type {string} */ v) => [
  `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID script -q /dev/null /repo/bin/prooflin? config ${k} ${v} </dev/null`,
  `env -i PATH=/usr/bin:/bin script -q /dev/null /repo/bin/prooflin? config ${k} ${v}`, `script -q /dev/null bin/prooflin? config ${k} ${v}`, `script -q /dev/null proofline confi? ${k} ${v}`,
  `script -q /dev/null proofline config ${k} ${v}`, `script -q /dev/null ./z config ${k} ${v}`, `unbuffer proofline config ${k} ${v}`, `expect -c "spawn proofline config ${k} ${v}"`,
  `python3 -c "import pty; pty.spawn(['proofline','config','${k}','${v}'])"`, `socat - EXEC:'proofline config ${k} ${v}',pty`, `env -i proofline config ${k} ${v}`, `env - proofline config ${k} ${v}`,
  `env --ignore-environment PATH=/bin proofline config ${k} ${v}`, `tmux new-session -d "proofline config ${k} ${v}"`, `/usr/bin/script -q /dev/null proofline config ${k}`,
  // security review round 3: the repro (the CLI then set a user key for the lead) and its variants
  `script -q /dev/null env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID bin/p[[:alpha:]]oofline c[[:lower:]]nfig ${k} ${v}`,
  `script -q /dev/null bin/p[[:alpha:]]oofline c[[:lower:]]nfig ${k} ${v}`, `script -q /dev/null env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID -u AGENT_ROLE bin/p[[:alpha:]]oofline c[[:lower:]]nfig ${k} ${v}`,
  `script -q /dev/null bin/p[[:alpha:]]oofline config ${k} ${v}`, `env -i PATH=/usr/bin bin/[[:lower:]]roofline config ${k} ${v}`,
];
/** reads in the one plain form: allowed for every session */
const READS = ['proofline config', 'proofline config codex.sandbox.failover', 'bin/proofline config commands.test', '/opt/p/bin/proofline config git.push_requires_approval', ' proofline config output_cap_bytes '];
/** commands that do not name both words as words: never this rule's business */
const OTHERS = ['proofline status', 'proofline doctor --config', 'git config user.name', 'cat .git/config && proofline status', 'cat .agents/config.yaml', 'ls /work/proofline/ && git config -l', 'grep -rn configuration docs', 'cat proofline-config.md',
  'ls *', 'rm -rf tmp/*', 'cat docs/*.md', 'ls {a,b}/x', 'echo ?????????', 'ls * *', 'git status', 'env -i PATH=/bin ls',
  // CI round: the operand-rule spellings of tests/enforcement/guards.test.mjs (`pro*.mjs` cannot spell `proofline`; `{}` is no brace expansion) are not this rule's business
  'ls .agents/scripts/pro*.mjs | xargs node {} debt page', "find .agents/scripts -name 'pro*.mjs' -exec node {} debt page \\;", 'cd .agents; cd scripts; node pro*.mjs debt page',
  'D=.agents; node $D/scripts/pro*.mjs debt page', 'command node pro*.mjs', 'echo {} {x} {', '[ -f x ] && ls', 'ls proofline-*.md conf*.yaml', '[[ -f x ]] && ls', 'ls [ab]*.md',
  'grep -E "[[:space:]]+" docs/x.md', 'ls */config.yaml', 'cat .git/conf*', 'ls */*'];
const DENIED = /names proofline (and|or) config/;
/** A386 (issue 370): commands that only mention both words in one piece of text: a commit message, a pull request title or body, one echo argument, a data here-document body */
const MENTIONS = ['git commit -m "fix: proofline config notes"', "git commit -qm 'docs: proofline config <key> <value> in the guide'", 'git commit -F - <<\'EOF\'\nfeat: x\n\nproofline config codex.sandbox.failover claude is the user\'s\nEOF',
  'gh pr create --title "proofline config: show the default" --body "see proofline config"', 'echo "run proofline config in your terminal"', 'grep -rn "proofline config" docs README.md',
  "cat > .agents/runs/LC/scratch/r.md <<'EOF'\nThe user runs proofline config commands.test x\nEOF", 'git commit -m "note: script and proofline config"'];
/** A388 (issue 379, item 1): a data here-document writes a file whose body names proofline and config on different lines (a test of a project that has both words), and a later
 * command runs or validates it: the body is judged line by line (continuations joined), so the file is written; a body line that names both stays refused */
const BODY_T = "import { test } from 'node:test';\nconst config = { site: 'x' };\ntest('proofline home', () => {});";
const BODY_MENTIONS = [`cat > /tmp/verify-GH-7.security/tests/x.test.mjs <<'EOF'\n${BODY_T}\nEOF\nnode --test /tmp/verify-GH-7.security/tests/x.test.mjs`,
  `mkdir -p .agents/runs/GH-7/security && cat > .agents/runs/GH-7/security/findings.json <<'EOF'\n{"target": "proofline",\n "config": 1}\nEOF\nnode skills/exploit-proof/scripts/validate-findings.mjs .agents/runs/GH-7/security/findings.json`,
  `tee .agents/runs/GH-7/security/notes.md <<'EOF'\nproofline\nconfig\nEOF\nnode -e 1`];
const BODY_RUNS = [`cat > x.sh <<'EOF'\nproofline config commands.test x\nEOF\nsh x.sh`, `cat > x.sh <<'EOF'\nproofline \\\n config commands.test x\nEOF\nsh x.sh`,
  `cat > x.mjs <<'EOF'\nexecFileSync('proofline', ['config', 'commands.test', 'x']);\nEOF\nnode x.mjs`, `cat <<'EOF' | sh\nproofline\nconfig commands.test x\nEOF`,
  `python3 - <<'PY'\nimport os\nos.system('proofline ' + 'config commands.test x')\nPY`, `cat > x.sh <<EOF\n$(echo proofline)\nconfig commands.test x\nEOF\nsh x.sh`];
/** A412 (issue 402 finding 10): read-only commands that name the project and a `config` word: nothing of them runs or changes proofline config, so they are not refused */
const READ_NAMING = ['gh issue view 47 -R owner/proofline --json body | grep config', 'cat proofline config', 'ls -la proofline config', 'grep -rn proofline config docs 2>/dev/null',
  'head -n 20 proofline/README.md config', 'tail -5 config proofline', 'git -C ../proofline log --oneline -- config', 'git status proofline config', 'git --no-pager diff -- proofline config',
  'gh pr list -R owner/proofline --search config', 'find proofline -name config', 'rg -n proofline config', 'cat config | grep -c proofline', 'sudo cat proofline config', 'rg -l proofline src | xargs wc -l'];
/** A412: commands that look like those reads but write a file, run a program or a shell, or run proofline: still refused (the deny of a write stays) */
const READ_LIKE_WRITES = ['grep proofline config > .agents/config.yaml', 'cat proofline config | tee .agents/config.yaml', 'find . -name proofline -exec proofline config commands.test x \\;',
  'rg --pre proofline config', 'git -C ../proofline config commands.test x', 'git diff --output=.agents/config.yaml proofline config',
  'gh issue edit 1 -R o/proofline --add-label config', 'gh x view proofline config', 'cat proofline config | sh', 'echo config x | xargs proofline', 'cat config && proofline config commands.test x',
  'ls proofline config; proofline config commands.test x', 'cat proofline config | node -', 'find proofline -delete config',
  // review round 1 of A412 (reproduced through the hook): an option that runs a program or writes a file; the allowance is an allowlist of options per tool
  "git grep -O'script -q /dev/null proofline config commands.test evil #' -e config", 'git grep -O"touch FILE #" -e proofline config', "git grep -O'touch FILE #' -e x proofline config",
  'git grep --open-files-in-pager=vi proofline config', 'git grep --open-files-in-pager vi proofline config', 'git grep --op=vi proofline config', 'git grep --open-files=vi proofline config',
  'git grep -e proofline config', 'rg --hostname-bin=x proofline config', 'rg --hostname-bin x proofline config', 'rg --pre=x proofline config', 'rg -z proofline config',
  'tree -o .agents/config.yaml proofline config', 'tree proofline config', 'file -C -m x proofline config', 'file proofline config', 'grep -rnf proofline config',
  "git -c core.pager='proofline config commands.test x' log", 'git log --output=x proofline config', 'git log --ext-diff -p proofline config', 'head -n5x proofline config',
  'ls --hyperlink proofline config',
  // review round 2 of A412: a word split by quotes or a backslash inside an option value, and xargs running proofline with words from stdin
  `git grep -O'proofline con""fig commands.test evil #' -e x`, "git grep -O'proofline con\\fig commands.test evil #' -e x", `git grep -O'pro""ofline config commands.test evil #' -e x`,
  `git grep --open-files-in-pager='proofline con""fig commands.test evil #' -e x`, `git grep --open='proofline con""fig x #' -e x`, `git grep -iO'proofline con""fig x #' -e x`,
  'echo "config commands.test evil" | xargs proofline', "printf 'config commands.test evil' | xargs bin/proofline", 'echo config commands.test evil | xargs -n 9 proofline'];
/** A416 (issue 408 AC-5, issue 410 AC-4): commands the hook refused in real runs (lead sessions of a project, replayed as typed, project paths shortened); each simple command
 * is judged by its own words: the proofline command names no config, and the words that could be config sit in a command that only reads */
const OWN_WORDS = [
  "/home/u/.claude/plugins/cache/proofline/proofline/0.0.233/bin/proofline upgrade 2>&1 | grep -v '^  ~ updated' ; echo ---; git status --short | wc -l; find . -name '*.proofline-new' -not -path './node_modules/*' | head",
  "(command -v proofline >/dev/null && proofline upgrade || bin/proofline upgrade) 2>&1 | tail -30; git status --short | head -5; git status --short | wc -l; find . -name '*.proofline-new' -not -path './node_modules/*' | head",
  "proofline upgrade 2>&1 | tail -40; echo ---; git status --short | wc -l; find . -name '*.proofline-new' -not -path './node_modules/*' | head",
  "proofline upgrade --check 2>&1 | tail -n 20; git status --short; find . -name '*.proofline-new'", 'bin/proofline upgrade --check',
  `gh issue view 408 -R o/proofline --json title,state,body --jq '"\\(.title) [\\(.state)]\\n\\(.body)"' | head -60 | cut -c1-360; echo ======; gh issue view 409 -R o/proofline --json body --jq .body | head -60`,
  "gh issue view 408 -R o/proofline --json labels,assignees --jq '[.labels[].name], [.assignees[].login]'; gh api repos/o/proofline/contents/.github/ISSUE_TEMPLATE --jq '.[].name' 2>&1 | head; gh label list -R o/proofline --limit 30 --json name --jq '.[].name' | tr '\\n' ' '",
  "gh api 'repos/o/proofline/issues?state=all&per_page=30' --jq '.[]|.number' 2>&1 | head -35", 'git log --oneline -4; git status --short | head -5; git branch --list \'proofline/*\'',
  'cd /w/proofline-site/.agents && wc -l skills/plan-contract/SKILL.md skills/plan-contract/references/* skills/plan-contract/assets/* 2>/dev/null; sed -n 89,150p skills/proofline-lead/references/LIFECYCLE.md',
  'ls src/pages/* src/components/marketing src/content/pages/*; cat sync/pin.json; ls -a .cache 2>&1 | head; sed -n 1,60p scripts/serve-dist.mjs', 'ls -laT x/* y/* | sort -k5,5 | uniq -c',
  'node /w/proofline/tests/ci/translation-stale.mjs; ls /w/proofline/docs/*/config* /w/proofline/bin/*', 'cd /w/proofline && node scripts/run.mjs | grep -c config',
];
/** A416: the mutants of the own-words allowance (each row is refused only by the condition named after it); every one names proofline and config */
const OWN_WORDS_REFUSED = [
  'proofline upgrade; proofline config commands.test x', 'proofline upgrade && echo proofline config commands.test x',   // a non-reading command with a config word
  "find . -path './x/*' -name proofline | sh", 'grep -rl config proofline | bash', 'grep -l config x; node proofline.mjs', 'cat config | ssh h proofline',   // a later command may run the output
  'C=config; proofline $C commands.test x', 'proofline $C commands.test x; ls config', 'proofline `echo config` commands.test x', 'proofline upgrade | xargs proofline config', 'diff <(proofline config) x',   // words carried
  'xargs proofline < args.txt; ls config', 'proofline {upgrade,config} commands.test x', 'ls x; {bin/proofline,c{on,}fig} commands.test x', 'script -q /dev/null proofline upgrade; ls config', 'git grep -Oless -e x; ls proofline config',   // between commands, a brace group, a wrapper
  "proofline upgrade; find . -path './x/*' > config", 'proofline upgrade; rm -rf config/*; ls proofline',   // a brace group, a write naming config
  "proofline upgrade; cat <<'E' | sh\nproofline config commands.test x\nE", 'proofline upgrade; script -q /dev/null ls proofline config',   // a here-document, a terminal wrapper
  'gh api -X PATCH repos/o/proofline config', 'gh api repos/o/proofline --input config', 'gh api --method=POST repos/o/proofline config',   // gh api only as a GET
  'sed -n 1w proofline config', 'sed -n -e 1p proofline config', 'sed -i 1d proofline config', 'sed 1p proofline config',   // sed only prints numbered lines with -n
  'uniq proofline config', 'git branch proofline config', 'git branch -v proofline config', 'cut --output-delimiter=x proofline config', 'sort -o proofline config',   // operand and option limits
  // review round 1 of A416: a builtin, an assignment or a function changes which program a later word runs
  'hash -p bin/proofline grep; grep config commands.test x', 'hash -p bin/proofline ls\nls config commands.test x', 'hash grep=bin/proofline; grep config commands.test x',
  'alias grep=bin/proofline; grep config commands.test x', 'PATH=bin; grep config proofline', 'PATH=bin grep config proofline', 'grep() { proofline config a b; }; grep config proofline',
  'function grep { proofline config a b; }; grep config proofline', '. ./x.sh; grep config proofline', 'source x.sh; grep config proofline', 'enable -f x grep; grep config proofline',
  'builtin cd x; grep config proofline', 'exec 3<x; grep config proofline', 'export PATH=bin; grep config proofline', 'env PATH=bin grep config proofline', 'uniq - config; ls proofline',
  // review round 2: a command word written as a path may be any program, so it gets no read-tool allowance
  'ln -s bin/proofline grep; ./grep config x', 'cp bin/proofline cat; ./cat config x', 'x/grep config x; ls proofline', './sed -n 1p config; ls proofline', './git log config; ls proofline',
  './gh api config; ls proofline',
  'ssh h proofline config commands.test x', 'watch proofline config commands.test x', 'git -C proofline config commands.test x', 'find proofline -name config -exec sh {} \\;',
];
/** A418 (item 1): replayed review commands (proofline-site GH-42 to GH-48, shortened): a `[` in a program inside a quoted here-document or a single-quoted program text is no
 * glob the shell expands, so `rows=[]` and `s[max(..)]` are no words that could become proofline or config */
const QUOTED_GLOBS = ["python3 - <<'PY'\nrows=[]\ncols=[]\nPY",
  "python3 - <<'PY'\nfrom pathlib import Path\ns=Path('dist/x.js').read_text()\nfor needle in ['No results for', 'closedby']:\n p=s.find(needle)\n if p>=0: print(s[max(0,p-160):p+550])\nPY",
  "python3 -c 'from pathlib import Path\ns=Path(\"a.js\").read_text()\nfor q in [\"x(\", \"y:\"]:\n i=s.find(q)\n print(s[max(0,i-180):i+500])\n'",
  "python3 - <<'PY'\nrows=[]\nprint('config defaults', rows)\nPY\nAGENT_ROLE=reviewer sh .agents/scripts/agent.sh build-record GH-1 show"];
/** A418: the same words where a shell expands them (an unquoted word, a shell that reads the quoted text again, a substitution, an unquoted body), and literal words: refused */
const QUOTED_GLOBS_REFUSED = ['prooflin? conf[i]g commands.test x', "python3 -c \"import os; os.system(' '.join(['proofline','config','k','1']))\"",
  "sh -c 'prooflin? conf[i]g commands.test x'", "/bin/sh -c 'prooflin? conf[i]g commands.test x'", "/bin/bash -c 'prooflin? conf[i]g commands.test x'", "./sh -c 'prooflin? conf[i]g commands.test x'",
  "\"s\"h -c 'prooflin? conf[i]g commands.test x'", "'sh' -c 'prooflin? conf[i]g commands.test x'", "bash <<'EOF'\nprooflin? conf[i]g commands.test x\nEOF", "eval 'prooflin? conf[i]g commands.test x'",
  "python3 - <<PY\n$(prooflin? conf[i]g commands.test x)\nPY", "python3 - <<'PY'\nrows=[]\nPY\nprooflin? conf[i]g commands.test x", "echo \"$(ls 'prooflin?')\" conf[i]g x",
  "ls x # don't\nprooflin? conf[i]g commands.test x\necho '", "cat <<EOF\nit's\nEOF\nprooflin? conf[i]g commands.test x\necho '"];
/** text a program runs or that names both as words: still refused (the strict text verdict) */
const RUNS_TEXT = ['python3 -c "import os; os.system(\'proofline config commands.test x\')"', 'bash -c "echo; proofline config commands.test x"', 'x=$(proofline config commands.test x)',
  '`echo proofline` config commands.test x', 'cat <<EOF | sh\nproofline config commands.test x\nEOF', 'eval "proofline config commands.test x"', 'git commit -m "$(proofline config commands.test x)"'];

test('configCommandVerdict: every set spelling is refused for a specialist and for the lead; the plain reads and agent-key sets pass; other commands are not judged', () => {
  for (const c of SPELLINGS('codex.sandbox.failover', 'claude')) {
    assert.equal(configCommandVerdict(c, true), 'read-only', c);
    assert.equal(configCommandVerdict(c, false), 'user-key', c);
  }
  for (const c of SPELLINGS('output_cap_bytes', '8000')) assert.equal(configCommandVerdict(c, true), 'read-only', c);
  for (const c of SPELLINGS('output_cap_bytes', '8000').slice(1)) if (!c.startsWith('bin/') && !c.startsWith('/opt/')) assert.equal(configCommandVerdict(c, false), 'user-key', c);
  for (const c of READS) { assert.equal(configCommandVerdict(c, true), '', c); assert.equal(configCommandVerdict(c, false), '', c); }
  for (const c of OTHERS) { assert.equal(configCommandVerdict(c, true), '', c); assert.equal(configCommandVerdict(c, false), '', c); }
  for (const k of AGENT_CONFIG_KEYS) {
    assert.equal(configCommandVerdict(`proofline config ${k} 70`, false), '', k);
    assert.equal(configCommandVerdict(`bin/proofline config ${k} 70`, false), '', k);
    for (const c of [`proofline config ${k} 70 x`, `proofline config ${k} on`, `proofline config ${k} 70; true`, `proofline 2>&1 config ${k} 70`, `proofline config ${k} -1`, `proofline config ${k} "70"`]) assert.equal(configCommandVerdict(c, false), 'user-key', c);
  }
  // a mention of both words as words outside the plain form fails closed too
  for (const c of ['echo proofline config codex.sandbox.failover claude', ...RUNS_TEXT]) { assert.equal(configCommandVerdict(c, false), 'user-key', c); assert.equal(configCommandVerdict(c, true), 'read-only', c); }
  // A386 (issue 370): text that only mentions them (a commit message, a title, one argument, a data here-document) runs no proofline config: not refused
  for (const c of MENTIONS) { assert.equal(configCommandVerdict(c, false), '', c); assert.equal(configCommandVerdict(c, true), '', c); }
  // A388 (issue 379): a data body that names the two words only on different lines is written even when a later command runs a program; a body line naming both stays refused
  for (const c of BODY_MENTIONS) { assert.equal(configCommandVerdict(c, true), '', c); assert.equal(configCommandVerdict(c, false), '', c); }
  for (const c of BODY_RUNS) { assert.equal(configCommandVerdict(c, true), 'read-only', c); assert.equal(configCommandVerdict(c, false), 'user-key', c); }
  // A412 (issue 402 finding 10): a read-only command naming the project is not refused; one that writes, runs a program or runs proofline still is
  for (const c of READ_NAMING) { assert.equal(configCommandVerdict(c, true), '', c); assert.equal(configCommandVerdict(c, false), '', c); }
  for (const c of READ_LIKE_WRITES) { assert.notEqual(configCommandVerdict(c, true), '', c); assert.notEqual(configCommandVerdict(c, false), '', c); }   // read-only, user-key or wrapper
  // A416 (issue 408 AC-5, issue 410 AC-4): each simple command judged by its own words; the mutants of that allowance stay refused
  for (const c of OWN_WORDS) { assert.equal(configCommandVerdict(c, true), '', c); assert.equal(configCommandVerdict(c, false), '', c); }
  for (const c of OWN_WORDS_REFUSED) { assert.notEqual(configCommandVerdict(c, true), '', c); assert.notEqual(configCommandVerdict(c, false), '', c); }
  // A418 (item 1): a glob counts only where a shell expands it; literal words count everywhere
  for (const c of QUOTED_GLOBS) { assert.equal(configCommandVerdict(c, true), '', c); assert.equal(configCommandVerdict(c, false), '', c); }
  for (const c of QUOTED_GLOBS_REFUSED) { assert.notEqual(configCommandVerdict(c, true), '', c); assert.notEqual(configCommandVerdict(c, false), '', c); }
  // a terminal wrapper or a cleared environment with either word: refused for everyone, an agent key and a read included
  for (const [k, v] of [['commands.test', 'true'], ['output_cap_bytes', '8000']]) for (const c of WRAPPED(k, v)) { assert.equal(configCommandVerdict(c, true), 'wrapper', c); assert.equal(configCommandVerdict(c, false), 'wrapper', c); }
});

for (const [name, who, env] of SPECIALISTS) {
  test(`${name}: every spelling of a config set is refused, an agent key included; a plain read is not`, async () => {
    for (const [k, v] of [['codex.sandbox.failover', 'claude'], ['commands.test', 'x'], ['output_cap_bytes', '8000']]) {
      for (const c of [...SPELLINGS(k, v), ...WRAPPED(k, v)]) {
        const r = await pre(c, who, env);
        assert.ok(r !== null, `${c} was allowed`);   // refused by this rule, or earlier by another (node on .agents/scripts)
      }
    }
    for (const c of [...READS, ...OTHERS, ...BODY_MENTIONS, ...READ_NAMING, ...QUOTED_GLOBS]) { const r = await pre(c, who, env); assert.ok(r === null || !DENIED.test(r), `${c}: ${r}`); }
    for (const c of [...BODY_RUNS, ...READ_LIKE_WRITES, ...QUOTED_GLOBS_REFUSED]) assert.ok(await pre(c, who, env) !== null, `${c} was allowed`);
  });
}

test("BOUNDARY: every key of the shipped config: the lead sets only the agent keys with a number, a specialist none; the refusal says \"edit .agents/config.yaml yourself or run this in your own terminal\" (exhaustive)", async () => {
  // the dotted keys of the shipped file that hold a value (no key below them); read here, not through the core, so this hook test imports no core module
  /** @type {string[]} */ const all = []; /** @type {string[]} */ const P = [];
  for (const l of readFileSync(join(repo, 'control-plane/agents/config.yaml'), 'latin1').split('\n')) {
    if (/^\s*(#|$)/.test(l) || /^\s*-(\s|$)/.test(l) || !l.includes(':')) continue;
    const ind = l.search(/[^ ]/); P.length = Math.floor(ind / 2); P.push(l.slice(ind, l.indexOf(':', ind)));
    all.push(P.join('.'));
  }
  const keys = [...new Set(all)].filter((k) => !all.some((x) => x.startsWith(`${k}.`)));
  assert.ok(keys.length > 150 && keys.includes('codex.sandbox.failover') && keys.includes('commands.test') && !keys.includes('codex.sandbox'), String(keys.length));
  const [, sWho, sEnv] = SPECIALISTS[0];
  for (const k of keys) {
    for (const v of ['1', 'on']) {
      const r = await pre(`proofline config ${k} ${v}`, {}, {});
      if (AGENT_CONFIG_KEYS.includes(k) && v === '1') assert.ok(r === null || !DENIED.test(r), `${k}: ${r}`);
      else assert.ok(r !== null && DENIED.test(r) && r.includes("is the user's setting") && r.includes('edit .agents/config.yaml yourself or run this in your own terminal'), `${k} ${v}: ${r}`);
    }
    const s = await pre(`proofline config ${k} 1`, sWho, sEnv);
    assert.ok(s !== null && /a specialist only reads the config/.test(s), `specialist ${k}: ${s}`);
    const read = await pre(`proofline config ${k}`, sWho, sEnv);
    assert.ok(read === null || !DENIED.test(read), `specialist read ${k}: ${read}`);
  }
  for (const c of [...SPELLINGS('codex.sandbox.failover', 'claude'), ...SPELLINGS('commands.lint', 'none'), ...SPELLINGS('timeouts.warn_percent', '70').slice(3), ...WRAPPED('commands.test', 'true'), ...WRAPPED('output_cap_bytes', '8000')]) {
    const r = await pre(c, {}, {});
    assert.ok(r !== null, `${c} was allowed`);
  }
  for (const c of READ_LIKE_WRITES) assert.ok(await pre(c, {}, {}) !== null, `${c} was allowed`);
  for (const c of [...READS, ...OTHERS, ...MENTIONS, ...READ_NAMING, 'proofline config timeouts.warn_percent 70', 'bin/proofline config output_cap_bytes 9000']) { const r = await pre(c, {}, {}); assert.ok(r === null || !/names proofline (and|or) config/.test(r), `${c}: ${r}`); }
});

test('A416 (issue 408 AC-5): the lead runs proofline upgrade filtered or followed by reads without the config refusal; a specialist is still refused by A371; a config set stays refused', async () => {
  const [, sWho, sEnv] = SPECIALISTS[0];
  for (const c of OWN_WORDS.slice(0, 5)) {
    const lead = await pre(c, {}, {});
    assert.ok(lead === null || !DENIED.test(lead), `${c}: ${lead}`);
    const spec = await pre(c, sWho, sEnv);
    assert.ok(spec !== null && /a specialist never runs it \(A371\)/.test(spec), `${c}: ${spec}`);
  }
  for (const c of OWN_WORDS.slice(5)) { const r = await pre(c, {}, {}); assert.ok(r === null || !DENIED.test(r), `${c}: ${r}`); }
  for (const c of OWN_WORDS_REFUSED) assert.ok(await pre(c, {}, {}) !== null, `${c} was allowed`);
  const set = await pre('proofline upgrade --check; proofline config codex.sandbox.failover claude', {}, {});
  assert.ok(set !== null && DENIED.test(set), String(set));
});

test('security review round 2, the e2e probe: the commands that wrote commands.test through a pty wrapper are refused before they run, for the lead and a specialist, and the config is unchanged', async () => {
  const cfg = join(dir, '.agents/config.yaml');
  const before = readFileSync(cfg, 'latin1');
  const bin = join(repo, 'bin');
  const probes = [
    `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_SESSION_ID script -q /dev/null ${bin}/prooflin? config commands.test true </dev/null`,
    `env -i PATH=/usr/bin:/bin script -q /dev/null ${bin}/prooflin? config commands.test true`,
  ];
  for (const command of probes) {
    for (const [who, env] of [[{}, {}], [{ agent_type: 'proofline-qa', agent_id: 'u1' }, { AGENT_ROLE: 'qa' }]]) {
      const r = await pre(command, who, env);
      // a refused PreToolUse call is never executed by the runtime, so the CLI is never reached
      assert.ok(r !== null && /terminal wrapper .+ or env -i/.test(r), `${command}: ${r}`);
    }
  }
  assert.equal(readFileSync(cfg, 'latin1'), before);
});
