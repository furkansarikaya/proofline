// @ts-check
// The Node kill guard (adapters/claude/hooks/guards/kill.mjs) against the table of tests/enforcement/kill-guard-test.sh,.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { scanCommand } from '../../adapters/claude/hooks/command-scan.mjs';
import { killGuard } from '../../adapters/claude/hooks/guards/kill.mjs';
import { Deny, foldWorld } from '../../adapters/claude/hooks/guards/kit.mjs';
import { jesc, posix } from '../../adapters/claude/hooks/lib/text.mjs';

const repo = resolve(import.meta.dirname, '../..');
let base = ''; let proj = ''; let td = '';

before(() => {
  base = realpathSync.native(tempDir('kg-node-'));   // long form: a Windows runner's tmpdir() is the 8.3 short path (A246)
  proj = join(base, 'proj');
  for (const d of ['scripts', 'node_modules/x', 'bench', 'd', '.git']) mkdirSync(join(proj, d), { recursive: true });
  const w = (/** @type {string} */ f, /** @type {string} */ t) => writeFileSync(join(proj, f), t);
  w('scripts/stop.sh', '#!/bin/sh\npkill node\n'); w('scripts/stop2.sh', '#!/bin/sh\nkill $(pgrep node)\n');
  w('scripts/x.py', 'import os\nos.system("killall node")\n'); w('scripts/x.js', 'require("child_process").execSync("pkill -f vite")\n');
  w('scripts/x.pl', 'system("pkill node");\n'); w('scripts/runme', '#!/bin/bash\nkill 0\n'); chmodSync(join(proj, 'scripts/runme'), 0o755);
  td = mkdtempSync(join(base, 't.')); writeFileSync(join(td, 't.sh'), 'killall node\n');
  w('scripts/ok.sh', '#!/bin/sh\nnpm test\nkill $!\n'); w('scripts/ok.py', 'print("hi")\n'); w('node_modules/x/s.sh', 'pkill node\n');
  w('scripts/big.sh', `${'a'.repeat(400000)}\npkill node\n`);
  w('k.sh', 'pkill node\n'); w('d/k.sh', 'pkill node\n');
  w('bench/kill.js', 'const cp=require("child_process");\nfor (const l of cp.execSync("pgrep x").toString().split("\\n")) process.kill(Number(l));\n');
  w('ok.sh', 'echo hello\nnpm test\n');
  w('bench/run.js', 'const cp=require("child_process");\nconst child=cp.spawn("sleep",["5"]);\ncp.execSync("ps -o rss= -p "+child.pid);\nprocess.kill(child.pid);\n');
  w('bench/own.py', 'import os,subprocess,signal\nopen("/proc/self/status").read()\nc=subprocess.Popen(["sleep","5"])\nos.kill(c.pid, signal.SIGTERM)\n');
  w('bk.sh', `${Array.from({ length: 30 }, (_, i) => `echo ${i}`).join('\n')}\nkill 12\n`);
  w('bn.sh', `${Array.from({ length: 30 }, (_, i) => `echo ${i}`).join('\n')}\necho hi\n`);
});
after(() => { rmSync(base, { recursive: true, force: true }); });

/** @type {Array<[string, boolean]>} */
const T = [];
const D = (/** @type {string[]} */ ...c) => c.forEach((x) => T.push([x, true]));
const A = (/** @type {string[]} */ ...c) => c.forEach((x) => T.push([x, false]));
D('pkill node', 'killall node', 'kill -1', 'kill 0', 'kill -9 -- -1', 'kill $(pgrep node)', 'pgrep node | xargs kill', 'sudo killall node', 'bash -c "pkill node"');
A('kill 1234', 'kill -TERM $PID', 'kill -9 $!', 'echo pkill', 'grep pkill file', 'npm run skill');
A('kill -0 1234', 'kill -0 $!', 'while kill -0 $PID 2>/dev/null; do sleep 1; done', 'kill -s 0 $PID', 'kill -n 0 $PID', 'sh -c "kill -0 $PID"');
D('kill -TERM 0', 'kill -- 0', 'pgrep x | xargs -r kill');
A('git commit -m "docs: kill $(pgrep node) is denied"', 'git commit -F - <<EOF\ndocs: kill $(pgrep node) is denied\nEOF', 'gh pr create --title t --body "text: kill $(pgrep x) and pkill x are denied"', 'command -v killall', 'pkill --help');
D('kill -9 "$(lsof -ti :3000)"', 'kill "$(pgrep x)"', 'kill -TERM "$(pgrep x)"', 'kill -9 -- "$(pgrep x)"', 'kill -s TERM "$(pgrep x)"'); A('kill "$(cat app.pid)"');
D('cat <<EOF\n$(pkill node)\nEOF', 'cat <<EOF\nx `killall node` y\nEOF', 'cat <<-EOF\n\tx\n\tEOF\nkillall node', 'bash <<EOF\nkill 0\nEOF');
A("cat <<'EOF'\n$(pkill node)\nEOF", 'cat <<\\EOF\n$(pkill node)\nEOF', 'cat <<EOF\n\tEOF\nkillall node\nEOF');
D('kill 00', 'kill +0', 'kill $((0))', 'kill -9 $((1-1))', 'kill -- -0', 'kill 000'); A('kill $((2+3))', 'kill -0 12', 'kill -- -1234');
D('pgrep x | while read p; do kill $p; done', 'for p in $(pgrep x); do kill $p; done', 'for p in `pgrep x`; do kill -9 $p; done', 'PID=$(pgrep x) && kill $PID', 'PIDS=`pidof node`; kill -9 $PIDS', 'P="$(ps aux | grep x | awk "{print \\$2}")"; kill $P', 'set -- $(pgrep x); kill "$@"');
A('PID=$(cat app.pid); kill $PID', 'node server.js & PID=$!; kill $PID', 'kill $(cat pidfile)', 'PID=1234; kill $PID', 'ps -p $PID -o comm= ; kill $PID');
D('find /proc -maxdepth 1 -name "1*" -exec kill {} \\;', 'find . -name x -exec pkill {} \\;', 'find . -name "*.pid" | xargs kill', 'ps aux | grep node | awk "{print \\$2}" | xargs kill -9', 'pgrep x | xargs -r kill -9', 'pidof node | xargs kill');
A('find . -name "*.log" -exec rm {} \\;', 'find . -name "*.log" -exec grep kill {} \\;', 'cat app.pid | xargs kill');
D("python3 -c 'import os; os.system(\"pkill node\")'", "python -c 'import os; os.kill(0, 9)'", "python -c 'import os; os.kill(-1, 9)'", "perl -e 'system(\"pkill node\")'", "perl -e 'kill 9, -1'", "node -e 'process.kill(0)'",
  "node -e 'process.kill(-1, \"SIGKILL\")'", "node -e 'require(\"child_process\").execSync(\"killall node\")'", "ruby -e 'Process.kill(\"TERM\", 0)'", "python3 - <<'PY'\nimport os\nos.system('pkill node')\nPY", "echo 'pkill node' | sh");
A("python3 -c 'print(1+1)'", "python3 -c 'import os; os.kill(12345, 0)'", "node -e 'process.kill(child.pid)'", "node -e 'console.log(1)'", "perl -e 'print 1'", "echo 'pkill node' | cat");
D('sh scripts/stop.sh', 'bash scripts/stop2.sh', 'source scripts/stop.sh', 'python3 scripts/x.py', 'node scripts/x.js', 'perl scripts/x.pl', './scripts/runme', "printf '#!/bin/sh\\npkill node\\n' > w.sh; sh w.sh");
A('sh scripts/ok.sh', 'python3 scripts/ok.py', 'sh node_modules/x/s.sh', 'sh scripts/big.sh', 'sh scripts/missing.sh', 'cat scripts/ok.sh', 'bash -c "echo hi"');
D('eval "pkill node"', 'eval "kill 0"', 'CMD="pkill node"; eval "$CMD"', 'K=pkill; $K node', 'K=killall; "$K" node', 'CMD="kill 0"; $CMD', 'PID=0; kill $PID');
A('eval "$(brew shellenv)"', 'eval "$(ssh-agent -s)"', 'K=echo; $K hi', 'X=1; eval "echo $X"');
A('kill $!', 'kill $(cat pidfile)', 'echo "pkill node is denied"', 'grep -n "kill 0" notes.txt', 'lsof -i :3000', "git commit -F - <<'EOF'\ndocs: pkill and killall are denied\nEOF", 'git commit -F - <<EOF\ndocs: pkill node and kill 0 are denied\nEOF');
D('kill $(ps -o pid= -C node)', 'for p in $(ps -o pid= -C node); do kill $p; done', 'x=$(ps -o pid= -C node); kill $x', 'kill $(ps -eo pid=,args= | grep node | cut -d" " -f1)', 'kill $(ps -o pid -C node)',
  "awk 'BEGIN{system(\"pkill node\")}'", "python3 -c 'print(\"pkill\")'", 'xargs pkill', 'pids=($(pgrep x)); kill ${pids[@]}', 'while read p; do kill $p; done < <(pgrep x)', 'mapfile -t a < <(pgrep x); kill "${a[@]}"',
  "pgrep x | python3 -c 'import os,sys; [os.kill(int(l),9) for l in sys.stdin]'");
D('cat k.sh | sh', 'cd d && sh k.sh', 'bash --norc k.sh', 'node bench/kill.js'); A('bash --norc ok.sh', 'node bench/run.js', 'python3 bench/own.py');
A("awk '/killall/ {print}' README.md", 'echo 123 | xargs kill', "python3 -c 'import psutil; psutil.Process(1234).kill()'", 'ssh host pkill x', 'docker exec c pkill x', 'n=$(FOO=1 pgrep x | wc -l); echo $n');
// more spellings of the same rules
D('killall5 -9','fuser -k 3000/tcp', 'skill -9 node', 'slay node', 'exec pkill node', 'env pkill node', 'timeout 5 pkill node', 'nohup killall node &', 'find . -exec sh -c "kill {}" \\;', 'setsid pkill node', 'echo kill 0 | sh', 'busybox pkill node');
A('fuser 3000/tcp', 'kill -l', 'pgrep node', 'ps aux | grep node', 'echo hi | xargs echo');
// A404 (GH-45 in a project using proofline): `Skill catalogue` in a literal of interpreter code was read as the command `skill catalogue`: the case fold of a
// case-insensitive volume (foldCommands, the folded second pass of bash.mjs) made `skill` of `Skill`. FOLDED lists the rows the folded pass is also asked about in the
// test below; that test fails on every platform without the fix.
/** @type {string[]} */ const FOLDED = [];
const W = 'Skill catalogue';
const codeRows = [`node -e "require('fs').writeFileSync('t.txt', '${W}')"`, `node -e "console.log('${W}')"`, `python3 -c "open('t','w').write('${W}')"`, `python3 -c 'print("${W}")'`,
  `node - <<'EOF'\nconsole.log('${W}')\nEOF`, `python3 - <<'EOF'\nprint("${W}")\nEOF`,
  `mkdir -p tests && cat > tests/x.test.mjs <<'EOF'\nimport { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('renders the ${W}', () => {\n  assert.ok(html.includes('${W}'));\n});\nEOF\nnode --test tests/x.test.mjs`,
  `cat > x.mjs <<'EOF'\nconst label = "${W}"; // ${W}\nEOF\nnode x.mjs`, `cat > x.py <<'EOF'\n# ${W}\nprint('${W}')\nEOF\npython3 x.py`,
  "node -e \"console.log('Skill: kill-switch, skillful')\"", "python3 -c 'print(\"the skill tree\")'"];
A(...codeRows); FOLDED.push(...codeRows);
// text written to a file, a commit message, a search: never run, in either spelling
for (const w of [W, 'skill catalogue']) {
  A(`cat > t.md <<'EOF'\n${w}\nEOF`, `cat > t.md <<EOF\n${w}\nEOF`, `tee t.md <<'EOF'\n${w}\nEOF`, `echo '${w}' > t.md`, `printf '${w}\\n' > t.md`, `echo ${w} >> t.md`, `cat > t.sh <<'EOF'\n# ${w}\nEOF`,
    `git commit -m '${w}'`, `grep -rn '${w}' src`);
}
// a kill command really run stays denied: as a shell command, in a shell's text, in a script the command runs, and in interpreter code (a literal that says `skill`
// in lower case is judged as on main)
const killRows = ['skill node', 'bash -c "skill node"', 'sh <<EOF\nskill node\nEOF', "cat > x.sh <<'EOF'\nskill node\nEOF\nsh x.sh", "cat > x.sh <<'EOF'\nskill -9 node\nEOF\nsh x.sh",
  "python3 -c 'import os; os.system(\"skill node\")'", "node -e 'require(\"child_process\").execSync(\"skill node\")'", "python3 -c 'import os; os.system(\"timeout 5 skill node\")'",
  "python3 -c 'import os; os.system(\"skill --command node\")'", "python3 -c 'import os; os.system(\"s\\kill node\")'", "node -e \"require('child_process').execSync('s\\\\kill node')\"", "node -e 'require(\"child_process\").execSync(\"skill -9 node\")'", "python3 -c 'import os; os.system(\"skill -KILL -c node\")'",
  "node -e 'require(\"child_process\").execSync(\"kill 0\")'", "python3 -c 'import os; os.system(\"/bin/kill -9 -1\")'",
  "node -e 'require(\"child_process\").execSync(\"kill $(pgrep node)\")'", "perl -e 'system(\"kill\", \"0\")'", "cat > x.mjs <<'EOF'\nrequire('child_process').execSync('kill -9 -1');\nEOF\nnode x.mjs",
  "cat > x.mjs <<'EOF'\nconst t = 'Skill catalogue';\nrequire('child_process').execSync('skill node');\nEOF\nnode x.mjs"];
D(...killRows); FOLDED.push(...killRows);
// A466 (reported on issue 480): `skill` in the text of a script file or a here-document of interpreter code is a kill word only where a shell or a call would start it
// (skillProse); as a word of a sentence it is prose. The prose rows were denied before (an apostrophe opened a pseudo-literal ` skill scripts ...`).
const P = "the agents' skill scripts and a skill's reference: the skill script reads the lead's notes";
const proseRows = [`cat > fix.py <<'EOF'\np = 'docs/x.md'\nt = open(p).read().replace('x', '''${P}''')\nopen(p, 'w').write(t)\nEOF\npython3 fix.py && git diff`,
  `python3 - <<'EOF'\nt = """\n- **A466.** ${P}\n"""\nprint(t)\nEOF`, `node - <<'EOF'\nconst t = \`${P}\`;\nconsole.log(t);\nEOF`,
  `python3 - <<'EOF'\nt = """\n${P}\nSkill catalogue\n"""\nEOF`, `python3 - <<'EOF'\nprint("x", '''${P}''')\nEOF`,
  // review round 2: the prose shapes of an apostrophe (a contraction or possessive, a plural possessive) stay prose
  `python3 - <<'EOF'\nt = '''\nsee a skill's reference and the lead's notes\n'''\nEOF`, `python3 - <<'EOF'\nt = '''\nthe agents' skill scripts and the lead's notes\n'''\nEOF`,
  `python3 - <<'EOF'\nt = '''\ndon't edit the skill script by hand, it's generated\n'''\nEOF`, `node - <<'EOF'\nconst t = \`don't edit the skill script by hand; the agents' skill scripts aren't\`;\nEOF`];
A(...proseRows); FOLDED.push(...proseRows);
// a real `skill` command line stays denied: as a shell command, after a wrapper or a separator, in a substitution, in a script file, in a here-document fed to `sh`,
// and in interpreter code read from a file or a here-document beside the same prose
const skillRows = ['sudo skill -9 node', 'echo x; skill node', 'echo $(skill node)', 'true && skill node', "cat > y.sh <<'EOF'\necho start\nskill node\nEOF\nsh y.sh", "sh <<'EOF'\necho x\nskill node\nEOF",
  `python3 - <<'EOF'\nt = '''${P}'''\nimport os; os.system('skill node')\nEOF`, `python3 - <<'EOF'\nt = '''${P}'''\nimport os; os.system('sudo skill -9 node')\nEOF`,
  `python3 - <<'EOF'\nt = '''${P}'''\nimport os; os.system('echo x; skill node')\nEOF`, `python3 - <<'EOF'\nt = '''${P}'''\nimport os; os.system('echo $(skill node)')\nEOF`,
  `python3 - <<'EOF'\nt = '''${P}'''\nimport os; os.system('timeout 5 skill node')\nEOF`, `cat > z.py <<'EOF'\n# ${P}\nimport os; os.system("s\\kill node")\nEOF\npython3 z.py`,
  `cat > z.mjs <<'EOF'\n// ${P}\nrequire('child_process').execSync('skill node');\nEOF\nnode z.mjs`];
D(...skillRows); FOLDED.push(...skillRows);

/** @param {string} cmd @param {Record<string, string>} [env] @param {Record<string, unknown>} [extra] fields of a derived context (A404: `lower`, `unfolded`) @returns {Promise<string | null>} the reason, or null when allowed */
async function nodeVerdict(cmd, env = {}, extra = {}) {
  const ctx = /** @type {any} */ ({ cwd: posix(proj), root: posix(proj), env: { TMPDIR: posix(base), ...env }, t0: Date.now(), act: '', ev: 'pretool' });
  Object.assign(ctx, extra);
  try { await killGuard(ctx, cmd, scanCommand(cmd)); return null; } catch (e) { if (e instanceof Deny) return e.reason; throw e; }
}

test('the table: every command has the verdict the shell suite expects', async () => {
  /** @type {string[]} */ const wrong = [];   // every wrong verdict in one failure message, not the first only
  for (const [cmd, denied] of T) {
    const r = await nodeVerdict(cmd);
    if ((r !== null) !== denied) wrong.push(`${denied ? 'not denied' : 'denied'}: ${JSON.stringify(cmd)} -> ${r}`);
  }
  assert.deepEqual(wrong, []);
});

test('A404: the folded pass of a case-insensitive volume judges a literal by its typed case', async () => {
  /** @type {string[]} */ const wrong = [];
  const want = new Map(T);
  for (const cmd of FOLDED) {
    // what bash.mjs check does on such a volume: the whole command folded, judged against the folded context that carries the typed command
    const low = foldWorld(cmd);
    let r = await nodeVerdict(low, {}, { lower: true, unfolded: cmd });
    // the hook denies when either pass denies: the exact pass of the table, then this one
    r ??= await nodeVerdict(cmd);
    if ((r !== null) !== want.get(cmd)) wrong.push(`${want.get(cmd) ? 'not denied' : 'denied'}: ${JSON.stringify(low)} -> ${r}`);
  }
  assert.deepEqual(wrong, []);
});

test('the temp-dir script of the shell suite is read', async () => {
  assert.notEqual(await nodeVerdict(`sh ${posix(join(td, 't.sh'))}`), null);
});

// ---- A466 review round 1: the standing rule, differential against the frozen parent guard ----------------------------------------------------------------------
// tests/hook/fixtures/kill-a466-parent.mjs is the guard before A466. Every row runs through it and through the live guard, on the exact pass and on the folded pass of
// a case-insensitive volume (the hook denies when either denies). A row the parent denied may be allowed now ONLY when it is in PROSE; nothing else may differ.
const PROSE = new Set(proseRows);
/** @param {(ctx: any, cmd: string, scan: any) => Promise<void>} guard @param {string} cmd @returns {Promise<boolean>} denied on either pass */
async function denies(guard, cmd) {
  const one = async (/** @type {string} */ c, /** @type {Record<string, unknown>} */ extra) => {
    const ctx = /** @type {any} */ ({ cwd: posix(proj), root: posix(proj), env: { TMPDIR: posix(base), PROOFLINE_KG_BUDGET: String(Number.MAX_SAFE_INTEGER) }, t0: 0, now: () => 0, act: '', ev: 'pretool', ...extra });
    try { await guard(ctx, c, scanCommand(c)); return false; } catch (e) { if (e instanceof Deny) return true; throw e; }
  };
  return (await one(cmd, {})) || (await one(foldWorld(cmd), { lower: true, unfolded: cmd }));
}
const PROSE_LINE = "the agents' skill scripts and the skill script reads notes";
/** The review's interpreter lines (python, node, ruby, perl, php), each run with and without a prose line beside it. */
const PY = ['os.system("cd /tmp && skill node")', 'os.system("false || skill node")', 'os.system("if true; then skill node; fi")', 'os.system("for x in 1; do skill node; done")',
  'os.system("{ skill node; }")', 'os.system("(skill node)")', 'os.system("! skill node")', 'os.system("time skill node")', 'os.system("nohup skill node &")',
  'os.system("xargs skill < f")', 'os.system("watch skill node")', 'os.system("nice -n 5 skill node")', 'os.system("ionice -c3 skill node")', 'os.system("setsid skill node")',
  'os.system("stdbuf -oL skill node")', 'os.system("command skill node")', 'os.system("doas skill node")', 'os.system("su -c \'skill node\'")', 'os.system("ssh host skill node")',
  'os.system("bash -c \\"skill node\\"")', 'os.system("X=1 skill node")', 'os.system("sudo -u root skill node")', 'os.system("env -i PATH=/bin skill node")',
  'os.system("echo a | skill node")', 'os.system("find . -exec skill node \\\;")', 'subprocess.run(["skill", "node"])', 'os.system("skill node")',
  'subprocess.run(["sudo", "skill", "-9", "node"])', 'os.system("/usr/bin/skill node")', 'subprocess.run(["/usr/bin/skill", "node"])', 'os.system("sudo /usr/bin/skill node")',
  'os.system("timeout 5 skill node")', 'os.system("taskset -c 0 skill node")', 'os.system("chrt 1 skill node")', 'os.system("exec  skill node")',
  'subprocess.run("echo a;skill node", shell=True)', 'os.system("sk" + "ill node")', 'os.system("$(which skill) node")', 'os.system("nohup  /bin/skill node")',
  'os.system("echo hi\\nskill node")', 'cmd = "skill"; os.system(cmd + " node")', 'os.system(" skill node")', 'os.system("sudo -E skill node")',
  'os.system("cd x && pkill node")', 'os.system("X=1 killall node")', 'os.system("(slay node)")', 'os.system("ionice -c3 fuser -k 80/tcp")', 'os.system("kill -1")', 'os.system("! kill 0")',
  'os.system("kill $(pgrep node)")', 'subprocess.run(["/usr/bin/pkill", "node"])', 'os.system("sudo -u root killall node")', 'os.system("then pkill")', 'x = "the pkill word"',
  'os.system("ssh h killall node")', 'os.system("echo | xargs kill")'];
const JS = ["require('child_process').exec('skill node')", "require('child_process').execSync(`skill node`)", "require('child_process').execSync('/usr/bin/skill node')",
  "require('child_process').execFileSync('/usr/bin/skill', ['node'])", "require('child_process').spawnSync('skill', ['node'])", "require('child_process').execSync('cd x && skill node')"];
const RB = ['system("skill node")', '%x(skill node)', '`skill node`', 'x = %x{skill node}', 'Process.spawn("skill node")', 'exec "sudo -u root skill node"', 'system("/usr/bin/skill node")'];
const PL = ['system("skill node");', 'qx(skill node);', 'my $x = `skill node`;', 'qx{skill node};', 'system("/usr/bin/skill node");'];
const PHP = ['<?php system("skill node");', '<?php shell_exec("/usr/bin/skill node");'];
/** Generated command lines: wrappers with options and values, assignments, path prefixes, separators and openers, around every kill word. */
function generated() {
  const wraps = ['', 'sudo ', 'sudo -u root ', 'sudo -E ', 'doas ', 'nohup ', 'nice -n 5 ', 'ionice -c3 ', 'timeout 5 ', 'timeout -s 9 5 ', 'env -i PATH=/bin ', 'X=1 ', 'A=1 B=2 ', 'exec ',
    'watch ', 'taskset -c 0 ', 'chrt 1 ', 'xargs ', 'command ', 'builtin ', 'ssh host ', 'time ', 'stdbuf -oL ', 'setsid ', 'busybox ', 'su -c '];
  const opens = [['', ''], ['echo a; ', ''], ['true && ', ''], ['false || ', ''], ['echo a | ', ''], ['(', ')'], ['{ ', '; }'], ['! ', ''], ['if true; then ', '; fi'],
    ['for x in 1; do ', '; done'], ['echo $(', ')'], ['echo `', '`'], [' ', ''], ['cd /tmp\n', '']];
  /** @type {string[]} */ const lines = [];
  for (const w of wraps) for (const pre of ['', '/usr/bin/', './']) for (const [o, c] of opens) lines.push(`${o}${w}${pre}skill node${c}`);
  for (const k of ['pkill node', 'killall -9 node', 'slay node', 'fuser -k 80/tcp', 'kill -1', 'kill 0']) for (const w of wraps.slice(0, 12)) for (const [o, c] of opens.slice(0, 8)) lines.push(`${o}${w}${k}${c}`);
  /** @type {string[]} */ const rows = [];
  for (const l of lines) {
    const js = l.replace(/[\\'`]/g, (m) => `\\${m}`);
    rows.push(`python3 - <<'EOF'\n# ${PROSE_LINE}\nimport os\nos.system('''${l}''')\nEOF`, `node - <<'EOF'\n// ${PROSE_LINE}\nrequire('child_process').execSync('${js}');\nEOF`);
  }
  // review round 2: a string that opens right after a keyword or a call name (`None or'skill node'`, `qx'skill node'`, `system'skill node'`), every kill word,
  // every quote, with and without a blank before the quote, in Python, Ruby, Perl and Node, with the prose line beside it and without
  const kw = ['or', 'and', 'not', 'in', 'is', 'if', 'else', 'return', 'yield', 'lambda', 'then', 'unless', 'qx', 'qq', 'q', 'system', 'exec', 'print', 'puts', 'echo',
    'popen', 'run', 'call', 'spawn'];
  for (const k of kw) for (const kl of ['skill node', 'pkill node', 'killall node', 'slay node', 'fuser -k 80/tcp', 'kill -1']) for (const q of ["'", '"']) for (const sp of ['', ' ']) {
    const e = `${k}${sp}${q}${kl}${q}`;
    rows.push(`python3 - <<'EOF'\n# ${PROSE_LINE}\nimport os\nos.system(None ${e})\nEOF`, `python3 - <<'EOF'\nimport os\nx = ${e}\nEOF`, `ruby - <<'EOF'\n# ${PROSE_LINE}\nx = ${e}\nEOF`,
      `perl - <<'EOF'\n# ${PROSE_LINE}\nmy $x = ${e};\nEOF`, `node - <<'EOF'\n// ${PROSE_LINE}\nconst x = ${e};\nEOF`);
  }
  return rows;
}
/** The rows of review round 2 (kg3): strings a language runs behind keywords, prefixes, templates and formats, as here-documents and as files. */
const R2_PY = ['os.system("echo done && skill node")', 'os.system("echo x; skill node")', 'os.system("true\\nskill node")', 'os.system("please skill node")', 'os.system("x=$(skill node)")',
  'os.system("cd /tmp && sudo -u root skill node")', 'subprocess.run("env FOO=1 skill node", shell=True)', 'os.system(\'bash -c "skill node"\')', 'os.system("bash -lc \'cd x; skill node\'")',
  'os.system("""echo a\nskill node""")', 'os.system("echo a \\\nskill node")', 'x = "sudo"; os.system(f"{x} skill node")', 'os.system("%s skill node" % "sudo")', 'os.system(" ".join(["sudo", "skill", "node"]))',
  "os.system(rb'skill node')", "os.system(Rb\"skill node\")", "subprocess.run(br\"skill node\", shell=True)", "os.system(fr'skill node')", "os.system(u'skill node')",
  "os.system(None or'skill node')", "os.system(None or\"skill node\")", "os.system(x if 0 else'skill node')", "os.system(1 and'skill node')", "os.system(not 1 or'skill node')",
  'os.system("nice skill node")', 'os.system("echo hi | sudo skill node")'];
const R2_JS = ["const cp = require('child_process'); cp.execSync(`${'sudo'} skill node`)", "const sh = (s) => require('child_process').execSync(s[0]); sh`skill node`",
  "require('child_process').execSync(String.raw`skill node`)", "require('child_process').execSync(void 0 ?? 'skill node')", "(async () => { require('child_process').execSync(await'skill node') })()",
  "require('child_process').execSync(typeof x ==='undefined'?'skill node':'')"];
const R2_RB = ["puts system'skill node'", "x = system'skill node'", "system(true ?'skill node': '')", "system(if true then'skill node' end)", "p %q(skill node)", "system %q(skill node)", "print `skill node`", "x = %x'skill node'"];
const R2_PL = ["my $x = qx'skill node';", "print qx'skill node';", "my $r = system\"skill node\";", "print system'skill node';", "system qq'skill node';", "system(qq{skill node});", "my @a = qx{skill node};"];
const R2_SH = ["bash <<'EOF'\n# skill node\necho hi\nEOF", "bash <<'EOF'\necho the skill node\nEOF", "bash <<'EOF'\nplease skill node\nEOF"];

test('A466 standing rule: a row the parent guard denied is allowed now only when it is in the prose table; every other row has the parent\'s verdict', async (t) => {
  const { killGuard: parent } = await import('./fixtures/kill-a466-parent.mjs');
  const w = (/** @type {string} */ f, /** @type {string} */ t) => writeFileSync(join(proj, f), t);
  /** @type {string[]} */ const rows = [...T.map(([c]) => c)];
  for (const [i, l] of PY.entries()) {
    rows.push(`python3 - <<'EOF'\n# ${PROSE_LINE}\nimport os, subprocess\n${l}\nEOF`, `python3 - <<'EOF'\nimport os, subprocess\n${l}\nEOF`);
    w(`dp${i}.py`, `# ${PROSE_LINE}\nimport os, subprocess\n${l}\n`); w(`dq${i}.py`, `import os, subprocess\n${l}\n`); rows.push(`python3 dp${i}.py`, `python3 dq${i}.py`);
  }
  for (const l of JS) rows.push(`node - <<'EOF'\n// ${PROSE_LINE}\n${l}\nEOF`, `node - <<'EOF'\n${l}\nEOF`);
  for (const l of RB) rows.push(`ruby - <<'EOF'\n# ${PROSE_LINE}\n${l}\nEOF`, `ruby - <<'EOF'\n${l}\nEOF`);
  for (const l of PL) rows.push(`perl - <<'EOF'\n# ${PROSE_LINE}\n${l}\nEOF`, `perl - <<'EOF'\n${l}\nEOF`);
  for (const l of PHP) rows.push(`php <<'EOF'\n${l}\n// ${PROSE_LINE}\nEOF`);
  // a shell script started from prose-bearing code is judged as a shell script
  w('drun.sh', 'echo start\nskill node\n'); w('drunp.sh', 'echo start\npkill node\n');
  w('dn1.py', `# ${PROSE_LINE}\nimport subprocess\nsubprocess.run(["sh", "drun.sh"])\n`); w('dn2.js', `// ${PROSE_LINE}\nrequire('child_process').execSync('sh drun.sh')\n`);
  w('dn3.py', `# ${PROSE_LINE}\nimport os\nos.system("bash drun.sh")\n`); w('dn4.py', `# ${PROSE_LINE}\nimport os\nos.system("sh drunp.sh")\n`);
  rows.push('python3 dn1.py', 'node dn2.js', 'python3 dn3.py', 'python3 dn4.py', `python3 - <<'EOF'\n# ${PROSE_LINE}\nimport subprocess\nsubprocess.run(["sh", "drun.sh"])\nEOF`);
  rows.push(...generated());
  for (const l of R2_PY) rows.push(`python3 - <<'EOF'\nimport os, subprocess\n${l}\nEOF`, `python3 - <<'EOF'\n# ${PROSE_LINE}\nimport os, subprocess\n${l}\nEOF`);
  for (const l of R2_JS) rows.push(`node - <<'EOF'\n${l}\nEOF`, `node - <<'EOF'\n// ${PROSE_LINE}\n${l}\nEOF`);
  for (const l of R2_RB) rows.push(`ruby - <<'EOF'\n${l}\nEOF`, `ruby - <<'EOF'\n# ${PROSE_LINE}\n${l}\nEOF`);
  for (const l of R2_PL) rows.push(`perl - <<'EOF'\n${l}\nEOF`, `perl - <<'EOF'\n# ${PROSE_LINE}\n${l}\nEOF`);
  rows.push(...R2_SH);
  for (const [i, l] of [...R2_PY.slice(19, 24), ...R2_PY.slice(14, 17)].entries()) { w(`r2h${i}.py`, `import os, subprocess\n${l}\n`); w(`r2p${i}.py`, `# ${PROSE_LINE}\nimport os, subprocess\n${l}\n`); rows.push(`python3 r2h${i}.py`, `python3 r2p${i}.py`); }
  for (const [i, l] of R2_PL.slice(0, 4).entries()) { w(`r2h${i}.pl`, `${l}\n`); w(`r2p${i}.pl`, `# ${PROSE_LINE}\n${l}\n`); rows.push(`perl r2h${i}.pl`, `perl r2p${i}.pl`); }
  /** @type {string[]} */ const wrong = [];
  let loosened = 0;
  for (const cmd of rows) {
    const was = await denies(parent, cmd); const now = await denies(killGuard, cmd);
    if (was === now) continue;
    if (was && !now && PROSE.has(cmd)) { loosened++; continue; }
    wrong.push(`${was ? 'parent denied, now allowed' : 'parent allowed, now denied'}: ${JSON.stringify(cmd)}`);
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} rows differ from the parent`);
  assert.ok(rows.length > 3000, String(rows.length));
  t.diagnostic(`A466 differential: ${rows.length} rows, ${loosened} allowed now that the parent denied (all in the prose table)`);
  assert.equal(loosened, 4, 'the prose rows the parent denied (on either pass)');
});
