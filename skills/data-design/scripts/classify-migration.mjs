#!/usr/bin/env node
// Classifies migration files statement by statement, from the text only (no database access).
// SQL files (*.sql) are lexed (comments, strings, dollar quotes and quoted identifiers aware) and split
// into statements; every other file (ORM / document-store migrations) gets a token scan plus a SQL scan
// of its string literals, and the operations of the migration APIs are read by name: one of the up path that
// the scan does not know makes the file `unanalyzed` (A452). Only the up path decides `destructive`.
// Output: JSON matching ../schema/classification.schema.json.
// Usage: node classify-migration.mjs [--context <file>...] [--] <file>...
//   --context files are read only to learn prior column types (for type-widening checks); never classified.
// Exit codes: 0 classified (read "destructive" in the output), 2 usage or read error.

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// ---------- lexer ----------

// Returns `masked`: same length as `src`, comments blanked, string-literal contents replaced by "x",
// newlines kept, so offsets and line numbers stay valid and keyword regexes never match inside data.
export function maskSql(src) {
  const out = src.split("");
  const blank = (from, to, keepQuotes) => {
    for (let k = from; k < to; k++) {
      if (out[k] === "\n") continue;
      if (keepQuotes && (k === from || k === to - 1)) continue;
      out[k] = keepQuotes ? "x" : " ";
    }
  };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "-" && d === "-") {
      const e = src.indexOf("\n", i);
      const end = e === -1 ? n : e;
      blank(i, end, false);
      i = end;
    } else if (c === "/" && d === "*") {
      const e = src.indexOf("*/", i + 2);
      const end = e === -1 ? n : e + 2;
      blank(i, end, false);
      i = end;
    } else if (c === "'") {
      const backslash = i > 0 && /[eE]/.test(src[i - 1]) && !/\w/.test(src[i - 2] || "");
      let j = i + 1;
      while (j < n) {
        if (backslash && src[j] === "\\") { j += 2; continue; }
        if (src[j] === "'") { if (src[j + 1] === "'") { j += 2; continue; } break; }
        j++;
      }
      const end = Math.min(j + 1, n);
      blank(i, end, true);
      i = end;
    } else if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i));
      if (m && !/[\w]/.test(src[i - 1] || "")) {
        const tag = m[0];
        const e = src.indexOf(tag, i + tag.length);
        const end = e === -1 ? n : e + tag.length;
        blank(i, end, true);
        i = end;
      } else i++;
    } else if (c === '"' || c === "`") {
      const e = src.indexOf(c, i + 1);
      i = e === -1 ? n : e + 1; // quoted identifiers stay readable; names are needed
    } else i++;
  }
  return out.join("");
}

// Splits on ";" (outside comments/strings) and on SQL Server "GO" batch lines.
// shortcut: MySQL client "DELIMITER" blocks are not supported (such files classify as unknown); improve when a project's migrations use DELIMITER blocks.
export function splitStatements(src) {
  const masked = maskSql(src).replace(/^[ \t]*GO[ \t]*$/gim, (m) => ";".padEnd(m.length, " "));
  const stmts = [];
  let start = 0;
  for (let i = 0; i <= masked.length; i++) {
    if (i === masked.length || masked[i] === ";") {
      const raw = src.slice(start, i);
      const mk = masked.slice(start, i);
      const lead = mk.search(/\S/);
      if (lead !== -1) {
        const line = src.slice(0, start + lead).split("\n").length;
        stmts.push({ line, text: raw.slice(lead).trim(), masked: mk.replace(/\s+/g, " ").trim() });
      }
      start = i + 1;
    }
  }
  return stmts;
}

// ---------- helpers ----------

const ID = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$#@]*)`;
const QNAME = String.raw`${ID}(?:\s*\.\s*${ID})*`;
const unq = (s) => s.replace(/^["`[]|["`\]]$/g, "");
// Last identifier of a possibly schema-qualified name, unquoted, lower case.
export const baseName = (q) => unq(q.trim().split(/\s*\.\s*(?=(?:"|`|\[|[A-Za-z_]))/).pop()).toLowerCase();

// Splits at commas outside parentheses.
function splitTop(s) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

const DESTRUCTIVE = new Set(["drop_table", "drop_schema", "drop_column", "drop_partition", "truncate", "delete", "alter_column_type", "set_not_null", "replace", "merge"]);
export const KINDS = [
  "create_table", "drop_table", "drop_schema", "truncate", "rename_table",
  "add_column", "drop_column", "rename_column", "alter_column_type", "set_not_null", "drop_not_null",
  "set_default", "drop_default", "add_constraint", "drop_constraint", "drop_partition",
  "create_index", "drop_index", "create_other", "drop_other",
  "insert", "update", "delete", "replace", "merge", "alter_other", "other", "unknown",
];

// ---------- type widening ----------

const INT_RANK = { smallint: 1, int2: 1, integer: 2, int: 2, int4: 2, mediumint: 2, bigint: 3, int8: 3 };
function normType(t) {
  return t.toLowerCase().replace(/\s+/g, " ").replace(/\b(character varying|varchar2|nvarchar)\b/, "varchar").trim();
}
// True only when the new type provably holds every value of the old one.
export function isWidening(oldT, newT) {
  if (!oldT) return false;
  const o = normType(oldT);
  const w = normType(newT);
  if (o === w) return true;
  const len = (t) => { const m = /^varchar\s*\(\s*(\d+)\s*\)$/.exec(t); return m ? Number(m[1]) : null; };
  if (/^(varchar|char)\b/.test(o) && w === "text") return true;
  if (len(o) !== null && len(w) !== null) return len(w) >= len(o);
  if (o in INT_RANK && w in INT_RANK) return INT_RANK[w] >= INT_RANK[o];
  return false;
}
const TYPE_TOKEN = /^([A-Za-z_][\w ]*?(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?)(?=\s|$)/;
function leadingType(rest) {
  const words = rest.trim().split(/\s+/);
  // multi-word types we care about
  if (/^character$/i.test(words[0]) && /^varying/i.test(words[1] || "")) {
    const m = /^character\s+varying\s*(\(\s*\d+\s*\))?/i.exec(rest.trim());
    return m[0];
  }
  const m = TYPE_TOKEN.exec(rest.trim());
  return m ? m[1].split(/\s+(?=NOT|NULL|DEFAULT|PRIMARY|REFERENCES|UNIQUE|CHECK|COLLATE|GENERATED|CONSTRAINT|USING)\b/i)[0].trim() : "";
}

// Learns column types from CREATE TABLE / ADD COLUMN statements (masked, collapsed).
export function learnTypes(stmts, types = new Map()) {
  for (const { masked } of stmts) {
    let m = new RegExp(String.raw`^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})\s*\((.*)\)`, "i").exec(masked);
    if (m) {
      const t = baseName(m[1]);
      for (const col of splitTop(m[2])) {
        const cm = new RegExp(String.raw`^(${ID})\s+(.*)$`).exec(col);
        if (!cm || /^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|KEY|INDEX)$/i.test(cm[1])) continue;
        types.set(`${t}.${baseName(cm[1])}`, leadingType(cm[2]));
      }
      continue;
    }
    m = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QNAME})\s+(.*)$`, "i").exec(masked);
    if (m) {
      const t = baseName(m[1]);
      for (const a of splitTop(m[2])) {
        const am = new RegExp(String.raw`^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${ID})\s+(.*)$`, "i").exec(a);
        if (am && !/^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|KEY|INDEX)$/i.test(am[1])) types.set(`${t}.${baseName(am[1])}`, leadingType(am[2]));
        const tm = new RegExp(String.raw`^(?:ALTER|MODIFY)\s+(?:COLUMN\s+)?(${ID})\s+(?:SET\s+DATA\s+)?(?:TYPE\s+)?(.*)$`, "i").exec(a);
        if (tm && !/^(SET|DROP)\b/i.test(tm[2])) types.set(`${t}.${baseName(tm[1])}`, leadingType(tm[2]));
      }
    }
  }
  return types;
}

// ---------- statement classification ----------

// ctx: { created: Set<table>, types: Map<"table.col", type> }
export function classifyStatement(masked, ctx) {
  const s = masked;
  const r = (kind, object, reason, cls) => ({ kind, object, class: cls || (DESTRUCTIVE.has(kind) ? "destructive" : "safe"), reason });
  const names = (list) => splitTop(list).map((x) => baseName(x.replace(/\s+(CASCADE|RESTRICT)$/i, "")));
  let m;

  if ((m = new RegExp(String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(.+?)(?:\s+(?:CASCADE|RESTRICT))?$`, "i").exec(s)))
    return names(m[1]).map((t) => r("drop_table", t, "drops the table and every row in it"));
  if ((m = new RegExp(String.raw`^DROP\s+(?:SCHEMA|DATABASE)\s+(?:IF\s+EXISTS\s+)?(${QNAME})`, "i").exec(s)))
    return [r("drop_schema", baseName(m[1]), "drops a schema or database with all its data")];
  if ((m = new RegExp(String.raw`^DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?(${QNAME})`, "i").exec(s)))
    return [r("drop_index", baseName(m[1]), "no data loss; a unique index removal also drops a uniqueness guarantee", "breaking")];
  if ((m = new RegExp(String.raw`^DROP\s+(?:MATERIALIZED\s+VIEW|VIEW|SEQUENCE|FUNCTION|PROCEDURE|TRIGGER|TYPE|DOMAIN|EXTENSION|RULE|POLICY)\s+(?:IF\s+EXISTS\s+)?(${QNAME})`, "i").exec(s)))
    return [r("drop_other", baseName(m[1]), "no table data removed; dependants break", "breaking")];
  if ((m = new RegExp(String.raw`^TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?(.+?)(?:\s+(?:RESTART|CONTINUE)\s+IDENTITY)?(?:\s+(?:CASCADE|RESTRICT))?$`, "i").exec(s)))
    return names(m[1]).map((t) => r("truncate", t, "deletes every row"));
  if ((m = new RegExp(String.raw`^DELETE\s+(?:FROM\s+)?(?:ONLY\s+)?(${QNAME})`, "i").exec(s)))
    return [r("delete", baseName(m[1]), /\sWHERE\s/i.test(s) ? "deletes the rows matching WHERE" : "deletes every row (no WHERE)")];
  if ((m = new RegExp(String.raw`^UPDATE\s+(?:ONLY\s+)?(${QNAME})(?:\s+(?:AS\s+)?${ID})?\s+SET\s+(.+?)(?:\s+FROM\s+.+?)?(?:\s+WHERE\s+(.+))?$`, "i").exec(s))) {
    const table = baseName(m[1]);
    const cols = splitTop(m[2]).map((a) => baseName(a.split("=")[0]));
    const where = m[3] || "";
    const fillsOnlyNulls = where && !/\bOR\b/i.test(where) &&
      cols.every((c) => new RegExp(String.raw`(?:^|[\s(.])"?${c.replace(/[$]/g, "\\$")}"?\s+IS\s+NULL\b`, "i").test(where));
    return [fillsOnlyNulls
      ? r("update", table, "backfill: only fills rows where every assigned column IS NULL")
      : r("update", table, "overwrites existing values in " + cols.join(", ") + (where ? "" : " for every row"), "destructive")];
  }
  if ((m = new RegExp(String.raw`^REPLACE\s+(?:INTO\s+)?(${QNAME})`, "i").exec(s)))
    return [r("replace", baseName(m[1]), "REPLACE deletes conflicting rows before inserting")];
  if ((m = new RegExp(String.raw`^MERGE\s+(?:INTO\s+)?(${QNAME})`, "i").exec(s)))
    return /THEN\s+(?:DELETE|UPDATE)\b/i.test(s)
      ? [r("merge", baseName(m[1]), "MERGE updates or deletes matched rows")]
      : [r("insert", baseName(m[1]), "MERGE that only inserts")];
  if ((m = new RegExp(String.raw`^INSERT\s+(?:OR\s+(\w+)\s+)?(?:IGNORE\s+)?(?:INTO\s+)?(${QNAME})`, "i").exec(s)))
    return /^REPLACE$/i.test(m[1] || "") || /\bON\s+(?:CONFLICT\s*(?:\([^)]*\)\s*)?DO\s+UPDATE|DUPLICATE\s+KEY\s+UPDATE)\b/i.test(s)
      ? [r("insert", baseName(m[2]), "upsert overwrites existing rows", "destructive")]
      : [r("insert", baseName(m[2]), "adds rows")];
  if ((m = new RegExp(String.raw`^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})`, "i").exec(s))) {
    ctx.created.add(baseName(m[1]));
    return [r("create_table", baseName(m[1]), "new table")];
  }
  if ((m = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?(?:CLUSTERED\s+|NONCLUSTERED\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})?\s*ON\s+(?:ONLY\s+)?(${QNAME})`, "i").exec(s)))
    return [r("create_index", baseName(m[2]), "new index; check the lock note for the engine")];
  if (/^CREATE\b/i.test(s)) return [r("create_other", "", "new object, no data change")];
  if ((m = new RegExp(String.raw`^RENAME\s+TABLE\s+(${QNAME})`, "i").exec(s)))
    return [r("rename_table", baseName(m[1]), "renames a table; old readers break", "breaking")];
  if (/^(EXEC(?:UTE)?\s+)?sp_rename\b/i.test(s))
    return [r("rename_column", "", "sp_rename renames an object; old readers break", "breaking")];
  if ((m = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QNAME})\s+(.*)$`, "i").exec(s)))
    return splitTop(m[2]).map((a) => classifyAlterAction(baseName(m[1]), a, ctx));
  if (/^(GRANT|REVOKE|COMMENT\s+ON|SET|RESET|BEGIN|COMMIT|END|START\s+TRANSACTION|ROLLBACK|SAVEPOINT|RELEASE|USE|SELECT|ANALYZE|VACUUM|REINDEX|PRAGMA|LOCK\s+TABLES?|UNLOCK\s+TABLES?)\b/i.test(s))
    return /\b(?:DROP\s+(?:TABLE|SCHEMA|DATABASE|COLUMN)|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE|UPDATE\s+\S+\s+SET)\b/i.test(s.replace(/^\S+/, ""))
      ? [r("unknown", "", "a statement that opens like a no-change statement and holds a schema or data change later (a missing `;`?)", "unknown")] // A452: fail closed
      : [r("other", "", "no schema or data change")];
  return [r("unknown", "", "statement not recognised; procedural or engine-specific code cannot be classified from text", "unknown")];
}

const CONSTRAINT_WORD = /^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|KEY|INDEX|FULLTEXT|SPATIAL)$/i;

function classifyAlterAction(table, a, ctx) {
  const r = (kind, object, reason, cls) => ({ kind, object, class: cls || (DESTRUCTIVE.has(kind) ? "destructive" : "safe"), reason });
  const col = (c) => `${table}.${baseName(c)}`;
  const populated = !ctx.created.has(table);
  let m;
  if ((m = /^(?:DROP|TRUNCATE)\s+PARTITION\s+(.+)$/i.exec(a))) return r("drop_partition", table, "removes a partition and its rows");
  if ((m = new RegExp(String.raw`^DROP\s+(?:CONSTRAINT\s+(?:IF\s+EXISTS\s+)?(${ID})|PRIMARY\s+KEY|FOREIGN\s+KEY\s+(${ID})|(?:INDEX|KEY)\s+(${ID})|CHECK\s+(${ID}))`, "i").exec(a)))
    return r("drop_constraint", `${table}${m[1] || m[2] || m[3] || m[4] ? "." + baseName(m[1] || m[2] || m[3] || m[4]) : ""}`, "no data loss; the guarantee it enforced is gone", "breaking");
  if ((m = new RegExp(String.raw`^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${ID})`, "i").exec(a)) && !/^(DEFAULT|NOT)$/i.test(m[1]))
    return r("drop_column", col(m[1]), "drops the column and every value in it");
  if (new RegExp(String.raw`^ADD\s+(?:CONSTRAINT\b|PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|INDEX|KEY|FULLTEXT|SPATIAL)`, "i").test(a))
    return r("add_constraint", table, "new constraint; validation scans the table unless deferred (see lock note)");
  if ((m = new RegExp(String.raw`^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${ID})\s*(.*)$`, "i").exec(a)) && !CONSTRAINT_WORD.test(m[1])) {
    const rest = m[2];
    if (populated && /\bNOT\s+NULL\b/i.test(rest) && !/\b(DEFAULT|GENERATED|IDENTITY|AUTO_INCREMENT)\b/i.test(rest))
      return r("add_column", col(m[1]), "NOT NULL without a default on an existing (possibly populated) table", "destructive");
    return r("add_column", col(m[1]), "new column");
  }
  if ((m = new RegExp(String.raw`^RENAME\s+(?:COLUMN\s+)?(${ID})\s+TO\s+(${ID})`, "i").exec(a)) && !/^TO$/i.test(m[1]))
    return r("rename_column", col(m[1]), `renames to ${baseName(m[2])}; old readers break`, "breaking");
  if ((m = new RegExp(String.raw`^RENAME\s+(?:TO|AS)\s+(${QNAME})`, "i").exec(a)))
    return r("rename_table", table, `renames to ${baseName(m[1])}; old readers break`, "breaking");
  if ((m = new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${ID})\s+SET\s+NOT\s+NULL`, "i").exec(a)))
    return populated
      ? r("set_not_null", col(m[1]), "SET NOT NULL fails or rejects writes when existing rows hold NULL")
      : r("set_not_null", col(m[1]), "table created in the same change", "safe");
  if ((m = new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${ID})\s+DROP\s+NOT\s+NULL`, "i").exec(a))) return r("drop_not_null", col(m[1]), "relaxes a constraint");
  if ((m = new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${ID})\s+SET\s+DEFAULT\b`, "i").exec(a))) return r("set_default", col(m[1]), "default for new rows only");
  if ((m = new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${ID})\s+DROP\s+DEFAULT\b`, "i").exec(a))) return r("drop_default", col(m[1]), "default removed for new rows");
  // type changes: Postgres "ALTER COLUMN c [SET DATA] TYPE t", SQL Server "ALTER COLUMN c t", MySQL MODIFY / CHANGE
  if ((m = new RegExp(String.raw`^(?:ALTER\s+(?:COLUMN\s+)?(${ID})\s+(?:SET\s+DATA\s+)?(?:TYPE\s+)?|MODIFY\s+(?:COLUMN\s+)?(${ID})\s+|CHANGE\s+(?:COLUMN\s+)?(${ID})\s+${ID}\s+)(.+)$`, "i").exec(a))) {
    const c = col(m[1] || m[2] || m[3]);
    const newT = leadingType(m[4]);
    const notNull = /\bNOT\s+NULL\b/i.test(m[4]) && populated;
    if (/\bUSING\b/i.test(m[4])) return r("alter_column_type", c, "type change with a USING conversion");
    if (m[3]) return r("alter_column_type", c, "CHANGE redefines the column (rename and type)");
    const old = ctx.types.get(c);
    if (isWidening(old, newT) && !notNull) return r("alter_column_type", c, `widening ${old} -> ${newT}`, "safe");
    return r("alter_column_type", c, old ? `${old} -> ${newT} is not a provable widening` : `prior type unknown; narrowing cannot be excluded (pass --context with the defining migration)`);
  }
  if (/^(OWNER\s+TO|SET\s+SCHEMA|ENABLE|DISABLE|SET\s*\(|RESET\s*\(|VALIDATE\s+CONSTRAINT|ALGORITHM|LOCK|CLUSTER\s+ON|SET\s+(?:LOGGED|UNLOGGED|TABLESPACE|WITHOUT))/i.test(a))
    return r("alter_other", table, "table option, no data change");
  return r("unknown", table, "ALTER TABLE action not recognised", "unknown");
}

// ---------- non-SQL migrations (ORM, document stores) ----------

const TOKENS = [
  [/\b(dropTable|drop_table|DropTable|DeleteModel|dropTableIfExists|deleteTable|dropCollection|drop_join_table|dropView|drop_view|dropIfExists|drop_table_if_exists|dropAllTables)\b|<dropTable\b|(?:\.|->)drop\(\s*\)|::drop\(/, "drop_table"],
  [/\b(dropDatabase|dropSchema|drop_schema|DropSchema)\b/, "drop_schema"],
  [/\b(dropColumn|dropColumns|drop_column|remove_column|remove_columns|removeColumn|DropColumn|RemoveField|remove_reference|remove_belongs_to|removeColumns|drop_columns|remove_timestamps|mergeColumns)\b|\$unset\b|<dropColumn\b|\bdrop\s+column\b/i, "drop_column"],
  [/\b(renameColumn|rename_column|RenameColumn|RenameField)\b/, "rename_column"],
  [/\b(renameTable|rename_table|RenameTable|RenameModel|renameCollection)\b/, "rename_table"],
  [/\b(changeColumn|change_column|AlterColumn|AlterField|change_column_null|modifyDataType)\b|\.alter\(\s*\)|->change\(\s*\)/, "alter_column_type"],
  [/\b(addNotNullConstraint)\b/, "set_not_null"],
  [/\b(deleteMany|deleteOne|delete_all|destroy_all|bulkDelete|findOneAndDelete|DeleteData)\b|\.(?:remove|del|truncate|delete|destroy)\(|->(?:delete|truncate)\(|<delete\b/, "delete"],
  [/\b(updateMany|updateOne|update_all|replaceOne|findOneAndUpdate|findOneAndReplace|bulkUpdate|UpdateData)\b|\.update\(|->update\(\s*[^)\s]|<update\b/, "update"],
];
const BREAKING_TOKENS = new Set(["rename_column", "rename_table"]);

function stripCodeComments(src) {
  // shortcut: strips // and /* */ and leading-# line comments only (strings keep their text and the SQL in them is scanned); improve when a comment marker inside a string misclassifies a real migration.
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p) => p + " ".repeat(m.length - p.length))
    .replace(/^[ \t]*#(?![!{]).*$/gm, (m) => " ".repeat(m.length));
}

// `src` with comments and the contents of string literals blanked (same length, newlines kept), so that a brace, a parenthesis or an operation
// name inside data never counts (A452). Reads // and /* */ comments, # comments at a line start or after a blank, heredocs, triple quotes,
// C# verbatim (@"..", "" is a quote) and raw strings, and one-line '..' ".." strings; a backtick string may span lines. `keepStrings`: only comments are blanked.
export function maskCode(src, keepStrings = false) {
  const out = src.split("");
  const n = src.length;
  const blankAll = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== "\n") out[k] = " "; };
  const blank = (a, b) => { if (!keepStrings) blankAll(a, b); }; // a string's contents
  // C# interpolated strings ($"..{expr}..", $@"..", @$".."): an interpolation hole is code that may hold strings and braces of its own, so the
  // end of the literal is found by nesting (A452); a raw string ("""..""", any $ prefix) ends at the first run of its own quotes.
  const csEnd = (q) => { // q at the opening quote; returns the index after the closing one
    const pre = src.slice(Math.max(0, q - 2), q);
    const interp = /\$@?$|\$$|@\$$/.test(pre), verb = /@\$?$|@$|\$@$/.test(pre);
    let j = q + 1;
    while (j < n) {
      const ch = src[j];
      if (verb && ch === '"') { if (src[j + 1] === '"') { j += 2; continue; } return j + 1; }
      if (!verb && ch === "\\") { j += 2; continue; }
      if (!verb && (ch === '"' || ch === "\n")) return j + 1;
      if (interp && ch === "{") {
        if (src[j + 1] === "{") { j += 2; continue; }
        let depth = 1; j++;
        while (j < n && depth) {
          const h = src[j];
          if (h === "{") depth++;
          else if (h === "}") depth--;
          else if (h === '"') { j = csEnd(j); continue; }
          else if (h === "'") { let k = j + 1; while (k < n && src[k] !== "'" && src[k] !== "\n") k += src[k] === "\\" ? 2 : 1; j = k + 1; continue; }
          j++;
        }
        continue;
      }
      j++;
    }
    return n;
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/" && src[i - 1] !== ":") { const e = src.indexOf("\n", i); const end = e === -1 ? n : e; blankAll(i, end); i = end; continue; }
    if (c === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2); const end = e === -1 ? n : e + 2; blankAll(i, end); i = end; continue; }
    if (c === "#" && (i === 0 || /[\s;]/.test(src[i - 1])) && !/[!{[]/.test(src[i + 1] || "")) { const e = src.indexOf("\n", i); const end = e === -1 ? n : e; blankAll(i, end); i = end; continue; }
    if (c === "<" && src[i + 1] === "<") {
      const h = /^<<[~-]?(['"]?)([A-Za-z_]\w*)\1[^\n]*\n/.exec(src.slice(i, i + 200));
      if (h) {
        const close = new RegExp(String.raw`\n[ \t]*${h[2]}[ \t]*(?=\n|$)`).exec(src.slice(i + h[0].length - 1));
        if (close) { const end = i + h[0].length - 1 + close.index; blank(i + h[0].length, end); i = end; continue; }
      }
    }
    if (c === '"' || c === "'" || c === "`") {
      const triple = src.startsWith(c.repeat(3), i) && c !== "`";
      if (triple) { const e = src.indexOf(c.repeat(3), i + 3); const end = e === -1 ? n : e + 3; blank(i + 3, Math.max(i + 3, end - 3)); i = end; continue; }
      if (c === '"' && (src[i - 1] === "$" || (src[i - 1] === "@" && src[i - 2] === "$"))) { const end = csEnd(i); blank(i + 1, end - 1); i = end; continue; }
      const verbatim = c === '"' && (src[i - 1] === "@" || (src[i - 1] === "$" && src[i - 2] === "@"));
      let j = i + 1;
      while (j < n) {
        if (verbatim) { if (src[j] === '"') { if (src[j + 1] === '"') { j += 2; continue; } break; } j++; continue; }
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === c || (src[j] === "\n" && c !== "`")) break;
        j++;
      }
      blank(i + 1, Math.min(j, n)); i = Math.min(j + 1, n); continue;
    }
    i++;
  }
  return out.join("");
}

// Operations whose presence shows a migration file was understood even when nothing destructive is in it
// (A94): without one of these, or with an SQL string built at run time, a non-SQL file is `unanalyzed`.
const KNOWN_OPS = /\b(createTable|create_table|createTableIfNotExists|addColumn|add_column|addColumns|createIndex|create_index|add_index|addIndex|createCollection|createIndexes|CreateModel|AddField|CreateTable|AddColumn|CreateIndex|add_reference|add_foreign_key|addForeignKey|addConstraint|add_constraint|changeColumn|alter_column|AlterField|renameColumn|rename_column|insert|bulkInsert|seed)\b|<(createTable|addColumn|createIndex)\b/;
const SQL_VERB = /^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|RENAME|COMMENT|GRANT|REVOKE|SET|BEGIN|COMMIT|WITH|REPLACE|MERGE|CALL|LOCK|VACUUM|ANALYZE|REINDEX|REFRESH)\b/i;
// execute-like calls: the first list also in the paren-less form of Ruby and Elixir; the second (names that are ordinary words elsewhere) only as a call
const EXEC_CALL = /\b(execute|exec|raw|query|queryRaw|run_sql|RunSQL|Exec|ExecContext|QueryContext|QueryRowContext)\b[ \t]*\(?[ \t]*|\b(Sql|sql|addSql|statement|unprepared|runSql)[ \t]*\([ \t\n]*/g;
const HEREDOC = /^<<[~-]?(['"]?)([A-Za-z_]\w*)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?:\n|$)/;
const LITERAL = /^(?:[A-Za-z_]\w*\s*(?:=(?!=)|:(?!:))\s*)?(?:(?:sa\.|sqlalchemy\.)?text\(\s*)?(?:\$?@\$?"((?:[^"]|"")*)"|(?:[rRfFbBuU]{1,2}|\$)?("""|'''|"|'|`)((?:\\[\s\S]|(?!\2)[^\\])*?)\2)/;
// The SQL an execute-like call hands over: a heredoc, a (triple-)quoted or verbatim literal, or null for anything computed. The literal must be the
// whole argument: one followed by `+`, `.`, `%`, another literal or anything but the end of the argument is computed (A452).
function execArgument(rest, paren) {
  const h = HEREDOC.exec(rest);
  if (h) return h[3];
  const l = LITERAL.exec(rest);
  if (!l) return null;
  const after = rest.slice(l[0].length);
  if (!(paren ? /^\s*(?:\)\s*)?[,)]/ : /^[ \t]*(?:[,;)]|\n|$|do\b)/).test(after)) return null;
  const interpolated = /(?:^|[^\w])(?:[fF][rRbB]?|[rRbB][fF]|\$@?|@\$)(?:"|'|$)/.test(l[0].slice(0, l[0].search(/["'`]/) + 1)) || l[2] === "`";
  const body = l[1] !== undefined ? l[1].replace(/""/g, '"') : l[3];
  if (interpolated && /\$\{|(?<!\{)\{(?!\{)/.test(body)) return null; // a placeholder is filled at run time
  return body;
}

// The language of a migration file by its extension (A452); a file without one is read as PHP only when it opens with `<?php`, else as no language,
// so that no down path is recognised where the format is not certain.
export function langOf(file, src = "") {
  const m = /\.([A-Za-z]+)$/.exec(String(file || ""));
  if (!m) return /^\s*<\?php\b/.test(src) ? "php" : "";
  const ext = m[1].toLowerCase();
  if (/^(?:cs|php|go|py|rb|xml|json|sql)$/.test(ext)) return ext;
  if (/^exs?$/.test(ext)) return "ex";
  if (/^[mc]?[jt]s$/.test(ext)) return "js";
  return /^ya?ml$/.test(ext) ? "yaml" : "";
}
// A Liquibase changelog by its root (and by its file type when the file has one): "xml", "yaml", "json" or "".
function changelogKind(src, lang) {
  if ((lang === "xml" || !lang) && /^\s*(?:<\?xml\b[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<databaseChangeLog\b/.test(src)) return "xml";
  if ((lang === "yaml" || !lang) && /^databaseChangeLog\s*:/.test(src.split("\n").find((l) => l.trim() && !/^\s*#/.test(l) && l.trim() !== "---") || "")) return "yaml";
  if ((lang === "json" || !lang) && /^\s*\{[\s\S]*"databaseChangeLog"\s*:/.test(src)) return "json";
  return "";
}
// True when the braces and parentheses of masked code pair up: the structure the down path is read from is sound.
function balanced(masked) {
  let b = 0, p = 0;
  for (const c of masked) {
    if (c === "{") b++; else if (c === "}") { if (--b < 0) return false; }
    else if (c === "(") p++; else if (c === ")") { if (--p < 0) return false; }
  }
  return b === 0 && p === 0;
}

// ---- operations (A452): what the scan knows by name, and where a name it does not know makes the file unanalyzed ----

const vocab = (kind, cls, names) => names.split(" ").map((n) => [n, { kind, class: cls }]);
// Every operation name the scan can read, with its kind and class. A destructive or breaking name is also an action wherever TOKENS finds it.
const OP_VOCAB = new Map([
  ...vocab("create_table", "safe", "CreateTable createTable create_table createTableIfNotExists createTableLike CreateModel createCollection create_join_table create create_if_not_exists"),
  ...vocab("create_index", "safe", "CreateIndex createIndex createIndexes createIndices create_index add_index addIndex AddIndex"),
  ...vocab("create_other", "safe", "EnsureSchema CreateSequence createSchema createSchemaIfNotExists createView createViewOrReplace createMaterializedView createSequence createExtension enable_extension createType create_enum add_enum_value addTypeValue createFunction createTrigger createProcedure createDatabase"),
  ...vocab("add_column", "safe", "AddColumn addColumn addColumns add_column add_columns AddField add_reference add_belongs_to add_timestamps add add_if_not_exists timestamps addAutoIncrement"),
  ...vocab("add_constraint", "safe", "AddForeignKey AddPrimaryKey AddUniqueConstraint AddCheckConstraint CreateCheckConstraint addForeignKey addConstraint add_foreign_key add_check_constraint AddConstraint create_foreign_key create_primary_key create_unique_constraint create_check_constraint create_exclude_constraint createForeignKey createForeignKeys createPrimaryKey createUniqueConstraint createCheckConstraint addForeignKeyConstraint addPrimaryKey addUniqueConstraint addCheckConstraint validate_foreign_key validate_check_constraint"),
  ...vocab("insert", "safe", "InsertData bulkInsert bulk_insert insert loadData"),
  ...vocab("set_default", "safe", "change_column_default change_default addDefaultValue"),
  ...vocab("drop_default", "safe", "dropDefaultValue"),
  ...vocab("drop_not_null", "safe", "dropNotNullConstraint dropNullable setNullable"),
  ...vocab("alter_other", "safe", "AlterDatabase AlterSequence AlterTable RestartSequence AlterModelOptions AlterModelManagers AlterOrderWithRespectTo AlterModelTableComment create_table_comment drop_table_comment change_table_comment change_column_comment setTableRemarks setColumnRemarks alterSequence tagDatabase"),
  ...vocab("drop_table", "destructive", "DropTable dropTable drop_table dropTableIfExists drop_table_if_exists DeleteModel deleteTable dropCollection drop_join_table dropView drop_view dropIfExists dropAllTables drop drop_if_exists"),
  ...vocab("drop_schema", "destructive", "dropDatabase dropSchema drop_schema DropSchema dropSchemaIfExists dropDatabaseIfExists clearDatabase"),
  ...vocab("drop_column", "destructive", "dropColumn dropColumns drop_column drop_columns remove_column remove_columns removeColumn removeColumns DropColumn RemoveField remove_reference remove_references remove_belongs_to remove_timestamps remove remove_if_exists mergeColumns dropTimestamps dropTimestampsTz dropSoftDeletes dropSoftDeletesTz dropRememberToken dropMorphs dropConstrainedForeignId dropForeignIdFor"),
  ...vocab("alter_column_type", "destructive", "changeColumn changeColumns change_column AlterColumn alterColumn AlterField change_column_null change_null modifyDataType modify change"),
  ...vocab("set_not_null", "destructive", "addNotNullConstraint"),
  ...vocab("delete", "destructive", "DeleteData deleteMany deleteOne delete_all destroy_all bulkDelete findOneAndDelete delete"),
  ...vocab("update", "destructive", "UpdateData bulkUpdate update_all updateMany updateOne replaceOne findOneAndUpdate findOneAndReplace update upsert loadUpdateData"),
  ...vocab("truncate", "destructive", "clearTable truncate"),
  ...vocab("rename_column", "breaking", "renameColumn rename_column RenameColumn RenameField"),
  ...vocab("rename_table", "breaking", "renameTable rename_table RenameTable RenameModel renameCollection rename AlterModelTable renameView"),
  ...vocab("drop_index", "breaking", "DropIndex dropIndex dropIndices drop_index remove_index removeIndex RemoveIndex dropSpatialIndex dropFullText"),
  ...vocab("drop_constraint", "breaking", "DropForeignKey DropPrimaryKey DropUniqueConstraint DropCheckConstraint dropForeignKey dropForeignKeys dropPrimaryKey dropUniqueConstraint dropCheckConstraint drop_constraint dropConstraint removeConstraint remove_foreign_key remove_check_constraint RemoveConstraint dropForeignKeyConstraint dropAllForeignKeyConstraints dropForeign dropPrimary dropUnique dropChecks"),
  ...vocab("drop_other", "breaking", "DropSequence dropSequence dropExtension disable_extension dropType dropEnum dropFunction dropTrigger dropMaterializedView dropViewIfExists dropProcedure"),
  ...vocab("alter_other", "breaking", "RenameIndex RenameSequence renameIndex rename_index renameSequence AlterUniqueTogether AlterIndexTogether AlterConstraint"),
]);
// Known names that are no operation by themselves: the execute-like calls (their argument is judged as SQL), containers, checks and helpers.
const OP_NEUTRAL = new Set(("Sql sql execute exec raw query statement unprepared addSql runSql RunSQL run_sql get_bind get_context f inline_literal batch_alter_table Migration swappable_dependency " +
  "SeparateDatabaseAndState hasTable hasColumn hasColumns hasIndex table alterTable change_table alter withSchema connection disableForeignKeyConstraints enableForeignKeyConstraints " +
  "withoutForeignKeyConstraints defaultStringLength getColumnListing getColumnType transaction getDriverName select selectOne sequelize describeTable showAllTables showAllSchemas showIndex " +
  "getTable getTables manager startTransaction commitTransaction rollbackTransaction connect release isTransactionActive then catch queryContext IsSqlServer IsNpgsql IsSqlite IsMySql IsOracle " +
  "ActiveProvider db func noTransaction reversible revert up_only say say_with_time safety_assured suppress_messages flush whenTableHasColumn whenTableDoesntHaveColumn " +
  "getConnection getColumns getIndexes getIndexListing getTableListing hasView getViews getSchemaBuilder beginTransaction commit rollBack tableExists quoteIdentifier rawSelect").split(" "));
// An operation whose class depends on its arguments: [name, argument pattern, kind, class]; the first match wins, no match is the last row.
const ARG_RULES = [
  ["alter_column", /\btype_\s*=/, "alter_column_type", "destructive"],
  ["alter_column", /\bnullable\s*=\s*False\b/, "set_not_null", "destructive"],
  ["alter_column", /\bnew_column_name\s*=/, "rename_column", "breaking"],
  ["alter_column", /(?:)/, "alter_other", "safe"],
];
// Objects of the migration APIs: every method called on one is an operation, so a name the vocabulary does not hold makes the file unanalyzed.
const API_RECEIVERS = ["migrationBuilder", "op", "migrations", "Schema", "DB", "queryInterface", "queryRunner", "schema", "pgm"];
// A parameter or a `with ... as` name that holds one of those objects under another name.
const API_BINDINGS = [/\bMigrationBuilder\s+(\w+)\s*[,)]/g, /\b(\w+)\s*:\s*QueryRunner\b/g, /\bbatch_alter_table\([^\n]*\)\s+as\s+(\w+)\s*:/g];
// The table object of a create or alter block (`|t|`, `function (Blueprint $table)`, `(table) =>`): its methods are column types and modifiers, an open list,
// except a name that begins with a verb that changes or removes, which must be in the vocabulary.
const BUILDER_BINDINGS = [
  /\b(create_table|change_table|create_join_table)\b[^\n]*\|\s*(\w+)\s*\|/g,
  /\bSchema::(create|table)\b[^\n]*\bfunction\s*\(\s*(?:[\w\\]+\s+)?\$(\w+)\s*\)/g,
  /\b(createTable|createTableIfNotExists|alterTable|table)\s*\([^\n]*?(?:\bfunction\s*\(\s*(\w+)\s*\)|\(\s*(\w+)\s*\)\s*=>|\b(\w+)\s*=>)/g,
];
// The blocks that change an existing table: a column type called on their table object is an added column (A452, C10), as a plan row names it.
const ALTER_BLOCKS = new Set(["change_table", "table", "alterTable"]);
const COLUMN_TYPES = new Set(("string text integer bigInteger bigint smallint smallInteger tinyInteger mediumInteger unsignedInteger unsignedBigInteger increments bigIncrements " +
  "boolean date datetime dateTime dateTimeTz timestamp timestampTz timestamps_tz time timeTz decimal float double json jsonb uuid binary enum enu specificType char " +
  "longText mediumText tinyText foreignId foreignUuid foreignUlid ulid year ipAddress macAddress geometry point references belongs_to column numeric real").split(" "));
const CHANGING_VERB = /^(drop|remove|delete|rename|change|alter|modify|truncate|destroy|unset|clear|merge|replace)/i;
// Names that hold a migration object besides the receivers: when one is handed to a call the scan does not know, that code may do anything (A452, C2).
const HELD_OBJECTS = ["knex", "trx", "tx", "connection", "conn", "db", "schema_editor"];
// Members that lead from a migration object to a further object (a connection, an entity manager): only an execute-like call may follow them.
const CONTAINERS = new Set(["manager", "connection", "sequelize", "getConnection"]);
const EXEC_NAMES = new Set("execute exec raw query statement unprepared queryRaw runSql transaction select".split(" "));
// PHP: the chained calls of a `DB::table(...)` query that the scan reads (the changing ones are actions by TOKENS); any other is unanalyzed.
const DB_CHAIN = new Set("table where whereIn whereNotIn whereNull whereNotNull orWhere orWhereNull whereRaw orderBy limit insert insertOrIgnore update delete truncate statement unprepared".split(" "));
const PHP_CONDITION = new Set("hasTable hasColumn hasColumns hasIndex getDriverName getConnection connection".split(" "));
const CALL_KEYWORDS = new Set("if elseif while for foreach switch return await typeof catch function def func elif and or not new yield in of with assert".split(" "));
// Words that start a statement in the migration DSLs without a receiver and are no operation.
const DSL_WORDS = new Set(("if unless else elsif end do begin rescue ensure return case when while until for yield raise next break puts print then not and or def defp defmodule class module private " +
  "require require_relative include extend loop use import alias cond fn with true false nil self super").split(" "));
// Liquibase: elements that hold or describe a change and are none themselves.
const CHANGELOG_NEUTRAL = new Set("databaseChangeLog changeSet column constraints comment where whereParams param rollback include includeAll property validCheckSum sql preConditions output empty stop".split(" "));

// The table (and for a column operation the column) a call names: named arguments first, then the first quoted or symbol argument.
const objectOf = (args, kind) => {
  const t = /\b(?:tableName|table_name|table)\s*[:=]\s*['"]([\w.]+)['"]/.exec(args), n = /\b(?:name|column_name|columnName)\s*[:=]\s*['"]([\w.]+)['"]/.exec(args);
  if (t) return (t[1] + (n && /column|not_null|default/.test(kind) ? `.${n[1]}` : "")).toLowerCase();
  const m = n || /^\s*\(?\s*['"`:]([\w.]+)/.exec(args) || /^\s*\(?\s*\w+\s*\(\s*['"`:]([\w.]+)/.exec(args);
  return m ? m[1].toLowerCase() : "?";
};

// The operations of a non-SQL migration that the name tables can place: `ops` (line, name, kind, class, object) and `unknown` (line, name, why).
function enumerateOps(src, file = "") {
  const masked = maskCode(src);
  const lang = langOf(file, src);
  const ops = [], unknown = [];
  const lineAt = (idx) => masked.slice(0, idx).split("\n").length;
  const argsAt = (idx) => { // the text of the call that starts at idx (to the matching parenthesis, or the end of the line), with the strings in it
    let j = idx; while (masked[j] === " " || masked[j] === "\t") j++;
    if (masked[j] === "<") { const g = masked.indexOf(">", j); if (g !== -1 && g < masked.indexOf("\n", j) + 1) j = g + 1; } // a type argument: AddColumn<string>(
    if (masked[j] !== "(") return src.slice(idx, (src.indexOf("\n", idx) + 1 || src.length + 1) - 1);
    let depth = 0;
    for (let k = j; k < masked.length; k++) { if (masked[k] === "(") depth++; else if (masked[k] === ")" && --depth === 0) return src.slice(j, k + 1); }
    return src.slice(j);
  };
  const afterCall = (idx) => { // the index after the call that starts at idx (its argument list, when it has one)
    let j = idx; while (masked[j] === " " || masked[j] === "\t") j++;
    if (masked[j] !== "(") return idx;
    for (let k = j, depth = 0; k < masked.length; k++) { if (masked[k] === "(") depth++; else if (masked[k] === ")" && --depth === 0) return k + 1; }
    return masked.length;
  };
  const place = (name, idx, end, strict, why, builder = null) => {
    const line = lineAt(idx);
    const args = argsAt(end);
    if (CONTAINERS.has(name) && !builder) { // a member that leads to a further object: an execute-like call or an operation the tables know may follow it
      const from = afterCall(end);
      const next = /^\s*(?:\.|->)\s*([A-Za-z_]\w*)/.exec(masked.slice(from));
      if (next && !EXEC_NAMES.has(next[1])) {
        if ((OP_VOCAB.has(next[1]) || OP_NEUTRAL.has(next[1])) && !CONTAINERS.has(next[1])) return place(next[1], from + next.index, from + next[0].length, true, why);
        unknown.push({ line, name: `${name}.${next[1]}`, why: "a call through an object of the migration API that the scan does not read" });
        return;
      }
    }
    const rule = ARG_RULES.find(([n, re]) => n === name && re.test(args));
    const known = rule ? { kind: rule[2], class: rule[3] } : OP_VOCAB.get(name);
    if (builder && builder.alter && COLUMN_TYPES.has(name) && !/(?:\.alter|->change)\s*\(/.test(masked.slice(end, (masked.indexOf("\n", end) + 1 || masked.length + 1) - 1))) {
      const col = objectOf(args, "add_column");
      ops.push({ line, name, kind: "add_column", class: "safe", object: builder.table !== "?" && col !== "?" ? `${builder.table}.${col}` : col });
    } else if (known && !(builder && known.class === "safe")) ops.push({ line, name, ...known, object: objectOf(args, known.kind) });
    else if (known || (builder && !strict)) ops.push({ line, name, kind: "other", class: "none", object: "" }); // a column or an index of a table: read, and no action of its own
    else if (!OP_NEUTRAL.has(name) && strict) unknown.push({ line, name, why });
  };
  const bound = (list, base) => {
    const names = new Set(base);
    for (const re of list) for (const m of masked.matchAll(re)) names.add(m[1] || m[2] || m[3]);
    return [...names].filter(Boolean);
  };
  const alt = (names) => names.map((x) => x.replace(/[$]/g, "\\$")).join("|");
  const apiNames = bound(API_BINDINGS, API_RECEIVERS);
  for (const m of masked.matchAll(new RegExp(String.raw`(?:(?<![\w$.>:])(?:${alt(apiNames)})|\b(?:knex|this|trx)\.schema)\s*(?:\.|::)\s*([A-Za-z_]\w*)`, "g")))
    place(m[1], m.index, m.index + m[0].length, true, "an operation of the migration API that the scan does not know");
  // the table objects of create and alter blocks, each with the block it belongs to and the table it names
  const builders = [];
  for (const re of BUILDER_BINDINGS) for (const m of masked.matchAll(re)) {
    const name = m[2] || m[3] || m[4];
    if (!name) continue;
    const call = m.index + m[0].indexOf(m[1]) + m[1].length;
    const args = argsAt(call);
    const t = /^\s*\(?\s*['"`:]([\w.]+)/.exec(args);
    builders.push({ at: m.index, name, alter: ALTER_BLOCKS.has(m[1]), table: t ? t[1].toLowerCase() : "?" });
  }
  const builderNames = [...new Set(builders.map((b) => b.name))];
  if (builderNames.length) {
    for (const m of masked.matchAll(new RegExp(String.raw`(?<![\w$.>:])\$?(${alt(builderNames)})\s*(?:\.|->)\s*([A-Za-z_]\w*)`, "g"))) {
      const b = builders.filter((x) => x.name === m[1] && x.at <= m.index).pop() || { alter: false, table: "?" };
      place(m[2], m.index, m.index + m[0].length, CHANGING_VERB.test(m[2]), "a table operation that changes or removes and that the scan does not know", b);
    }
  }
  // A452 (C2): a migration object handed to a call the scan does not know (a helper, an extension, a function of the file) may do anything with it
  const held = [...new Set([...apiNames, ...HELD_OBJECTS, ...builderNames])];
  for (const m of masked.matchAll(new RegExp(String.raw`([(,])\s*\$?(?:${alt(held)})\s*(?=[,)])`, "g"))) {
    let depth = 0, open = -1, close = -1;
    for (let k = m.index; k >= 0; k--) { if (masked[k] === ")") depth++; else if (masked[k] === "(") { if (depth === 0) { open = k; break; } depth--; } }
    if (open < 0) continue;
    for (let k = open, d = 0; k < masked.length; k++) { if (masked[k] === "(") d++; else if (masked[k] === ")" && --d === 0) { close = k; break; } }
    if (close < 0 || /^\)\s*(?:=>|\{|:|use\b)/.test(masked.slice(close))) continue; // a parameter list, not a call
    const callee = /([A-Za-z_][\w$]*)\s*$/.exec(masked.slice(0, open));
    if (callee && (CALL_KEYWORDS.has(callee[1]) || /\b(?:function|def|func)\s+[\w$]*\s*$/.test(masked.slice(Math.max(0, open - 60), open)))) continue;
    unknown.push({ line: lineAt(m.index), name: callee ? callee[1] : "(call)", why: "a call that receives an object of the migration API and that the scan does not read" });
  }
  // A452 (C3): PHP, the up method: every statement is a schema-builder operation or a DB query the scan reads; any other may do anything
  if (lang === "php") phpUpStatements(masked, lineAt, unknown);
  // Rails and Ecto: inside `def up`, `def change` and `def down` a line that starts with a bare word is an operation of the DSL
  const lines = masked.split("\n");
  const indent = (l) => l.match(/^[ \t]*/)[0].length;
  let offset = 0;
  const starts = lines.map((l) => { const o = offset; offset += l.length + 1; return o; });
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*def\s+(?:up|change|down)\s*(?:\(\s*\))?\s*(?:do\b.*)?$/.test(lines[i])) continue;
    const ind = indent(lines[i]);
    let created = -1; // the indentation of an open `create ... do` block: its lines describe the new table
    for (let j = i + 1; j < lines.length && (!lines[j].trim() || indent(lines[j]) > ind); j++) {
      if (!lines[j].trim()) continue;
      if (created >= 0 && indent(lines[j]) > created) continue;
      created = -1;
      const k = /^([ \t]*)([A-Z]\w*(?:(?:::|\.)[A-Z]\w*)*)\s*\.\s*[a-z_]/.exec(lines[j]);
      if (k && !/[,\\]\s*$/.test(lines[j - 1] || "")) { unknown.push({ line: j + 1, name: k[2], why: "model or library code called in the migration, which the scan does not read" }); continue; }
      const m = /^([ \t]*)([a-z_]\w*[!?]?)(.*)$/.exec(lines[j]);
      // not a statement of the DSL: a keyword, a call on an object, a hash key, an assignment or an operator, the continuation of the line before
      if (!m || DSL_WORDS.has(m[2]) || /^(?:[.,:?[]|\s*(?:[-+*\/%|&^]?=(?!=)|[-+*\/%<>|&]{1,2}\s))/.test(m[3]) || /[,\\]\s*$/.test(lines[j - 1] || "")) continue;
      const at = starts[j] + m[1].length;
      const sub = /^\s*\(?\s*(index|unique_index|constraint|table)\b/.exec(m[3]);
      const before = ops.length;
      place(m[2], at, at + m[2].length, true, "a statement of the migration DSL that the scan does not know");
      const op = ops[before];
      if (op && op.kind === "create_table" && /\bdo\b\s*(?:\|[^|]*\|)?\s*$/.test(lines[j])) created = indent(lines[j]);
      if (op && sub && sub[1] !== "table") { // `create index(...)`, `drop constraint(...)`: the object named decides the kind
        if (op.kind === "create_table") op.kind = sub[1] === "constraint" ? "add_constraint" : "create_index";
        else if (op.kind === "drop_table") { op.kind = sub[1] === "constraint" ? "drop_constraint" : "drop_index"; op.class = "breaking"; }
      }
    }
  }
  return { ops, unknown };
}

// PHP (A452, C3): the statements of `function up(` at its top level. A statement is read when it is a `Schema::` call (its operations are placed by
// name), a `DB::` call whose chained calls are all in DB_CHAIN, or the head of an `if` whose condition only asks what exists; any other statement
// (model code, a helper, `$this->...`, a loop) is unanalyzed.
function phpUpStatements(masked, lineAt, unknown) {
  // every `function up(` of the file is up path (a helper class with its own `up` cannot hide the migration's)
  for (const up of masked.matchAll(/\bfunction\s+up\s*\(/g)) {
    const open = masked.indexOf("{", up.index);
    if (open === -1) continue;
    const end = blockEnd(masked, open) - 1;
    phpTopStatements(masked, open, end, lineAt, unknown);
    phpNestedCalls(masked, open, end, lineAt, unknown);
  }
}
const PHP_FACADE = /^\\?(?:Illuminate\\Support\\Facades\\)?(Schema|DB)$/;
// A452 round 2: the whole up body, nested code included (closures, arguments): a static call on a class other than the Schema and DB facades, and a
// `->` call whose chain does not start at the table object of a schema closure, at `Schema::` or at a `DB::` query of DB_CHAIN calls, is unanalyzed.
function phpNestedCalls(masked, open, end, lineAt, unknown) {
  const body = masked.slice(open, end);
  const blueprints = new Set([...body.matchAll(/\bSchema\s*::\s*(?:create|table)\b[^;]*?\b(?:function|fn)\s*\(\s*(?:[\w\\]+\s+)?\$(\w+)\s*\)/g)].map((m) => m[1]));
  const flag = (idx, name) => unknown.push({ line: lineAt(idx), name, why: "a call of the up method that is not a schema-builder operation the scan reads" });
  for (const m of body.matchAll(/(\\?(?:[A-Za-z_]\w*\\)*[A-Za-z_]\w*)\s*::\s*([A-Za-z_]\w*)\s*\(/g)) {
    if (!PHP_FACADE.test(m[1])) flag(open + m.index, `${m[1]}::${m[2]}`);
  }
  // the start of the chain a `->` call at IDX belongs to
  const rootOf = (idx) => {
    let j = idx - 1;
    for (;;) {
      while (j >= 0 && /\s/.test(masked[j])) j--;
      if (masked[j] === ")" || masked[j] === "]") { for (let d = 0; j >= 0; j--) { if (masked[j] === ")" || masked[j] === "]") d++; else if ((masked[j] === "(" || masked[j] === "[") && --d === 0) break; } j--; while (j >= 0 && /\s/.test(masked[j])) j--; }
      while (j >= 0 && /[\w$\\]/.test(masked[j])) j--;
      let k = j; while (k >= 0 && /\s/.test(masked[k])) k--;
      if ((masked[k] === ">" && masked[k - 1] === "-") || (masked[k] === ":" && masked[k - 1] === ":")) { j = k - 2; if (masked[j] === "?") j--; continue; }
      return masked.slice(j + 1, idx).trim();
    }
  };
  for (const m of body.matchAll(/(\??->)\s*([A-Za-z_]\w*)\s*\(/g)) {
    const at = open + m.index;
    const root = rootOf(at);
    const head = /^(\$\w+|\\?[\w\\]+\s*::)/.exec(root);
    if (head && head[1].startsWith("$") && blueprints.has(head[1].slice(1))) continue;
    const fac = head && !head[1].startsWith("$") ? PHP_FACADE.exec(head[1].replace(/\s*::$/, "")) : null;
    if (fac && (fac[1] === "Schema" || DB_CHAIN.has(m[2]))) continue;
    flag(at, `${root.slice(0, 30)}->${m[2]}`);
  }
}
function phpTopStatements(masked, open, end, lineAt, unknown) {
  const pieces = [];
  let start = open + 1;
  for (let k = open + 1, paren = 0; k < end; k++) {
    const c = masked[k];
    if (c === "(" || c === "[") paren++; else if (c === ")" || c === "]") paren--;
    else if (paren === 0 && (c === "{" || c === "}" || c === ";")) { pieces.push([start, k]); start = k + 1; }
  }
  pieces.push([start, end]);
  const top = (t) => { let d = 0, o = ""; for (const c of t) { if (c === "(" || c === "[") d++; else if (c === ")" || c === "]") d--; else if (d === 0) o += c; } return o; };
  for (const [a, b] of pieces) {
    const t = masked.slice(a, b).trim();
    if (!t || /^(?:else|return)$/.test(t)) continue;
    const at = lineAt(a + masked.slice(a, b).search(/\S/));
    const calls = [...t.matchAll(/(?:::|->)\s*([A-Za-z_]\w*)/g)].map((m) => m[1]);
    if (/^(?:if|elseif|else\s+if)\s*\(/.test(t)) { if (calls.every((c) => PHP_CONDITION.has(c))) continue; }
    else if (/^\\?(?:Illuminate\\Support\\Facades\\)?Schema\s*::/.test(t)) continue;
    else if (/^\\?(?:Illuminate\\Support\\Facades\\)?DB\s*::/.test(t)) { const chain = [...top(t).matchAll(/(?:::|->)\s*([A-Za-z_]\w*)/g)].map((m) => m[1]); if (chain.every((c) => DB_CHAIN.has(c))) continue; }
    unknown.push({ line: at, name: t.split(/[\s(;]/)[0].slice(0, 40), why: "a statement of the up method that is not a schema-builder operation the scan reads" });
  }
}

// Liquibase changelogs in XML and YAML: every change element is an operation; `sql` bodies are classified as SQL. `null` when the file is neither.
function changelogOps(src, file = "") {
  const ops = [], unknown = [], sql = [];
  const kind = changelogKind(src, langOf(file, src));
  const lineAt = (text, idx) => text.slice(0, idx).split("\n").length;
  const name = (n, line, attrs) => {
    if (CHANGELOG_NEUTRAL.has(n)) return;
    const known = OP_VOCAB.get(n);
    if (known) ops.push({ line, name: n, ...known, object: attrs });
    else unknown.push({ line, name: n, why: "a change type that the scan does not know" });
  };
  if (kind === "xml") {
    const xml = src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " ")).replace(/<preConditions\b[\s\S]*?<\/preConditions>/g, (m) => m.replace(/[^\n]/g, " "));
    for (const m of xml.matchAll(/<sql\b[^>]*>([\s\S]*?)<\/sql>/g)) sql.push({ line: lineAt(xml, m.index + m[0].indexOf(m[1])), text: m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, (c) => " ".repeat(c.length)) });
    for (const m of xml.replace(/(<sql\b[^>]*>)([\s\S]*?)(<\/sql>)/g, (all, a, b, c) => a + b.replace(/[^\n]/g, " ") + c).matchAll(/<([A-Za-z][\w.-]*)(?::([A-Za-z][\w.-]*))?\b([^>]*)>/g)) {
      const t = /\btableName\s*=\s*"([^"]+)"/.exec(m[3]); const c = /\bcolumnName\s*=\s*"([^"]+)"/.exec(m[3]);
      name(m[2] ? `${m[1]}:${m[2]}` : m[1], lineAt(xml, m.index), t ? (t[1] + (c ? `.${c[1]}` : "")).toLowerCase() : "?");
    }
    return { ops, unknown, sql };
  }
  if (kind === "yaml") {
    const lines = src.split("\n");
    const indent = (l) => l.match(/^[ \t]*/)[0].length;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].replace(/\s+#.*$/, "");
      const pre = /^(\s*)(?:-\s+)?preConditions\s*:/.exec(l);
      if (pre) { while (i + 1 < lines.length && (!lines[i + 1].trim() || indent(lines[i + 1]) > pre[1].length)) i++; continue; }
      const s = /^(\s*)(?:-\s+)?sql\s*:\s*(\S.*)$/.exec(l);
      if (s) {
        if (/^[|>][+-]?\d?$/.test(s[2])) { const body = []; const at = i + 2; while (i + 1 < lines.length && (!lines[i + 1].trim() || indent(lines[i + 1]) > s[1].length)) body.push(lines[++i]); sql.push({ line: at, text: body.join("\n") }); }
        else sql.push({ line: i + 1, text: s[2].replace(/^(['"])([\s\S]*)\1$/, "$2") });
        continue;
      }
      const item = /^\s*-\s+([A-Za-z]\w*)\s*:/.exec(l);
      if (!item) continue;
      let attrs = "?";
      for (let j = i; j < Math.min(lines.length, i + 6); j++) { const t = /\btableName\s*:\s*['"]?([\w.]+)/.exec(lines[j]); if (t) { attrs = t[1].toLowerCase(); break; } }
      name(item[1], i + 1, attrs);
    }
    return { ops, unknown, sql };
  }
  if (kind === "json") return { ops, sql, unknown: [{ line: 1, name: "databaseChangeLog", why: "a Liquibase changelog in JSON, which the scan does not read" }] };
  return null;
}

function downCall(src, file, down) {
  const masked = maskCode(src);
  const calls = /\.rb$/i.test(file)
    ? /(?<!\bdef\s+)(?:\b[\w]+(?:\.[\w]+)*\s*\.\s*down\b(?!\s*(?:do\b|\{))|\brevert(?:[ \t]+|[ \t]*\([ \t]*)[A-Z]\w*(?:::[A-Z]\w*)*)/g
    : /(?:\.|->|::)\s*(?:down|downgrade|Down)\s*(?=\()/g;
  for (const m of masked.matchAll(calls)) {
    const line = masked.slice(0, m.index).split("\n").length;
    if (inRanges(down, line)) continue;
    return `${m[0].trim()} (line ${line}) can run another migration's down path`;
  }
  return null;
}

export function unanalyzedReason(src, actions, file = "") {
  const code = stripCodeComments(src);
  const down = downRanges(src, file);
  const log = changelogOps(src, file);
  if (!log) {
    const call = downCall(src, file, down);
    if (call) return call;
    for (const m of code.matchAll(EXEC_CALL)) {
      const name = m[1] || m[2];
      const paren = /\($|\(\s*$/.test(m[0]);
      let rest = code.slice(m.index + m[0].length);
      if (paren) rest = rest.replace(/^\s+/, ""); // the argument of a call may start on the next line
      if (/Context$/.test(name)) rest = rest.replace(/^\s*[A-Za-z_][\w.]*(?:\(\s*\))?\s*,\s*/, ""); // the context argument comes before the SQL
      if (/^[=.:,)]|^(?:do|if|unless|end)\b/.test(rest) || /^\s*$/.test(rest.split("\n")[0])) continue; // not a call with an argument
      const arg = execArgument(rest, paren);
      if (arg === null) return `SQL or an operation is built at run time (a non-literal argument to ${name}): the statement cannot be read statically`;
      if (!SQL_VERB.test(arg)) return `${name} receives a string that is not a recognised SQL statement: it cannot be classified`;
    }
  }
  const { ops, unknown } = log || enumerateOps(src, file);
  // A452: an operation of the up path that the scan cannot place is never silently additive (the down path is recorded, not decided on)
  const first = unknown.find((u) => !inRanges(down, u.line));
  if (first) return `${first.name} (line ${first.line}) is ${first.why}: what it does to stored data cannot be read from the text`;
  if (!actions.length && !ops.length && !KNOWN_OPS.test(code)) return "no recognised migration operation (no schema token and no SQL literal): the file was not understood";
  return null;
}

// A file that describes a model and holds no migration operation (A452): the designer file and the model snapshot an EF Core migration is written with.
// Decided by the shape of the content alone: a `BuildTargetModel` or `BuildModel` method on a class marked `[DbContext(` that is a migration's partial
// (`[Migration(`) or a `ModelSnapshot`, and nothing else that could run: no use of a migration builder anywhere, and outside that one method no call
// and no other method (attributes and a property with a literal value are all the generated files hold). A455: inside that method every statement must be what
// the generator writes (`modelBuilderStatementsOnly`); a call of anything else there (`File.Delete(...)`) makes the file code. Anything more is scanned as code.
// A shape check, not a proof: an allowed builder name that a project extension method shadows is accepted; the SECURITY review still reads every file.
export function isModelDescription(src) {
  const code = maskCode(src);
  if (!(/\[\s*DbContext\s*\(/.test(code) && (/\[\s*Migration\s*\(/.test(code) || /:\s*ModelSnapshot\b/.test(code)))) return false;
  if (/migrationbuilder/i.test(code)) return false;
  // A455 fix round 3: an alias can make an allowed name (`SqlServerModelBuilderExtensions`) point at another type, so a file with a `using <Name> = ...;` alias,
  // a `global using` or an `extern alias` is code
  if (/\busing\s+@?[A-Za-z_]\w*\s*=|\bglobal\s+using\b|\bextern\s+alias\b/.test(code)) return false;
  const builds = [...code.matchAll(/\boverride\s+void\s+Build(?:Target)?Model\s*\(\s*ModelBuilder\s+(\w+)\s*\)\s*\{/g)];
  if (builds.length !== 1 || !balanced(code)) return false;
  const open = builds[0].index + builds[0][0].length - 1;
  const close = blockEnd(code, open);
  if (!modelBuilderStatementsOnly(code.slice(open + 1, close - 1), src.slice(open + 1, close - 1), builds[0][1])) return false;
  let rest = code.slice(0, builds[0].index) + code.slice(close);
  for (let prev = ""; prev !== rest;) { prev = rest; rest = rest.replace(/\[\s*(?:DbContext|Migration)\s*\((?:[^()]|\([^()]*\))*\)\s*\]/g, ""); }
  if (/[(]|=>\s*[^\s"]/.test(rest)) return false;
  // A455 review round 2: one type in the file, and its body holds nothing but the build method and, in a snapshot, the generated `LastMigrationId` property: no field, other
  // property, event, initializer, constructor or nested type
  if ((code.match(/\b(class|struct|interface|record|enum|delegate)\b/g) ?? []).length !== 1) return false;
  const cls = /\bclass\s+\w+\s*(?::\s*ModelSnapshot\s*)?\{/.exec(code);
  if (!cls || cls.index > builds[0].index) return false;
  const bodyOpen = cls.index + cls[0].length - 1;
  const bodyClose = blockEnd(code, bodyOpen);
  if (bodyClose < close) return false;
  const body = code.slice(bodyOpen + 1, builds[0].index).replace(/\b(protected|public|internal|private)\s*$/, "") + code.slice(close, bodyClose - 1);
  return /^\s*(public\s+override\s+string\s+LastMigrationId\s*=>\s*"[^"]*"\s*;)?\s*$/.test(body);
}

// The body of a generated `BuildModel`/`BuildTargetModel` (A455, fail closed): nothing but statements on the model builder parameter PARAM, on the parameter of a
// builder lambda nested in it, or on a local the generator assigns from one (`var id = b.Property<int>("Id")...;`), and the provider's static extension calls whose
// first argument is such a builder (`SqlServerPropertyBuilderExtensions.UseIdentityColumn(id);`). An argument is a literal, a constant or enum member (`DeleteBehavior.Cascade`),
// `typeof(...)`, a nested builder lambda, another such chain, an anonymous seed object (`new { Id = 1 }`), an array of literals, or a value of a plain data type
// (`new DateTime(...)`, `new Guid(...)`, `new byte[0]`); `#pragma warning` lines and braces too. Anything else (any other call, assignment, loop, interpolated or
// raw string) makes it code. MASKED has its strings blanked, RAW is the same span unmasked.
// A455 review round 2, allow-lists (fail closed): the provider extension calls that real generated files show (the six EF Core fixtures of this repository), and the model-building
// API names a chain may use: those the fixtures show plus the EF Core builder surface the generator is known to write. A name not listed (`.Model`, `.GetType`, a custom extension)
// makes the file code; a real generated file that uses an unlisted name is then read by a reviewer, the safe side.
const EXT_CALLS = new Set(["NpgsqlModelBuilderExtensions.HasPostgresExtension", "NpgsqlModelBuilderExtensions.UseIdentityByDefaultColumns", "NpgsqlPropertyBuilderExtensions.UseIdentityByDefaultColumn",
  "SqlServerModelBuilderExtensions.UseIdentityColumns", "SqlServerPropertyBuilderExtensions.UseIdentityColumn"]);
// A486 adds HasColumnName, which EF Core emits for configured column names.
const BUILDER_NAMES = new Set(("Property HasColumnType HasColumnName IsRequired Entity ValueGeneratedOnAdd ValueGeneratedOnAddOrUpdate ValueGeneratedOnUpdate ValueGeneratedNever ToTable ToView Navigation " +
  "HasKey HasIndex HasForeignKey HasAnnotation HasData WithMany WithOne OnDelete IsUnique HasOne HasMany HasDefaultSchema WithOwner OwnsOne OwnsMany StartsAt IncrementsBy " +
  "HasSequence HasPrecision HasMaxLength HasFilter HasDefaultValueSql HasDefaultValue HasComputedColumnSql HasCheckConstraint IsConcurrencyToken HasDiscriminator HasValue " +
  "HasBaseType HasDatabaseName HasComment IsUnicode IsFixedLength HasConstraintName HasPrincipalKey HasName IsDescending ToJson").split(" "));
const DATA_TYPES = new Set(["DateTime", "DateTimeOffset", "Guid", "TimeSpan", "DateOnly", "TimeOnly", "decimal", "BigInteger"]);
const ARRAY_TYPES = new Set(["byte", "sbyte", "short", "ushort", "int", "uint", "long", "ulong", "float", "double", "decimal", "bool", "char", "string", "Guid", "DateTime", "object"]);
export function modelBuilderStatementsOnly(masked, raw, param) {
  if (/\$\s*@?"|@\$"|"""/.test(raw)) return false;
  const toks = [];
  for (let i = 0; i < masked.length;) {
    const c = masked[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "#") { const e = masked.indexOf("\n", i); const line = masked.slice(i, e < 0 ? masked.length : e); if (!/^#pragma\s+warning\s+(disable|restore)\b[\w\s,]*$/.test(line.trim())) return false; i = e < 0 ? masked.length : e; continue; }
    if (c === '"' || (c === "@" && masked[i + 1] === '"')) { const s = masked.indexOf('"', c === "@" ? i + 2 : i + 1); if (s < 0) return false; toks.push({ t: "str" }); i = s + 1; continue; }
    if (c === "'") { const s = masked.indexOf("'", i + 1); if (s < 0) return false; toks.push({ t: "str" }); i = s + 1; continue; }
    let m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(masked.slice(i, i + 200));
    if (m) { toks.push({ t: "id", v: m[0] }); i += m[0].length; continue; }
    m = /^[0-9][0-9A-Za-z_.]*/.exec(masked.slice(i, i + 200));
    if (m) { if (!/^[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9]+)?[mMdDfFlLuU]{0,2}$/.test(m[0])) return false; toks.push({ t: "num" }); i += m[0].length; continue; }
    if (masked.startsWith("=>", i)) { toks.push({ t: "=>" }); i += 2; continue; }
    if ("{}()[]<>.,;=-?:".includes(c)) { toks.push({ t: c }); i++; continue; }
    return false;
  }
  const allowed = new Set([param]);
  let k = 0;
  const peek = (o = 0) => toks[k + o] ?? { t: "end" };
  const eat = (t) => { if (peek().t !== t) throw 0; return toks[k++]; };
  const isId = (o = 0) => peek(o).t === "id";
  const typeArgs = () => { // <int>, <byte[]>, <Dictionary<string, object>>
    eat("<"); let d = 1;
    while (d > 0) { const x = toks[k++]; if (!x) throw 0; if (x.t === "<") d++; else if (x.t === ">") d--; else if (!["id", ".", ",", "?", "[", "]"].includes(x.t)) throw 0; }
  };
  const args = (close) => { if (peek().t === close) { k++; return; } for (;;) { if (isId() && peek(1).t === ":") k += 2; expr(); if (peek().t === ",") { k++; continue; } eat(close); return; } };
  const tail = () => { let n = 0; while (peek().t === ".") { k++; if (!BUILDER_NAMES.has(eat("id").v)) throw 0; if (peek().t === "<") typeArgs(); if (peek().t === "(") { k++; args(")"); } else throw 0; n++; } return n; };
  const chain = () => { const v = eat("id").v; if (!allowed.has(v)) throw 0; tail(); };
  const lambda = () => {
    if (peek().t === "(") { k++; for (;;) { allowed.add(eat("id").v); if (peek().t === ",") { k++; continue; } eat(")"); break; } } else allowed.add(eat("id").v);
    eat("=>");
    if (peek().t === "{") { k++; while (peek().t !== "}") stmt(); k++; } else expr();
  };
  const newExpr = () => {
    eat("id"); // `new`
    if (peek().t === "{") { k++; while (peek().t !== "}") { eat("id"); eat("="); expr(); if (peek().t === ",") k++; else break; } eat("}"); return; }
    if (peek().t === "[") { eat("["); eat("]"); eat("{"); args("}"); return; }
    let ty = eat("id").v;
    if (ty === "System" && peek().t === ".") { k++; ty = eat("id").v; }
    if (peek().t === "[") { if (!ARRAY_TYPES.has(ty)) throw 0; k++; if (peek().t === "num") k++; eat("]"); if (peek().t === "{") { k++; args("}"); } return; }
    if (!DATA_TYPES.has(ty)) throw 0;
    eat("("); args(")");
  };
  const expr = () => {
    const x = peek();
    if (x.t === "-") { k++; eat("num"); return; }
    if (x.t === "num" || x.t === "str") { k++; return; }
    if (x.t === "(") { // a lambda with a parameter list
      let j = k + 1; while (toks[j] && toks[j].t !== ")") j++;
      if (toks[j + 1]?.t !== "=>") throw 0;
      lambda(); return;
    }
    if (x.t !== "id") throw 0;
    if (["null", "true", "false"].includes(x.v)) { k++; return; }
    if (x.v === "typeof") { k++; eat("("); eat("id"); while (peek().t === ".") { k++; eat("id"); } if (peek().t === "<") typeArgs(); eat(")"); return; }
    if (x.v === "new") { newExpr(); return; }
    if (peek(1).t === "=>") { lambda(); return; }
    if (allowed.has(x.v)) { chain(); return; }
    k++; // a constant or an enum member: dotted names, no call
    while (peek().t === ".") { k++; eat("id"); }
    if (peek().t === "(" || peek().t === "<") throw 0;
  };
  const stmt = () => {
    if (isId() && peek().v === "var" && isId(1) && peek(2).t === "=") { k++; const name = eat("id").v; k++; chain(); eat(";"); allowed.add(name); return; }
    if (isId() && peek(1).t === "." && isId(2) && EXT_CALLS.has(`${peek().v}.${peek(2).v}`)) { k += 3; eat("("); if (!(isId() && allowed.has(peek().v))) throw 0; args(")"); eat(";"); return; }
    const v = eat("id").v; if (!allowed.has(v)) throw 0;
    if (tail() === 0) throw 0;
    eat(";");
  };
  try { while (k < toks.length) stmt(); return true; } catch { return false; }
}

// A file that is a down migration by its name (A452): `down.sql` beside `up.sql`, `<name>.down.sql` beside `<name>.up.sql` (both must be readable, so the
// name alone moves nothing to the down path), and an undo file `U<version>__<name>.sql` of the versioned naming that pairs it with `V<version>__`.
export function isDownFile(file, read) {
  const p = String(file || "").replace(/\\/g, "/");
  const dir = p.slice(0, p.lastIndexOf("/") + 1), base = p.slice(dir.length);
  const has = (f) => { try { return typeof read(f) === "string"; } catch { return false; } };
  if (/^U\d[\w.]*__.+\.sql$/.test(base)) return true;
  if (!read) return false;
  if (/^down\.sql$/i.test(base)) return has(`${dir}up.sql`);
  const m = /^(.+)\.down\.sql$/i.exec(base);
  return !!m && has(`${dir}${m[1]}.up.sql`);
}

// A file a tool runs whole, by its name: `<name>.up.sql`, `up.sql`, a Flyway `V<version>__` or `R__` file, a `migration.sql` in a `migrations/<name>/` folder.
// The down markers of goose, dbmate and sql-migrate in it are plain comments (A452 final round).
function runsWhole(file) {
  const p = String(file || "").replace(/\\/g, "/");
  const base = p.slice(p.lastIndexOf("/") + 1);
  return /\.up\.sql$/i.test(base) || /^up\.sql$/i.test(base) || /^V\d[\w.]*__.+\.sql$/i.test(base) || /^R__.+\.sql$/i.test(base) || /(?:^|\/)migrations\/[^/]+\/migration\.sql$/i.test(p);
}

// End (exclusive) of the block or statement that starts at `from` in masked code: the brace that closes the first one opened, or, when none opens first,
// the `;` that ends the statement or the brace that closes the enclosing block.
function blockEnd(masked, from) {
  let depth = 0, paren = 0, seen = false;
  for (let i = from; i < masked.length; i++) {
    const c = masked[i];
    if (c === "(" || c === "[") paren++;
    else if (c === ")" || c === "]") { if (--paren < 0 && !seen) return i; }
    else if (c === "{") { depth++; seen = true; }
    else if (c === "}") { if (!seen) return i; if (--depth <= 0) return i + 1; }
    else if ((c === ";" || c === ",") && !seen && paren <= 0) return c === ";" ? i + 1 : i;
  }
  return masked.length;
}
// The spans of the real `<rollback>` elements of a Liquibase XML changelog (A452), read by a tag scan that honours quoted attribute values and blanks
// before `>`; comments, CDATA sections and the text of elements that hold text are skipped. `null` when the rollback tags do not pair up exactly.
const XML_TEXT_ELEMENTS = new Set("sql comment createProcedure createView modifySql where output".split(" "));
function xmlRollbackSpans(src) {
  const spans = [];
  let open = -1;
  const n = src.length;
  for (let i = 0; i < n; i++) {
    if (src[i] !== "<") continue;
    if (src.startsWith("<!--", i)) { const e = src.indexOf("-->", i + 4); if (e === -1) return null; i = e + 2; continue; }
    if (src.startsWith("<![CDATA[", i)) { const e = src.indexOf("]]>", i + 9); if (e === -1) return null; i = e + 2; continue; }
    if (src[i + 1] === "?" || src[i + 1] === "!") { const e = src.indexOf(">", i); if (e === -1) return null; i = e; continue; }
    const t = /^<(\/?)\s*([A-Za-z_][\w.:-]*)/.exec(src.slice(i, i + 200));
    if (!t) continue;
    let j = i + t[0].length, quote = "";
    for (; j < n; j++) { const c = src[j]; if (quote) { if (c === quote) quote = ""; } else if (c === '"' || c === "'") quote = c; else if (c === ">") break; }
    if (j >= n) return null;
    const close = t[1] === "/", self = !close && /\/\s*$/.test(src.slice(i, j)), name = t[2];
    if (!close && !self && XML_TEXT_ELEMENTS.has(name)) { // text: skip to the element's own close tag
      const e = new RegExp(String.raw`<\/\s*${name.replace(/[.]/g, "\\.")}\s*>`, "g"); e.lastIndex = j; const m = e.exec(src);
      if (!m) return null; i = m.index + m[0].length - 1; continue;
    }
    if (name === "rollback") {
      if (self) { if (open >= 0) return null; spans.push([i, j + 1]); }
      else if (!close) { if (open >= 0) return null; open = i; }
      else { if (open < 0) return null; spans.push([open, j + 1]); open = -1; }
    }
    i = j;
  }
  return open >= 0 ? null : spans;
}

// Down-path shapes of the brace languages (A452), each only where the format is certain: C# an `override ... Down(` method, PHP `function down(`,
// JavaScript and TypeScript an exported `down` or a `down` member of an object or a class whose value is a function, Go the function goose registers.
const JS_DOWN_EXPORT = /(?<![\w$.])(?:module\.)?exports\.down\s*=|\bexport\s+(?:async\s+)?function\s+down\s*\(|\bexport\s+const\s+down\s*=/g;
const JS_DOWN_MEMBER = /(?<![\w$.])(?:(?:public|protected|private|static|override|async|readonly)\s+)*down\s*(?:\(|:(?!:)|=(?![=>]))/g;
const JS_FUNCTION_VALUE = /^\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=;{}]*)?=>|[A-Za-z_$][\w$]*\s*=>)/;
const CS_DOWN = /\boverride\s+(?:async\s+)?[\w<>.]+\s+Down\s*\(/g;
const PHP_DOWN = /(?<![\w$>:])(?:(?:public|protected|private|static|final)\s+)*function\s+down\s*\(/g;
const GOOSE_REGISTER = /\bgoose\s*\.\s*AddMigration\w*\s*\(\s*(?:[A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)/g;

// Lines (1-based, inclusive) of the down path of a migration, by the format of its language (langOf); a shape that is not certain is the up path
// (A452). SQL: the markers `-- +goose Down`, `-- +migrate Down`, `-- migrate:down` in a comment after the same tool's up
// marker, each down section ending at the next up marker, and none in a file another tool runs whole (runsWhole).
// Python: a module-level `def downgrade|down` or one of a top-level class, and a `reverse_sql=` or `reverse_code=` argument. Ruby and Elixir:
// `def down` of the migration class or module and `<dir>.down` of a `reversible do |dir|` block. C#, PHP, JavaScript, TypeScript and Go: the
// shapes above, read by braces on code with strings and comments blanked; when the braces of the file do not pair up, nothing is down path.
// A Liquibase changelog (XML or YAML by file type and root): the real `<rollback>` elements and `rollback:` keys (none in YAML with an anchor or an
// alias). A file that is a down migration by its name (isDownFile) is the down path as a whole. A line counts only when all of it is inside a
// block, so an operation that shares its line with the start or the end of one stays on the up path.
export function downRanges(src, file = "", read = null) {
  const lines = src.split("\n");
  if (isDownFile(file, read)) return [[1, lines.length]];
  const lang = langOf(file, src);
  const spans = [];
  let off = 0;
  const starts = lines.map((l) => { const o = off; off += l.length + 1; return o; });
  const indent = (l) => l.match(/^[ \t]*/)[0].length;
  const byIndent = (i, from) => { let j = i + 1; const ind = indent(lines[i]); while (j < lines.length && (!lines[j].trim() || indent(lines[j]) > ind)) j++; spans.push([from, starts[j - 1] + lines[j - 1].length]); return j; };
  // the line of the nearest enclosing block opener (less indented, not blank) in masked lines
  const parentLine = (ml, i) => { const ind = indent(ml[i]); for (let k = i - 1; k >= 0; k--) if (ml[k].trim() && indent(ml[k]) < ind) return ml[k]; return null; };
  const named = new Set(); // the names of the down functions found: referenced anywhere outside a down block, they leave the file without a down path (A452)
  let registered = []; // Go: the spans of the down function's name in its registrations, which are no use of it
  if (lang === "sql") {
    if (runsWhole(file)) return []; // a file another tool runs from top to bottom: a marker in it is a comment
    const msk = maskSql(src), ms = msk.split("\n");
    const blocks = []; // block comments: a marker inside one is commented out
    for (let k = 0; k < src.length; k++) if (src.startsWith("/*", k) && msk[k] === " ") { const e = src.indexOf("*/", k + 2); blocks.push([k, e === -1 ? src.length : e + 2]); k = e === -1 ? src.length : e + 1; }
    let open = -1;
    const upSeen = new Set(); // the tools whose up marker came first: a down marker opens a section only after its own tool's up marker
    for (let i = 0; i < lines.length; i++) {
      const mk = /^(\s*)--\s*(\+goose\s+(Up|Down)|\+migrate\s+(Up|Down)|migrate:(up|down))\b/i.exec(lines[i]);
      if (!mk || ms[i].slice(0, mk[0].length).trim() || blocks.some(([a, b]) => starts[i] >= a && starts[i] < b)) continue; // a marker inside a string or a block comment is no marker
      const tool = mk[3] ? "goose" : mk[4] ? "sql-migrate" : "dbmate";
      const down = /down/i.test(mk[3] || mk[4] || mk[5]);
      if (!down) upSeen.add(tool);
      if (down && open < 0 && upSeen.has(tool)) open = starts[i];
      else if (!down && open >= 0) { spans.push([open, starts[i] - 1]); open = -1; }
    }
    if (open >= 0) spans.push([open, src.length]);
  } else if (lang === "py" || lang === "rb" || lang === "ex") {
    const masked = maskCode(src), ml = masked.split("\n");
    const dirs = lang === "rb" ? [...masked.matchAll(/\breversible\s+do\s*\|\s*(\w+)\s*\|/g)].map((m) => m[1]) : [];
    for (let i = 0; i < lines.length; i++) {
      const l = ml[i];
      const pd = lang === "py" ? /^\s*(?:async\s+)?def\s+(downgrade|down)\s*\(/.exec(l) : null;
      if (pd) {
        const p = indent(l) === 0 ? "" : parentLine(ml, i);
        let q = i - 1; while (q >= 0 && !ml[q].trim()) q--;
        const decorated = q >= 0 && /^\s*@/.test(ml[q]); // a decorator may run or replace the function: not certain
        if (!decorated && (p === "" || (p !== null && indent(p) === 0 && /^class\s+\w+.*:\s*$/.test(p)))) { named.add(pd[1]); i = byIndent(i, starts[i] + indent(l)) - 1; continue; }
      }
      if (lang !== "py" && /^\s*def\s+(?:self\.)?down\b(?:\s*\(\s*\))?\s*(?:do\b.*)?$/.test(l)) {
        const p = parentLine(ml, i);
        if (p !== null && (lang === "rb" ? /^\s*class\s+\w/ : /^\s*defmodule\s/).test(p)) { named.add("down"); i = byIndent(i, starts[i] + indent(l)) - 1; continue; }
      }
      for (const d of dirs) {
        const m = new RegExp(String.raw`^\s*${d}\.down\s*(do\b|\{)`).exec(l);
        if (!m) continue;
        if (m[1] === "do") { i = byIndent(i, starts[i] + indent(l)) - 1; break; }
        const at = starts[i] + m[0].length - 1;
        spans.push([starts[i] + indent(l), blockEnd(masked, at)]);
      }
    }
    if (lang === "py") for (const m of masked.matchAll(/\breverse_(?:sql|code)\s*=/g)) spans.push([m.index, blockEnd(masked, m.index + m[0].length)]);
  } else if (lang === "cs" || lang === "php" || lang === "js" || lang === "go") {
    const masked = maskCode(src);
    if (!balanced(masked)) return []; // the structure cannot be trusted: the whole file is the up path
    if (lang === "cs" && /^[ \t]*\x01[ \t]*(?:if|elif|else)\b/m.test(maskCode(src.replace(/^([ \t]*)#/gm, "$1\x01")))) return []; // conditional compilation decides which braces exist: no down path; read on code (comments and strings blanked, the directive's `#` kept from the comment rule)
    const block = (from, at) => { if (!spans.some(([a, b]) => from >= a && from < b)) spans.push([from, blockEnd(masked, at)]); };
    if (lang === "cs") for (const m of masked.matchAll(CS_DOWN)) { named.add("Down"); block(m.index, m.index + m[0].length - 1); }
    if (lang === "php") for (const m of masked.matchAll(PHP_DOWN)) { named.add("down"); block(m.index, m.index + m[0].length - 1); }
    if (lang === "go") {
      for (const r of masked.matchAll(GOOSE_REGISTER)) {
        if (r[1] === "nil") continue;
        named.add(r[1]);
        const at = r.index + r[0].lastIndexOf(r[1]);
        registered.push([at, at + r[1].length]);
        for (const m of masked.matchAll(new RegExp(String.raw`\bfunc\s+${r[1]}\s*\(`, "g"))) block(m.index, m.index + m[0].length - 1);
      }
    }
    if (lang === "js") {
      for (const m of masked.matchAll(JS_DOWN_EXPORT)) named.add("down");
      for (const m of masked.matchAll(JS_DOWN_EXPORT)) block(m.index, m.index + m[0].length - (/\($/.test(m[0]) ? 1 : 0));
      for (const m of masked.matchAll(JS_DOWN_MEMBER)) {
        const prev = masked.slice(0, m.index).replace(/\s+$/, "").slice(-1);
        if (prev && !"{},;".includes(prev)) continue; // a member of an object or a class, not a local name
        const end = m.index + m[0].length;
        if (m[0].endsWith("(")) { // a method: its parameter list, an optional return type, then its body
          let close = end - 1;
          for (let depth = 0; close < masked.length; close++) { if (masked[close] === "(") depth++; else if (masked[close] === ")" && --depth === 0) break; }
          if (!/^\)\s*(?::[^{;=]*)?\{/.test(masked.slice(close))) continue;
          named.add("down"); block(m.index, end - 1);
        } else if (JS_FUNCTION_VALUE.test(masked.slice(end))) { named.add("down"); block(m.index, end); }
      }
    }
  }
  if (named.size) {
    // A452 round 2: up reaching down without a migration object (`downgrade()`, `this.down()`, `exports.up = exports.down`, `alias_method :up, :down`, a Go
    // function registered as an up function too): a name of a down function used anywhere outside its own block leaves the whole file the up path.
    // Final round: in any form, a string included (`globals()['downgrade']`, `getattr(self, 'downgrade')`, `this['down']`, `send('down')`); only comments are skipped
    const rest = [...spans, ...registered].reduce((t, [a, b]) => t.slice(0, a) + t.slice(a, b).replace(/[^\n]/g, " ") + t.slice(b), maskCode(src, true));
    for (const nm of named) if (new RegExp(String.raw`(?<![\w$])${nm.replace(/[$]/g, "\\$")}(?![\w$])`).test(rest)) return [];
  }
  const log = changelogKind(src, lang);
  if (log === "xml") {
    const rb = xmlRollbackSpans(src);
    if (rb === null) return []; // the rollback elements do not pair up: nothing in the file is down path
    spans.push(...rb);
  } else if (log === "yaml") {
    if (/(?:^|[\s[{,])[&*][^\s,[\]{}]/.test(src)) return []; // an anchor or an alias may carry a rollback list into `changes`: no down path (A452 final round)
    let scalar = -1; // the indentation of the key that opened a block scalar: its lines are text
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim()) continue;
      if (scalar >= 0 && indent(l) > scalar) continue;
      scalar = -1;
      const k = /^(\s*(?:-\s+)?)rollback\s*:/.exec(l);
      if (k) { // the key's own column decides what belongs to it (a sibling key of the same list item does not)
        let j = i + 1; while (j < lines.length && (!lines[j].trim() || indent(lines[j]) > k[1].length)) j++;
        spans.push([starts[i] + k[1].length, starts[j - 1] + lines[j - 1].length]); i = j - 1; continue;
      }
      if (/:\s*[|>][+-]?\d?\s*(?:#.*)?$/.test(l)) scalar = indent(l);
    }
  }
  for (const sp of spans) { const t = /^[ \t]*[;,)]+/.exec(src.slice(sp[1], sp[1] + 8)); if (t) sp[1] += t[0].length; } // the `;`, `,` or `)` that closes the statement of a block
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const lead = lines[i].search(/\S/);
    if (lead === -1) continue;
    const a = starts[i] + lead, b = starts[i] + lines[i].replace(/\s+$/, "").length;
    if (!spans.some(([s, e]) => a >= s && b <= e)) continue;
    if (out.length && out[out.length - 1][1] === i) out[out.length - 1][1] = i + 1; else out.push([i + 1, i + 1]);
  }
  return out;
}
export const inRanges = (ranges, line) => ranges.some(([a, b]) => line >= a && line <= b);

export function scanNonSql(src, file = "") {
  let code = stripCodeComments(src);
  const actions = [];
  const lineAt = (idx) => code.slice(0, idx).split("\n").length;
  const sqlActions = (text, baseLine) => {
    for (const st of splitStatements(text)) {
      const ctx = { created: new Set(), types: new Map() };
      for (const a of classifyStatement(st.masked, ctx)) actions.push({ line: baseLine + st.line - 1, statement: st.text.slice(0, 300), ...a });
    }
  };
  const log = changelogOps(src, file);
  // heredoc, triple-quoted and verbatim bodies are SQL when they open with a statement verb; blank them afterwards so the
  // quote scan below does not pair their apostrophes
  const blocks = [];
  for (const m of code.matchAll(/<<[~-]?(['"]?)([A-Za-z_]\w*)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)|("""|''')([\s\S]*?)\4|@\$?"((?:[^"]|"")*)"/g)) {
    const body = m[3] ?? m[5] ?? m[6];
    if (SQL_VERB.test(body)) blocks.push({ index: m.index + m[0].indexOf(body), len: body.length, body: m[6] !== undefined ? body.replace(/""/g, '" ') : body });
  }
  for (const b of blocks) sqlActions(b.body, lineAt(b.index));
  for (const b of blocks) code = code.slice(0, b.index) + code.slice(b.index, b.index + b.len).replace(/[^\n]/g, " ") + code.slice(b.index + b.len);
  if (log) for (const s of log.sql) sqlActions(s.text, s.line);
  const srcLines = src.split("\n");
  code.split("\n").forEach((ln, idx) => {
    for (const [re, kind] of TOKENS) {
      const g = new RegExp(re.source, "g");
      let m;
      while ((m = g.exec(ln))) {
        const arg = /^\s*\(?\s*['"`:]([\w.]+)['"`]?/.exec(ln.slice(m.index + m[0].length)) ||
          /^\(\s*['"`]([\w.]+)['"`]/.exec(ln.slice(m.index + m[0].length - 1));
        actions.push({ line: idx + 1, statement: (srcLines[idx] ?? "").trim().slice(0, 300), kind,
          object: arg ? arg[1].toLowerCase() : "?",
          class: BREAKING_TOKENS.has(kind) ? "breaking" : "destructive",
          reason: `token "${m[0].replace(/^\./, "")}" (${kind})` });
      }
    }
  });
  // A452: the operations the name tables place (a create action of a migration API, an operation TOKENS has no word for)
  for (const o of (log || enumerateOps(src, file)).ops) {
    if (o.class === "none") continue;
    const same = actions.find((a) => a.line === o.line && (a.kind === o.kind || (a.class === "destructive" && o.class === "destructive")));
    if (same) { if (same.object === "?" && o.object !== "?") same.object = o.object; continue; } // TOKENS found it by its word; the call names the object on a later line
    actions.push({ line: o.line, statement: (srcLines[o.line - 1] ?? "").trim().slice(0, 300), kind: o.kind, object: o.object, class: o.class, reason: `operation "${o.name}" (${o.kind})` });
  }
  // SQL inside string literals, e.g. raw queries in ORM migrations
  if (!log) {
    const strRe = /(['"`])((?:\\.|(?!\1)[^\\])*?)\1/gs;
    let m;
    while ((m = strRe.exec(code))) {
      if (!/^\s*(ALTER|DROP|TRUNCATE|DELETE|UPDATE|INSERT|CREATE|RENAME|REPLACE|MERGE)\s/i.test(m[2])) continue;
      sqlActions(m[2], lineAt(m.index));
    }
  }
  const down = downRanges(src, file);
  for (const a of actions) if (inRanges(down, a.line)) a.path = "down"; // present only on the down path
  return actions.sort((a, b) => a.line - b.line);
}

// ---------- files ----------

export const normalizeEol = (s) => s.replace(/\r\n?/g, "\n");
export function classifyFiles(files, contextFiles = [], readRaw = (f) => readFileSync(f, "utf8")) {
  const types = new Map();
  const read = (f) => normalizeEol(readRaw(f)); // A452: CRLF and CR line ends read as LF, once, so no pattern meets a carriage return
  for (const f of contextFiles) if (/\.sql$/i.test(f)) learnTypes(splitStatements(read(f)), types);
  const ctx = { created: new Set(), types };
  const out = { schema_version: 1, destructive: "no", files: [], actions: [] };
  for (const file of files) {
    const src = read(file);
    if (/\.sql$/i.test(file)) {
      out.files.push({ file, method: "sql" });
      const stmts = splitStatements(src);
      const down = downRanges(src, file, read);
      for (const st of stmts) {
        for (const a of classifyStatement(st.masked, ctx))
          out.actions.push({ file, line: st.line, statement: st.text.slice(0, 300), ...a, ...(inRanges(down, st.line) ? { path: "down" } : {}) });
        learnTypes([st], ctx.types); // later statements see types defined earlier in the change
      }
    } else if (isModelDescription(src)) {
      out.files.push({ file, method: "model-description" }); // A452: a description of the model, no migration operation: neither destructive nor unanalyzed
    } else {
      out.files.push({ file, method: "token-scan" });
      const acts = scanNonSql(src, file);
      for (const a of acts) out.actions.push({ file, ...a });
      const why = unanalyzedReason(src, acts, file);
      if (why) { out.unanalyzed = out.unanalyzed || []; out.unanalyzed.push({ file, reason: why }); }
    }
  }
  const bad = (a) => a.class === "destructive" || a.class === "unknown";
  // A94: only the up path decides `destructive`; a destructive down path is recorded as `down_destructive`
  // (never executed by the agent either, A84) so a reversible additive migration is not forced destructive: yes
  if (out.actions.some((a) => bad(a) && a.path !== "down") || out.unanalyzed) out.destructive = "yes";
  if (out.actions.some((a) => bad(a) && a.path === "down")) out.down_destructive = "yes"; // present only when yes
  return out;
}

function main(argv) {
  const files = [];
  const context = [];
  let target = files;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--context") target = context;
    else if (argv[i] === "--") target = files;
    else if (argv[i].startsWith("--")) { process.stderr.write(`unknown option ${argv[i]}\n`); return 2; }
    else target.push(argv[i]);
  }
  if (!files.length) {
    process.stderr.write("usage: classify-migration.mjs [--context <file>... --] <file>...\n");
    return 2;
  }
  try {
    process.stdout.write(JSON.stringify(classifyFiles(files, context), null, 2) + "\n");
    return 0;
  } catch (e) {
    process.stderr.write(`error: ${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) process.exit(main(process.argv.slice(2)));
