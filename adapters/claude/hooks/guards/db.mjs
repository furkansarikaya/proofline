// @ts-check
// The database guard (A40, A50): whenever proofline is installed no agent (lead included) reads, copies, queries or writes a database file, runs a
// SQL client against one, or runs a migration/seed command; destructive steps run in no environment before the user's approval. The only database
// an agent may meet is a test suite's own throwaway database: in memory or a scratch file under $TMPDIR outside the project. Paths, clients and
// migrate commands come from the config (hook-config / db-config). A heuristic: token and command-word matching on the command text.
//   dbLoad(ctx)                       the settings (once per event)
//   dbCheckToken(ctx, token, what)    deny unless TOKEN is no database file or a scratch one (the file tools use it for their paths too)
//   dbGuardCmd(ctx, scan)             the Bash command: tokens of every command and write target, SQL clients, destructive SQL, migrations
//   scratchPath(ctx, p)               a throwaway location outside the project root
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isDir as isDirectory } from '../lib/fsx.mjs';
import { cmdSubst, isAbsPath, isWin, pathKey, posix, winSpell } from '../lib/text.mjs';
import { fold, insensitiveAt } from '../lib/fscase.mjs';
import { cParts, deny, dn, foldCommands, physDir, ereToJs, globMatch, grepq, hcfgLoad, lines, mcFail, stateOf } from './kit.mjs';

const DSQL = new RegExp('(^|[^a-z_])(drop[ \\t\\n\\v\\f\\r]+(table|column|index|view|schema|database|trigger)|alter[ \\t\\n\\v\\f\\r]+table[^;]*[ \\t\\n\\v\\f\\r]drop[ \\t\\n\\v\\f\\r]|truncate[ \\t\\n\\v\\f\\r]+(table[ \\t\\n\\v\\f\\r]+)?[a-z_"`]|delete[ \\t\\n\\v\\f\\r]+from[ \\t\\n\\v\\f\\r])', 'i');

/** @param {import('../lib/context.mjs').HookContext} ctx */
export async function dbLoad(ctx) {
  const st = stateOf(ctx);
  if (st.dbLoaded) return;
  st.dbLoaded = true;
  let paths = ''; let clients = ''; let migrate = '';
  if (await hcfgLoad(ctx)) { paths = st.hc.paths; clients = st.hc.clients; migrate = st.hc.migrate; } else {
    const r = await ctx.agent(['db-config', 'all']);
    let out = r.stdout;
    if (r.status !== 0) { out = ''; mcFail(ctx, 'db-config', 'run', r.status, 'database guard'); }
    let p = false; let c = false; let m = false;
    for (const l of out.split('\n')) {
      if (l.startsWith('paths=') && !p) { paths = l.slice(6); p = true; } else if (l.startsWith('clients=') && !c) { clients = l.slice(8); c = true; } else if (l.startsWith('migrate_commands=') && !m) { migrate = l.slice(17); m = true; }
    }
  }
  // the migration patterns, split at commas and trimmed once
  st.dbMigrate = migrate.split(',').map((x) => x.replace(/^[ \t\n\v\f\r]+/, '').replace(/[ \t\n\v\f\r]+$/, '')).filter((x) => x !== '');
  st.dbPaths = paths === '' ? '*.db *.sqlite *.sqlite3 *.db3' : paths;
  st.dbClients = clients;
}

/**
 * `scratch_path P`: a throwaway location outside the project root. Stricter than the shell: a `..` component, or a link that leads out of the
 * scratch folders, makes it no scratch (`/tmp/../project/x.db` is the project's database).
 * @param {import('../lib/context.mjs').HookContext} ctx @param {string} p0
 */
export function scratchPath(ctx, p0) {
  // A271: on a Windows host the drive, UNC, MSYS and backslash spellings are compared in one spelling and case-folded (NTFS), the physical re-check runs for a
  // drive path too (a junction inside $TMPDIR into the project is not scratch), and a path that cannot be placed is no scratch
  const w = isWin();
  const f = (/** @type {string} */ x) => (w ? pathKey(x) : x);
  const textual = (/** @type {string} */ q0) => {
    const p = f(q0.replace(/^\/private/, ''));
    const r = f(ctx.root.replace(/^\/private/, ''));
    if (p === r || p.startsWith(`${r}/`)) return false;
    if (q0.startsWith('$TMPDIR/') || q0.startsWith('${TMPDIR}/')) return true;
    if (p.startsWith('/tmp/') || p.startsWith('/var/folders/')) return true;
    const tmp = ctx.env.TMPDIR ?? '';
    if (tmp !== '') {
      let t = tmp.endsWith('/') ? tmp.slice(0, -1) : tmp;
      t = f(t.replace(/^\/private/, ''));
      if (p.startsWith(`${t}/`)) return true;
      if (w) { const ph = physDir(tmp); if (ph !== '' && p.startsWith(`${f(ph)}/`)) return true; }
    }
    return false;
  };
  if (w && winSpell(p0).bad) return false;
  if (!textual(p0)) return false;
  if (`/${w ? p0.replace(/\\/g, '/') : p0}/`.includes('/../')) return false;
  const pa = w ? winSpell(p0).p : p0;
  if (isAbsPath(pa)) {
    let d = pa;
    for (let i = 0; i < 64 && d !== '/' && !isDirectory(d); i++) d = dn(d);
    const real = physDir(d);
    if (real !== '' && !textual(real + pa.slice(d.length))) return false;
  }
  return true;
}

/** The file system calls of the case exemption, replaceable by a test that counts them (A452). */
const caseFs = { statSync };
/** @param {{ statSync: typeof statSync }} ops */
export function useCaseFs(ops) { const prev = caseFs.statSync; caseFs.statSync = ops.statSync; return { statSync: prev }; }
/** At most this many tokens of one hook call are looked up; any further one is the database file (fail closed). */
const CASE_DIR_CAP = 64;

/**
 * A452 (issue 488): a token that is a database file name ONLY because letter case is not held against it (`src/App.Db` for `*.db` on a volume that folds case, on a Windows host,
 * or in the lower-case second pass) names no database file in one case only: a directory is there (`cd src/App.Db`, `dotnet build src/App.Db`). Anything else is the database file:
 * a file, a pattern (`data/*.DB`), a path nothing exists under (a command may create it), also a bare name given to an option (`-n App.Db`). The answer is one `stat` per distinct token as
 * typed, memoised for the hook call (the lower-case second pass reuses the answer of the typed spelling), and after CASE_DIR_CAP lookups the rest are refused. The spelling the config itself names never comes here.
 * @param {import('../lib/context.mjs').HookContext} ctx @param {string} tok
 */
function caseOnlyDirectory(ctx, tok) {
  const p = tok.replace(/\\/g, '/');
  if (/[*?[]/.test(p)) return false;
  const abs = isAbsPath(p) ? p : `${posix(ctx.cwd || process.cwd())}/${p}`;
  const st = /** @type {any} */ (stateOf(ctx));
  st.caseDirs ??= new Map(); // the token as typed -> the answer
  st.caseFolded ??= new Map(); // its fold spelling -> the answer: the lower-case second pass reuses it instead of a second stat
  st.caseStats ??= 0;
  const lower = /** @type {any} */ (ctx).lower === true;
  const fk = fold(abs);
  if (lower ? st.caseFolded.has(fk) : st.caseDirs.has(abs)) return lower ? st.caseFolded.get(fk) : st.caseDirs.get(abs);
  if (st.caseStats >= CASE_DIR_CAP) return false;
  st.caseStats++;
  let dir = false;
  try { dir = caseFs.statSync(abs).isDirectory(); } catch { dir = false; }
  if (!lower) st.caseDirs.set(abs, dir);
  st.caseFolded.set(fk, (st.caseFolded.get(fk) ?? true) && dir); // two typed spellings of one fold spelling: a directory only when both are
  return dir;
}

/** `db_is_path TOKEN`. @param {import('../lib/context.mjs').HookContext} ctx @param {string} tok0 */
function dbIsPath(ctx, tok0) {
  // A271: on a Windows host the token is read in one spelling (backslashes, `C:\x`, `/c/x`, `\\srv\share\x`, trailing dots) and compared without case
  const w = isWin();
  const low = (/** @type {string} */ x) => x.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const sp = w ? winSpell(tok0).p : tok0;
  // the normal form, and (an addition that can only deny more) the written text with slashes: a name that is no valid Windows name (`:~x.db`) is still what it was
  const toks = w ? [low(sp), low(tok0.replace(/\\/g, '/'))] : [tok0];
  // an 8.3 alias (`DEV~1.SQL`) names the file the entry names: its long form decides; one that cannot be resolved is checked as an alias of an entry's name
  let alias = false;
  if (w && /~[0-9]/.test(sp) && !sp.startsWith('//')) {
    let long = '';
    try { long = posix(realpathSync.native(isAbsPath(sp) ? sp : `${ctx.cwd ?? ''}/${sp}`)); } catch { /* not there */ }
    if (long !== '') toks.push(low(long)); else alias = true;
  }
  const entries = stateOf(ctx).dbPaths.split(/[ \t\n]+/).filter((x) => x !== '');
  /** @param {string} g @param {string} tok */
  const matches = (g, tok) => (g.includes('/') ? (globMatch(g, tok) || globMatch(`*/${g}`, tok)) : globMatch(g, tok.slice(tok.lastIndexOf('/') + 1)));
  // A452: the second pass has lower-cased the command, so a name the command did not spell this way matches by its letter case alone
  const typed = /** @type {any} */ (ctx).lower === true && typeof /** @type {any} */ (ctx).unfolded === 'string' ? /** @type {string} */ (/** @type {any} */ (ctx).unfolded) : null;
  for (const g0 of entries) {
    const g = w ? g0.replace(/\\/g, '/').replace(/[A-Z]/g, (c) => c.toLowerCase()) : g0;
    for (const tok of toks) {
      if (!matches(g, tok)) continue;
      // the configured spelling is a database file whatever is there: the entry as written or in lower case (a Windows host), the name as typed (the second pass). The second pass
      // runs on a Windows host too (NTFS folds case): there the folded entry matches every folded token, so a token the command did not spell this way is judged by the answer
      // the first pass got for the name as typed, as elsewhere
      const asTyped = typed === null || typed.includes(tok0);
      const asWritten = asTyped && (!w || [sp, tok0.replace(/\\/g, '/')].some((t) => matches(g, t) || matches(g0.replace(/\\/g, '/'), t)));
      if (asWritten || !caseOnlyDirectory(ctx, w ? sp : tok0)) return true;
    }
    if (alias && isAliasOf(g, (toks[0] ?? '').slice((toks[0] ?? '').lastIndexOf('/') + 1))) return true;
  }
  // A278: on a volume that folds case (and any Unicode normalization form) `DATA.DB` is the file `*.db` names; the probe runs only for a token that matches in the fold spelling alone
  if (!w) {
    const ft = fold(tok0);
    for (const g0 of entries) {
      if (matches(fold(g0), ft) && insensitiveAt(isAbsPath(tok0) ? tok0 : `${ctx.cwd ?? '.'}/${tok0}`) && !caseOnlyDirectory(ctx, tok0)) return true;
    }
  }
  return false;
}

/** Could COMP (lower case, `dev~1.sql`) be the 8.3 short name of a file the database path entry G names (the last component of G, wildcards allowed)? @param {string} g @param {string} comp */
function isAliasOf(g, comp) {
  const i = comp.lastIndexOf('~');
  if (i <= 0) return false;
  const rest = comp.slice(i + 1);
  const dot = rest.indexOf('.');
  const digits = dot < 0 ? rest : rest.slice(0, dot);
  const ext = dot < 0 ? '' : rest.slice(dot + 1);
  if (!/^[0-9]{1,7}$/.test(digits)) return false;
  const gl = g.slice(g.lastIndexOf('/') + 1);
  const gd = gl.lastIndexOf('.');
  const gstem = gd < 0 ? gl : gl.slice(0, gd);
  const gext = gd < 0 ? '' : gl.slice(gd + 1);
  const clean = (/** @type {string} */ x) => x.replace(/[^a-z0-9]/g, '');
  const stem = clean(comp.slice(0, i));
  const stemOk = /[*?[]/.test(gstem) || (stem.length <= 6 && clean(gstem).startsWith(stem));
  const extOk = gext === '' ? ext === '' : (/[*?[]/.test(gext) || (ext !== '' && ext.length <= 3 && clean(gext).startsWith(clean(ext))));
  return stemOk && extOk;
}

/** `db_check_token TOKEN WHAT`: the caller has run dbLoad. @param {import('../lib/context.mjs').HookContext} ctx @param {string} tok @param {string} what */
export function dbCheckToken(ctx, tok, what) {
  if (!dbIsPath(ctx, tok)) return;
  if (scratchPath(ctx, tok)) return;
  deny(`${what} names the database file '${tok}'. No agent reads, copies, queries or writes a database file while a run is open (a test suite's own throwaway database under $TMPDIR is the only exception). Existing rows are evidence only through the project's seed files and the test suite; record what you could not check as an open point in EVIDENCE.md`);
}

const DB_SEP = /[ \t\n\v\f\r\x03;|&()<>"`'=,:]+/;
const DB_SEP_NO_COLON = /[ \t\n\v\f\r\x03;|&()<>"`'=,]+/;

/** The words of a record value, split at the separators of the command (and at a colon, so --db:x.db and URLs are caught). On a Windows host the colon of a drive (`C:\x.db`) stays in its word. @param {string} v */
export function dbTokens(v) {
  if (!isWin()) return v.split(DB_SEP);
  /** @type {string[]} */ const out = [];
  for (const piece of v.split(DB_SEP_NO_COLON)) {
    const head = /^[A-Za-z]:(?=[\\/])/.exec(piece)?.[0] ?? '';
    const parts = piece.slice(head.length).split(':');
    out.push(head + parts[0], ...parts.slice(1));
  }
  return out;
}

/** `db_guard_cmd`. @param {import('../lib/context.mjs').HookContext} ctx @param {import('../command-scan.mjs').ScanResult} scan */
export async function dbGuardCmd(ctx, scan) {
  await dbLoad(ctx);
  const st = stateOf(ctx);
  // Every word the command passes (command words, arguments, redirection targets), split at separators so --db=x.db, URLs and code strings are caught.
  for (const rec of scan.records) {
    if (rec.kind !== 'C' && rec.kind !== 'W') continue;
    for (const t of dbTokens(rec.value)) if (t !== '') dbCheckToken(ctx, t, 'the command');
  }
  const clients = ` ${st.dbClients} `;
  for (const rec of scan.records) {
    if (rec.kind !== 'C') continue;
    const { cw, args } = cParts(rec);
    let isql = clients.includes(` ${cw} `);
    // eco-ok: an interpreter whose inline code this safety guard reads, not an ecosystem's build or test command (A187)
    if (['node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'ruby', 'php', 'perl'].includes(cw)) {
      const flat = ` ${args.replace(/\n/g, ' ')} `;
      if (flat.includes(' -e ') || flat.includes(' -c ') || flat.includes(' -p ') || flat.includes(' --eval ') || flat.includes(' -r ')) isql = true;
    }
    if (isql && grepq(DSQL, args)) deny(`${cw} would run a destructive SQL statement (drop, alter ... drop, truncate, delete from). Destructive steps run in no environment, in-memory or scratch databases included; the project's tests exercise migrations, and the user's destructive approval gates the plan, not an agent's command`);
    if (cw === '<') {
      const src = (args.split('\n')[0] ?? '');
      let text = null;
      try { if (statSync(src).isFile()) text = readFileSync(src, 'utf8'); } catch { /* none */ }
      if (text !== null && grepq(DSQL, text)) deny(`the command feeds '${src}', which holds a destructive SQL statement, to a program. Destructive steps run in no environment, in-memory or scratch databases included`);
    }
    if (clients.includes(` ${cw} `)) {
      if (['sqlite3', 'sqlite', 'duckdb', 'litecli'].includes(cw)) {
        let first = ''; let skip = false;
        for (const a of args.split('\n')) {
          if (skip) { skip = false; continue; }
          if (['-init', '-cmd', '-separator', '-newline', '-nullvalue', '-vfs', '-mmap', '-A'].includes(a)) { skip = true; continue; }
          if (a.startsWith('-')) continue;
          first = a; break;
        }
        if (!(first === '' || first === ':memory:' || first.startsWith('file::memory:')) && !scratchPath(ctx, first)) {
          deny(`${cw} would open '${first}'. A SQL client runs only against :memory: or a scratch file under $TMPDIR outside the project (a test suite's own throwaway database); never against a project or environment database`);
        }
      } else deny(`${cw} is a database client; no agent connects to a database while a run is open (a test suite builds its own throwaway database)`);
    }
    const joined = `${cw} ${args.replace(/\n/g, ' ')}`;
    // A452: also the form in which a quoted word with blanks stays one word (`--project "My App"`), so an option value cannot hide the subcommand; either form matching refuses
    const quoted = `${cw} ${args.split('\n').map((t) => t.replace(/[ \t]/g, '\u00a0')).join(' ')}`;
    // A278: on a volume that folds case `Prisma migrate reset` and `python3 Manage.py migrate` are the configured commands at any position: the pattern is read without case, and the text also in its fold spelling
    const folds = foldCommands(ctx, joined);
    const forms = [joined, quoted, ...(folds ? [fold(joined), fold(quoted)] : [])];
    for (const pat of st.dbMigrate) {
      const re = ereToJs(pat, folds ? 'i' : '');
      if (re && forms.some((f) => grepq(re, f))) {
        deny(`'${cw}' runs a migration, seed or schema command (matches database.migrate_commands). No agent runs one in any environment: the project's test command exercises migrations on the suite's own throwaway database, and applying a destructive step is the user's decision after the destructive approval`);
      }
    }
  }
}

export { cmdSubst, lines };
