import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../lib/tempdir.mjs";
import { classifyFiles } from "../../skills/data-design/scripts/classify-migration.mjs";
import { checkDiff, checkPlanDoc } from "../../skills/data-design/scripts/validate-data.mjs";

const fixture = fileURLToPath(new URL("fixtures/migrations/efcore-npgsql-column-names/", import.meta.url));
const validator = fileURLToPath(new URL("../../skills/data-design/scripts/validate-data.mjs", import.meta.url));
const files = readdirSync(fixture).filter((file) => file.endsWith(".cs"));
const snapshot = files.find((file) => file.endsWith("Snapshot.cs"));
const migration = files.find((file) => file.endsWith("AddLanguagesAndFixedTexts.cs"));
const codes = (errors) => errors.map((error) => error.split(":")[0]);

for (const [label, eol] of [["LF", "\n"], ["CRLF", "\r\n"]]) {
  const read = (file) => readFileSync(join(fixture, file), "utf8").replace(/\r?\n/g, eol);
  const plan = read("PLAN.md");
  const { rows, destructive } = checkPlanDoc(plan);
  const classify = (overrides = {}) => classifyFiles(files, [], (file) => overrides[file] ?? read(file));

  test(`additive EF Core migration passes the review CLI (${label})`, (t) => {
    const dir = tempDir("review-data-536-");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const copy = (file) => {
      const path = join(dir, file);
      writeFileSync(path, read(file));
      return path;
    };
    const result = spawnSync(process.execPath, [validator, copy("PLAN.md"), "--migrations", ...files.map(copy)], { encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim(), "OK");
    assert.equal(result.stderr, "");
  });

  test(`generated models are descriptions, with rollback risk reported separately (${label})`, () => {
    const result = classify();
    assert.deepEqual(result.files.filter(({ method }) => method === "model-description").map(({ file }) => file),
      files.filter((file) => file !== migration));
    assert.equal(result.unanalyzed, undefined);
    assert.equal(result.destructive, "no");
    assert.equal(result.down_destructive, "yes");
  });

  const drop = { step: "S7", phase: "contract", operation: "drop_table", object: "language", destructive: "no" };
  test(`an up drop of the same table still requires a destructive declaration (${label})`, () => {
    const source = read(migration).replace(/(void Up[^\n]+\r?\n\s*\{)/,
      `$1${eol}        migrationBuilder.DropTable(name: "language", schema: "localization");`);
    const result = classify({ [migration]: source });
    assert.equal(result.destructive, "yes");
    assert.deepEqual(codes(checkDiff(rows, destructive, result)), ["M1", "M5"]);
    assert.deepEqual(codes(checkDiff([...rows, drop], destructive, result)), ["M2", "M5"]);
  });

  test(`a rollback drop cannot satisfy an up step or trigger a deferred step (${label})`, () => {
    const result = classify();
    assert.deepEqual(codes(checkDiff([...rows, drop], destructive, result)), ["M3"]);
    assert.deepEqual(checkDiff([...rows, { ...drop, phase: "deferred" }], destructive, result), []);
  });

  test(`an unknown builder beside HasColumnName still makes the snapshot code (${label})`, () => {
    const source = read(snapshot).replace(/\.HasColumnName\("[^"]+"\)/, '$&.HasCustomThing("x")');
    assert.notEqual(source, read(snapshot));
    const result = classify({ [snapshot]: source });
    assert.equal(result.files.find(({ file }) => file === snapshot).method, "token-scan");
    assert.deepEqual(result.unanalyzed.map(({ file }) => file), [snapshot]);
    assert.equal(result.destructive, "yes");
  });

  for (const argument of ["Wipe()", '$"{Wipe()}"']) {
    test(`HasColumnName with ${argument} makes the snapshot code (${label})`, () => {
      const source = read(snapshot).replace(/\.HasColumnName\("[^"]+"\)/, `.HasColumnName(${argument})`);
      assert.notEqual(source, read(snapshot));
      const result = classify({ [snapshot]: source });
      assert.equal(result.files.find(({ file }) => file === snapshot).method, "token-scan");
      assert.deepEqual(result.unanalyzed.map(({ file }) => file), [snapshot]);
      assert.equal(result.destructive, "yes");
    });
  }

  test(`a SQL up/down pair requires only the up declaration (${label})`, () => {
    const pair = { "up.sql": `CREATE TABLE language (id int);${eol}`, "down.sql": `DROP TABLE language;${eol}` };
    const result = classifyFiles(Object.keys(pair), [], (file) => pair[file]);
    assert.equal(result.down_destructive, "yes");
    assert.equal(result.destructive, "no");
    assert.deepEqual(checkDiff(rows.slice(0, 1), destructive, result), []);
  });
}

test("an unanalyzed partial migration can call Down from Up", () => {
  const sources = {
    "a.cs": `partial class M : Migration {
    protected override void Up(MigrationBuilder migrationBuilder) {
        migrationBuilder.DropColumn(name: "legacy", table: "items");
        Helper(migrationBuilder);
    }
    protected override void Down(MigrationBuilder migrationBuilder) {
        migrationBuilder.DropTable("orders");
    }
}`,
    "b.cs": "partial class M { void Helper(MigrationBuilder b) { Down(b); } }",
  };
  const result = classifyFiles(Object.keys(sources), [], (file) => sources[file]);
  assert.ok(result.unanalyzed.some(({ file }) => file === "b.cs"));
  const rows = [{ operation: "drop_column", object: "items.legacy", destructive: "yes", phase: "contract" }];
  const errors = checkDiff(rows, "yes", result);
  assert.deepEqual(codes(errors), ["M1"]);
  assert.match(errors[0], /drop_table orders/);
});

for (const [file, source, call] of [
  ["b.rb", "add_index :items, :id\nrevert A", "revert A"],
  ["b.rb", "add_index :items, :id\nA.new.down", ".down"],
  ["b.py", 'def upgrade():\n    op.create_index("ix", "items", ["id"])\n    a.downgrade()', ".downgrade"],
  ["b.php", "<?php\nSchema::create('items', function ($table) {});\n(new A)->down();", "->down"],
  ["b.js", "knex.schema.createTable('items', () => {});\nrequire('./a').down(knex);", ".down"],
]) {
  test(`${file} flags an up-path call to ${call} beside a known operation`, () => {
    const result = classifyFiles([file], [], () => source);
    const baseline = source.slice(0, source.lastIndexOf("\n") + 1) || source.split(";")[0] + ";";
    assert.equal(classifyFiles([file], [], () => baseline).unanalyzed, undefined);
    assert.ok(result.unanalyzed?.some(({ reason }) => reason.includes(call)));
    assert.equal(result.destructive, "yes");
  });
}

test("a down create table needs no plan row for a planned up drop", () => {
  const pair = { "up.sql": "DROP TABLE orders;", "down.sql": "CREATE TABLE orders (id int);" };
  const result = classifyFiles(Object.keys(pair), [], (file) => pair[file]);
  assert.ok(result.actions.some((action) => action.kind === "create_table" && action.path === "down"));
  const rows = [{ operation: "drop_table", object: "orders", destructive: "yes", phase: "contract" }];
  assert.deepEqual(checkDiff(rows, "yes", result), []);
});

test("Rails revert keeps an M1 for the other migration's down drop", () => {
  const sources = {
    "a.rb": `class A < ActiveRecord::Migration[7.0]
  def down
    drop_table :orders
  end
end`,
    "b.rb": `class B < ActiveRecord::Migration[7.0]
  def change
    add_index :items, :id
    revert A
  end
end`,
  };
  const result = classifyFiles(Object.keys(sources), [], (file) => sources[file]);
  assert.ok(result.actions.some((action) => action.kind === "drop_table" && action.path === "down"));
  assert.equal(result.destructive, "yes");
  const rows = [{ operation: "create_index", object: "items", destructive: "no", phase: "expand" }];
  const errors = checkDiff(rows, "yes", result);
  assert.deepEqual(codes(errors), ["M1"]);
  assert.match(errors[0], /drop_table orders/);
});

test("Rails down definitions, reversible blocks, strings and comments do not flag a call", () => {
  const source = `class A < ActiveRecord::Migration[7.0]
  def self.down
    drop_table :orders
  end
  def change
    add_index :items, :id
    say "revert A"
    # A.new.down
    reversible do |dir|
      dir.down { drop_table :items }
    end
  end
end`;
  const result = classifyFiles(["a.rb"], [], () => source);
  assert.equal(result.unanalyzed, undefined);
});
