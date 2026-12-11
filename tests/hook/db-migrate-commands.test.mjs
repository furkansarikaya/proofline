// @ts-check
// A452 (issue 488): the default `database.migrate_commands` and `database.clients` as a table of commands per tool, each one really attempted against the PreToolUse hook of a
// project with an open run (the same buildContext and handler the hook runs, tests/hook/case-kit.mjs). The rule of A40: a command that connects to a database or changes
// the applied-migration state is refused; a command that only writes files in the working tree is allowed. The table is the security boundary list, so it is exhaustive per tool.
// The second half is the database file name on a volume that folds case: a directory or a name nothing exists under is no database file, a file in another letter case still is.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildTemplate, copyProject, rmSync } from './harness.mjs';
import { FOLDS, KEEPS, onVolume, WHO, pre, aliasFolded, dropAliases, WIN, SHIFTED } from './case-kit.mjs';
import { DB_CLIENTS_DEFAULT, DB_MIGRATE_DEFAULT } from '../../control-plane/agents/scripts/core/commands/data.mjs';

let template = ''; let base = '';
let dir = ''; // the shipped config
let bare = ''; // a config without the database keys: the built-in default applies
before(() => {
  template = buildTemplate(); base = tempDir('hook-dbcmd-'); aliasFolded(base);
  dir = copyProject(template, base);
  bare = copyProject(template, base);
  const cfg = join(bare, '.agents/config.yaml');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').split('\n').filter((l) => !/^ {2}(clients|migrate_commands):/.test(l)).join('\n'));
  mkdirSync(join(dir, 'src/App.Db'), { recursive: true });
  mkdirSync(join(dir, 'Lib.Db')); mkdirSync(join(dir, 'other')); writeFileSync(join(dir, 'other/Lib.Db'), 'x'); // a directory at the working directory, a database file under another one
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data/APP.DB'), 'x');
  writeFileSync(join(dir, 'src/Store.Db'), 'x');
});
after(() => { dropAliases(); rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

const DB_REASON = /migration, seed or schema command|is a database client|would open/;
const [, who, env] = WHO[2]; // the implementer: the role that writes migrations

// [tool, commands that only write files in the working tree (allowed), commands that connect, apply, undo or wipe (refused)]
const TABLE = /** @type {Array<[string, string[], string[]]>} */ ([
  ['dotnet ef',
    ['dotnet ef migrations add AddMenu', 'dotnet ef migrations add AddMenu --project src/App.Infrastructure', 'dotnet ef migrations bundle', 'dotnet ef migrations script', 'dotnet ef migrations script --idempotent -o out.sql',
      'dotnet ef migrations has-pending-model-changes', 'dotnet ef dbcontext optimize', 'dotnet ef dbcontext list', 'dotnet-ef migrations add AddMenu', 'dotnet build', 'dotnet test --filter Migrate', 'ls -l efbundle'],
    ['dotnet ef database update', 'dotnet ef database update 0', 'dotnet ef database drop', 'dotnet ef database drop --force', 'dotnet ef migrations remove', 'dotnet ef migrations remove --force', 'dotnet ef migrations list',
      'dotnet ef migrations list --no-connect', 'dotnet ef dbcontext scaffold "Host=x" Npgsql.EntityFrameworkCore.PostgreSQL', 'dotnet ef dbcontext scaffold Name=Db Provider -o Models', 'dotnet-ef database update',
      'dotnet tool run dotnet-ef database update', 'dotnet-ef migrations remove', 'dotnet-ef dbcontext scaffold Name=Db Provider', './efbundle', './efbundle --connection "Host=x"', 'cd out && ./efbundle']],
  ['prisma',
    ['prisma generate', 'npx prisma generate', 'npx prisma format', 'npx prisma validate', 'pnpm prisma generate', 'pnpm exec prisma format', 'bunx prisma generate', 'npx prisma init'],
    ['npx prisma migrate deploy', 'prisma migrate dev', 'prisma migrate dev --create-only', 'prisma migrate reset', 'prisma migrate diff --from-empty', 'yarn prisma migrate deploy', 'npx prisma db push', 'prisma db pull', 'prisma db seed',
      'prisma db execute --file x', 'npx prisma studio', 'prisma introspect', './node_modules/.bin/prisma migrate deploy']],
  ['drizzle-kit',
    ['drizzle-kit generate', 'npx drizzle-kit generate', 'npx drizzle-kit generate --name add_users', 'drizzle-kit check', 'drizzle-kit up'],
    ['drizzle-kit push', 'npx drizzle-kit push', 'drizzle-kit migrate', 'drizzle-kit drop', 'drizzle-kit pull', 'npx drizzle-kit introspect', 'drizzle-kit studio']],
  ['knex',
    ['knex migrate:make add_users', 'npx knex migrate:make add_users', 'knex seed:make users', 'knex init'],
    ['knex migrate:latest', 'npx knex migrate:latest', 'knex migrate:up', 'knex migrate:down', 'knex migrate:rollback', 'knex migrate:rollback --all', 'knex migrate:currentVersion', 'knex migrate:list', 'knex migrate:status',
      'knex migrate:unlock', 'knex seed:run', 'knex --knexfile k.js migrate:latest', './node_modules/.bin/knex migrate:latest']],
  ['sequelize-cli',
    ['npx sequelize-cli model:generate --name User --attributes name:string', 'npx sequelize-cli migration:generate --name add-users', 'sequelize-cli migration:create --name x', 'sequelize-cli seed:generate --name x', 'sequelize init'],
    ['npx sequelize-cli db:migrate', 'sequelize-cli db:migrate:undo', 'sequelize-cli db:migrate:undo:all', 'sequelize db:seed:all', 'sequelize-cli db:seed:undo', 'sequelize-cli db:create', 'sequelize-cli db:drop', 'sequelize-cli db:migrate:status',
      'sequelize-cli --env test db:migrate']],
  ['typeorm',
    ['typeorm migration:create src/migrations/AddUsers', 'npx typeorm migration:create src/migrations/AddUsers', 'typeorm entity:create src/entity/User', 'typeorm init --name x'],
    ['typeorm migration:run', 'yarn typeorm migration:run', 'typeorm migration:revert', 'typeorm migration:show', 'typeorm migration:generate src/migrations/X -d ds.ts', 'typeorm schema:sync', 'typeorm schema:drop', 'typeorm schema:log',
      'typeorm query "select 1"', 'typeorm cache:clear', 'npx typeorm-ts-node-commonjs migration:run -d ds.ts', 'typeorm -d ds.ts migration:run', 'node_modules/.bin/typeorm migration:run']],
  ['mikro-orm and umzug (every migration, seeder, schema and database command stays refused: migration:create reads the database unless a snapshot is used)',
    ['mikro-orm --help'],
    ['npx mikro-orm migration:create --blank', 'mikro-orm debug', 'npx mikro-orm debug', 'mikro-orm generate-entities --save', 'npx mikro-orm generate-entities --save --path=./src/entities',
      'npx mikro-orm-esm migration:up', 'npx mikro-orm-esm schema:update --run', 'mikro-orm migration:up', 'mikro-orm migration:down', 'mikro-orm schema:update --run', 'mikro-orm schema:fresh', 'mikro-orm seeder:run', 'mikro-orm database:create', 'mikro-orm database:import x.sql',
      'umzug migrations up']],
  ['db-migrate',
    ['db-migrate create add-users', 'db-migrate create update-users --sql-file'],
    ['db-migrate up', 'db-migrate down', 'db-migrate reset', 'db-migrate up:scope', 'db-migrate down -c 2', 'db-migrate sync 2026', 'db-migrate check', 'db-migrate db:create x', 'db-migrate db:drop x', 'db-migrate seed', 'npx db-migrate up',
      'db-migrate -e test up']],
  ['node-pg-migrate',
    ['node-pg-migrate create add-users', 'npx node-pg-migrate create update-users'],
    ['node-pg-migrate up', 'node-pg-migrate down', 'node-pg-migrate redo', 'pnpm node-pg-migrate up', 'npx node-pg-migrate up 2', 'node-pg-migrate -m migrations down']],
  ['npm scripts (a script named for a migration, a seed or the database is opaque: refused)',
    ['npm test', 'npm test -- migrate', 'npm run build', 'yarn lint'],
    ['npm run migrate', 'npm run seed', 'npm run db:generate', 'npm run migration:create', 'pnpm migrate', 'yarn db:push', 'bun run seeds']],
  ['alembic',
    ['alembic revision -m "add users"', 'alembic merge heads', 'alembic heads', 'alembic branches', 'alembic init migrations', 'alembic history', 'python -m alembic revision -m x'],
    ['alembic upgrade head', 'python -m alembic upgrade head', 'alembic downgrade -1', 'alembic stamp head', 'alembic current', 'alembic check', 'alembic ensure_version', 'alembic revision --autogenerate -m "add users"',
      'alembic -c alembic.ini upgrade head', 'alembic -x env=test downgrade base']],
  ['flask db',
    ['flask db revision -m x', 'flask db init', 'flask run'],
    ['flask db upgrade', 'flask db downgrade', 'flask db stamp head', 'flask db migrate -m x', 'flask --app a db upgrade']],
  ['django',
    ['python manage.py makemigrations', 'python manage.py makemigrations --name migrate_users', 'python manage.py makemigrations app --empty --name flush_cache', 'python manage.py squashmigrations app 0001 0004', 'python manage.py test',
      'python manage.py check'],
    ['python manage.py migrate', './manage.py migrate', 'python manage.py migrate app zero', 'python manage.py flush', 'python manage.py flush --no-input', 'python manage.py sqlflush', 'python manage.py loaddata fixture.json',
      'python manage.py dbshell', 'django-admin migrate', 'python manage.py --settings=x migrate']],
  ['rails',
    ['rails generate migration AddNameToUsers', 'bin/rails g model User name:string', 'rake test', 'bin/rails test', 'bundle exec rspec spec/db/migrate_spec.rb'],
    ['bin/rails db:migrate', './bin/rails db:migrate', 'bin/rake db:migrate', 'bundle exec rake db:migrate', 'bundle exec rails db:rollback', 'rails db:drop', 'rails db:schema:load', 'bin/rails db:test:prepare', 'rails db:seed', 'rails dbconsole',
      'rails db', 'bin/rails db -p']],
  ['artisan',
    ['php artisan make:migration create_users_table', 'php artisan make:model User -m', 'php artisan test', 'php artisan make:seeder UserSeeder'],
    ['php artisan migrate', './artisan migrate', 'php artisan migrate:fresh --seed', 'php artisan migrate:rollback', 'php artisan migrate:reset', 'php artisan migrate:refresh', 'php artisan migrate:status', 'php artisan db:seed', 'php artisan db:wipe',
      'php artisan schema:dump']],
  ['doctrine',
    ['php bin/console doctrine:migrations:generate', 'vendor/bin/doctrine-migrations generate', 'php bin/console make:entity', 'php bin/console cache:clear'],
    ['php bin/console doctrine:migrations:migrate', 'php bin/console doctrine:migrations:migrate prev', 'php bin/console doctrine:migrations:execute --down V1', 'php bin/console doctrine:migrations:diff',
      'php bin/console doctrine:migrations:status', 'php bin/console doctrine:migrations:version --add --all', 'php bin/console doctrine:migrations:sync-metadata-storage', 'php bin/console doctrine:migrations:rollup',
      'php bin/console doctrine:migrations:dump-schema', 'php bin/console doctrine:schema:update --force', 'php bin/console doctrine:schema:create', 'php bin/console doctrine:schema:drop --force', 'php bin/console doctrine:schema:validate',
      'php bin/console doctrine:database:create', 'php bin/console doctrine:database:drop --force', 'php bin/console doctrine:fixtures:load', 'php bin/console doctrine:query:sql "select 1"', 'php bin/console dbal:run-sql "select 1"',
      'vendor/bin/doctrine-migrations migrate', 'vendor/bin/doctrine-migrations migrations:migrate', 'vendor/bin/doctrine-migrations status', 'php bin/console make:migration', 'bin/console make:migration']],
  ['phinx',
    ['phinx create AddUsers', 'vendor/bin/phinx create UpdateUsers', 'phinx seed:create UserSeeder', 'phinx init'],
    ['vendor/bin/phinx migrate', 'phinx migrate -e development', 'phinx rollback', 'phinx rollback -t 0', 'phinx status', 'phinx breakpoint', 'phinx seed:run', 'phinx test']],
  ['flyway',
    ['flyway -v', 'flyway help', 'mvn test', './gradlew build'],
    ['flyway migrate', 'flyway clean', 'flyway undo', 'flyway repair', 'flyway info', 'flyway baseline', 'flyway validate', 'flyway -url=jdbc:x migrate', 'flyway -configFiles=f.conf clean', 'mvn flyway:migrate', 'mvn flyway:clean',
      './mvnw -q flyway:repair', './gradlew flywayMigrate', './gradlew flywayClean', 'gradle :app:flywayUndo']],
  ['liquibase',
    ['liquibase --version', 'liquibase --help'],
    ['liquibase update', 'liquibase update-count 1', 'liquibase updateSQL', 'liquibase rollback v1', 'liquibase rollback-count 1', 'liquibase rollbackCount 1', 'liquibase rollback-to-date 2026-01-01', 'liquibase future-rollback-sql',
      'liquibase drop-all', 'liquibase dropAll', 'liquibase changelog-sync', 'liquibase changelogSync', 'liquibase mark-next-changeset-ran', 'liquibase clear-checksums', 'liquibase tag v1', 'liquibase status', 'liquibase history',
      'liquibase diff', 'liquibase diff-changelog', 'liquibase generate-changelog', 'liquibase generateChangeLog', 'liquibase snapshot', 'liquibase validate', 'liquibase release-locks', 'liquibase list-locks',
      'liquibase unexpected-changesets', 'liquibase db-doc out', 'liquibase execute-sql --sql "select 1"', 'liquibase --changelog-file c.xml update', 'liquibase checks run', 'mvn liquibase:update', 'mvn liquibase:rollback', './mvnw liquibase:dropAll']],
  ['dbmate',
    ['dbmate new create_users', 'dbmate new update_users', 'dbmate --help'],
    ['dbmate up', 'dbmate rollback', 'dbmate down', 'dbmate create', 'dbmate drop', 'dbmate migrate', 'dbmate status', 'dbmate dump', 'dbmate load', 'dbmate wait', 'dbmate -e DATABASE_URL up']],
  ['goose',
    ['goose create add_users sql', 'goose -dir migrations create update_users sql', 'goose create down_payments go', 'goose fix', 'goose -dir migrations validate'],
    ['goose up', 'goose -dir migrations postgres "x" up', 'goose up-by-one', 'goose up-to 3', 'goose down', 'goose down-to 0', 'goose redo', 'goose reset', 'goose status', 'goose version']],
  ['atlas',
    ['atlas migrate new add_users', 'atlas migrate hash', 'atlas migrate hash --dir file://migrations', 'atlas schema fmt', 'atlas version'],
    ['atlas migrate apply --env local', 'atlas migrate down', 'atlas migrate status', 'atlas migrate set 3', 'atlas migrate diff add_users --env local', 'atlas migrate lint --env local', 'atlas migrate validate', 'atlas migrate import',
      'atlas migrate checkpoint', 'atlas migrate rebase', 'atlas migrate push app', 'atlas migrate test', 'atlas schema apply --env local', 'atlas schema clean --env local', 'atlas schema inspect --env local', 'atlas schema diff',
      'atlas schema plan', 'atlas schema push', 'atlas schema test']],
  ['sqitch',
    ['sqitch add users', 'sqitch init app', 'sqitch rework users', 'sqitch tag v1', 'sqitch bundle'],
    ['sqitch deploy', 'sqitch revert', 'sqitch verify', 'sqitch rebase', 'sqitch checkout main', 'sqitch status', 'sqitch log', 'sqitch upgrade', 'sqitch deploy db:pg:x']],
  ['tern',
    ['tern new add_users', 'tern init migrations'],
    ['tern migrate', 'tern migrate --destination 0', 'tern status']],
  ['diesel',
    ['diesel migration generate create_users', 'diesel migration generate update_users', 'diesel completions bash'],
    ['diesel migration run', 'diesel migration revert', 'diesel migration redo', 'diesel migration list', 'diesel migration pending', 'diesel setup', 'diesel database setup', 'diesel database reset', 'diesel database drop', 'diesel print-schema',
      'diesel migration generate x --diff-schema']],
  ['sqlx',
    ['sqlx migrate add create_users', 'sqlx migrate add -r update_users', 'cargo sqlx migrate add x', 'sqlx migrate build-script', 'cargo build', 'cargo test migrate'],
    ['sqlx migrate run', 'cargo sqlx migrate run', 'sqlx migrate revert', 'sqlx migrate info', 'sqlx database create', 'sqlx database drop', 'sqlx database reset', 'sqlx database setup', 'cargo sqlx prepare', 'sqlx prepare --check']],
  ['sea-orm-cli',
    ['sea-orm-cli migrate generate create_users', 'sea-orm-cli migrate init', 'sea-orm-cli migrate -d ./migration generate update_users'],
    ['sea-orm-cli migrate up', 'sea-orm-cli migrate down', 'sea-orm-cli migrate fresh', 'sea-orm-cli migrate refresh', 'sea-orm-cli migrate reset', 'sea-orm-cli migrate status', 'sea-orm-cli migrate', 'sea-orm-cli migrate -d ./migration',
      'sea-orm-cli migrate -d ./migration up', 'sea-orm-cli generate entity -o src/entity']],
  ['mix ecto',
    ['mix ecto.gen.migration add_users', 'mix ecto.gen.repo -r App.Repo', 'mix test'],
    ['mix ecto.migrate', 'mix ecto.rollback', 'mix ecto.reset', 'mix ecto.drop', 'mix ecto.create', 'mix ecto.setup', 'mix ecto.load', 'mix ecto.dump', 'mix ecto.migrations']],
  ['golang-migrate',
    ['migrate create -ext sql -dir db/migrations -seq create_users', 'migrate create -ext sql -dir db/migrations -seq update_users', 'migrate create -ext sql downtime', 'go test ./internal/migrate/... -run TestUp'],
    ['migrate -path db/migrations -database "x" up', 'migrate -path m -database x down 1', 'migrate -path m -database x goto 3', 'migrate -path m -database x drop -f', 'migrate -path m -database x force 3', 'migrate -path m -database x version']],
  // A452 fix G1, G2, G5, G6: the commands of the review, each with its verdict
  ['package runners (a listed tool through npx, npm exec, pnpm exec or dlx, bunx, bun x, yarn dlx or exec is refused unless its subcommand only writes files)',
    ['npx --yes prisma generate', 'npx -y prisma format', 'yarn dlx prisma validate', 'npx prisma --version', 'npx drizzle-kit check', 'npx drizzle-kit export', 'bunx drizzle-kit up', 'npx knex init', 'npx knex seed:make users',
      'npx sequelize-cli init', 'npx sequelize-cli seed:generate --name x', 'npx typeorm version', 'npx typeorm entity:create src/entity/User', 'npx db-migrate create x', 'pnpm dlx node-pg-migrate create x'],
    ['npx prisma generate --sql', 'prisma generate --sql', 'npx prisma generate --sql=true', 'npx prisma init --db=true', 'prisma generate --sql=true', 'pnpm dlx prisma@6 init --db',
      'npx prisma@6 migrate deploy', 'pnpm dlx prisma@6 migrate deploy', 'npx drizzle-kit@latest push', 'npx knex@3 migrate:latest', 'npx typeorm@0.3 migration:run', 'npx node-pg-migrate@7 up', 'npx db-migrate@1 up',
      'npx mikro-orm@6 migration:up', 'npx @mikro-orm/cli@6 migration:up', 'pnpm dlx @mikro-orm/cli schema:update --run', 'npx prisma init --db', 'npx prisma dev', 'npx prisma platform environment create', 'npx prisma unknown-command', 'npx -p prisma prisma migrate deploy', 'npx -- prisma migrate deploy',
      'npx --yes prisma migrate deploy', 'pnpm dlx prisma migrate deploy', 'bun x prisma db push', 'yarn dlx prisma migrate deploy', 'npm exec prisma migrate deploy', 'npx drizzle-kit unknown-command', 'npx knex unknown-command',
      'npx sequelize db:migrate', 'npx typeorm schema:log', 'npx typeorm-ts-node-esm migration:run -d ds.ts', 'yarn typeorm-ts-node-commonjs migration:run', 'npx db-migrate up', 'db-migrate --env prod up', './node_modules/.bin/db-migrate up',
      'node-pg-migrate up', 'DATABASE_URL=x npx node-pg-migrate up']],
  ['dotnet ef with options before the subcommand',
    ['dotnet ef --project X migrations add Y', 'dotnet ef --project "My App" migrations add Y', 'npx prisma@6 generate', 'dotnet ef -p X migrations add Database', 'dotnet-ef --project X migrations add Y', 'dotnet tool run dotnet-ef -- migrations add Y', 'dotnet ef --project X migrations script'],
    ['dotnet ef --project X database update', 'dotnet ef -p X database update', 'dotnet ef --verbose database update', 'dotnet ef --startup-project Y database drop', 'dotnet ef --project X migrations remove', 'dotnet ef --project X migrations list',
      'dotnet ef --project X dbcontext scaffold "Host=x" Npgsql', 'dotnet ef dbcontext scaffold --project X "Host=x" Npgsql', 'dotnet-ef --project X database update', 'dotnet tool run dotnet-ef -- database update',
      'dotnet tool run dotnet-ef --project X database update', 'dotnet dotnet-ef database update', 'FOO=1 dotnet-ef database update', "sh -c 'dotnet-ef database update'", 'cd src && dotnet tool run dotnet-ef database drop --force',
      'dotnet tool run dotnet-ef dbcontext scaffold "Host=x" Npgsql', 'dotnet ef --project "My App" database update', "dotnet ef --project 'My App' database drop",
      'dotnet ef -p "My App" migrations remove', 'dotnet-ef --startup-project "Api Host" database update']],
  ['options and later words (the subcommand position decides, not a later word)',
    ['python manage.py makemigrations --name Migrate', 'alembic revision -m "check constraint"', 'alembic revision -m upgrade', 'goose create status sql', 'dbmate new create', 'phinx create test', 'diesel migration generate setup',
      'migrate create -ext sql -dir db/migrations version', 'sqlx migrate add database', 'atlas migrate new status', 'rails g model db name:string'],
    ['python manage.py migrate_schemas', 'python manage.py migrate_schemas --shared', 'python manage.py loaddata_x', 'flyway -url=jdbc:x -user=u clean', 'mvn -Dflyway.url=x flyway:migrate', 'gradle flywayMigrate', './gradlew :db:flywayClean',
      'symfony console doctrine:migrations:migrate', 'symfony console doctrine:schema:update --force', 'php bin/console doctrine:fixtures:load --no-interaction', 'dbmate --url x rollback', './vendor/bin/phinx rollback', 'liquibase --url=x update',
      'sqitch --chdir db deploy', 'goose -dir m postgres x status', 'diesel --database-url x migration run']],
  ['database clients',
    ['mysql_config --cflags', 'mongod --version'],
    ['psql -c "select 1"', 'mysql -e "select 1"', 'mysqladmin drop mydb', 'mysqlimport db t.txt', 'mariadb-dump x', 'mariadb-admin status', 'mariadb-import db t.txt', 'mongoimport --db x', 'mongoexport --db x', 'mongofiles list', 'mongodump',
      'redis-cli flushall', '/usr/local/bin/mysqladmin drop x', 'FOO=1 mongoimport --db x', "sh -c 'mysqladmin drop x'"]],
]);

test('A452: the shipped config and the built-in default hold the same lists, with the dotnet ef items of the issue', () => {
  const shipped = readFileSync(new URL('../../control-plane/agents/config.yaml', import.meta.url), 'utf8').split(/\r?\n/);
  const val = (/** @type {string} */ k) => (shipped.find((l) => l.startsWith(`  ${k}: "`)) ?? '').slice(k.length + 5, -1);
  assert.equal(val('migrate_commands'), DB_MIGRATE_DEFAULT);
  assert.equal(val('clients'), DB_CLIENTS_DEFAULT);
  const items = DB_MIGRATE_DEFAULT.split(',').map((x) => x.replace(/^ /, ''));
  // AC-1, with the options the tool's parser accepts before the subcommand (A452 fix G5: `dotnet ef --project X database update --help` is accepted by the 11 SDK's tool)
  assert.ok(items.includes('(^| )dotnet ef( -[^ ]+( [^ -][^ ]*)?)* database '), 'dotnet ef database');
  assert.ok(items.includes('(^| )dotnet ef( -[^ ]+( [^ -][^ ]*)?)* migrations (remove|list)( |$)'), 'dotnet ef migrations remove|list');
  assert.ok(!items.includes('(^| )dotnet ef (database|migrations) '), 'the old item is gone');
  for (const it of items) assert.doesNotThrow(() => new RegExp(it), it);
});

for (const [tool, allowed, refused] of TABLE) {
  test(`A452: ${tool}: commands that only write files are allowed, commands that connect, apply, undo or wipe are refused (shipped config and built-in default)`, async () => {
    for (const proj of [dir, bare]) {
      const where = proj === dir ? 'shipped config' : 'built-in default';
      for (const c of refused) {
        const v = await pre('Bash', { command: c }, who, env, proj);
        assert.match(v ?? '(allowed)', DB_REASON, `${where}: not refused as a database command: ${c}`);
      }
      for (const c of allowed) assert.equal(await pre('Bash', { command: c }, who, env, proj), null, `${where}: refused: ${c}`);
    }
  });
}

test('A452 fix G4: on a volume that folds case a word after the subcommand is not read as one (a migration name, a message); the subcommand still is, in any case', async () => {
  await onVolume(FOLDS(), async () => {
    for (const proj of [dir, bare]) {
      for (const c of ['alembic revision -m "check constraint"', 'alembic revision -m Upgrade', 'rails g model Db name:string', 'rails generate controller Db', 'bin/rails g scaffold DB', 'goose create Status sql', 'dbmate new Create',
        'phinx create Test', 'diesel migration generate setup', 'diesel migration generate Database', 'migrate create -ext sql -dir db/migrations Version', 'sqlx migrate add Database', 'atlas migrate new Status',
        'python manage.py makemigrations --name Migrate', 'dotnet ef migrations add Database', 'npx Prisma Generate']) {
        assert.equal(await pre('Bash', { command: c }, who, env, proj), null, `refused: ${c}`);
      }
      for (const c of ['Goose up', 'ALEMBIC upgrade head', 'Rails DB:migrate', 'dbmate UP', 'npx Prisma migrate deploy', 'dotnet EF --project X Database update']) {
        assert.match(await pre('Bash', { command: c }, who, env, proj) ?? '(allowed)', DB_REASON, `not refused: ${c}`);
      }
    }
  });
});

test('A452: on a volume that folds case a directory, or a name nothing exists under, is no database file; a file in another letter case still is', async () => {
  const NAMES = /names the database file/;
  await onVolume(FOLDS(), async () => {
    for (const c of ['cd src/App.Db', 'dotnet build src/App.Db', 'ls src/App.Db/', 'cd src/App.Db && dotnet build', 'cat Lib.Db']) {
      assert.equal(await pre('Bash', { command: c }, who, env, dir), null, `refused: ${c}`);
    }
    // A452 security review: the exemption reads the token against the hook's working directory, so it holds only in the first simple command; a token after a directory
    // change, in a pipe, a group, a subshell, a substitution, a nested shell or behind a directory option is the database file (`other/Lib.Db` is one), as on main
    for (const c of SHIFTED) assert.match(await pre('Bash', { command: c }, who, env, dir) ?? '(allowed)', NAMES, `not refused: ${c}`);
    // A452 fix G3: a pattern, and a path nothing exists under yet whose folder is there, stay the database file (a command may create it); the name forms are for a bare name only
    for (const c of ['cat data/APP.DB', 'cp data/APP.DB out.txt', 'cat DATA/app.db', 'cat src/Store.Db', 'cat data/app.db', 'echo x > data/App.Db', 'cat src/app.db/x.db', 'cat src/App.Db/x.db',
      'cat data/*.DB', 'cat data/*.Db', 'node -e "require(\'better-sqlite3\')(\'data/New.Db\')"', 'cat data/NEW.DB', 'dotnet new classlib -n App.Db -o src/New.Db', 'tool -n data/New.Db', 'cp -n data/APP.DB out.txt',
      // A452 round 2 (S8): a bare name given to an option is no exemption (as on main): the option cannot be told apart from one that opens the file
      'dotnet new classlib -n App.Db', 'dotnet test --filter FullyQualifiedName~App.Db', 'python3 -c "import sqlite3,sys; sqlite3.connect(sys.argv[2])" -n New.Db', 'node app.js --name New.Db']) {
      assert.match(await pre('Bash', { command: c }, who, env, dir) ?? '(allowed)', NAMES, `not refused: ${c}`);
    }
    assert.match(await pre('Read', { file_path: `${dir}/data/APP.DB` }, who, env, dir) ?? '(allowed)', /database/, 'Read of the cased database file');
    assert.match(await pre('Read', { file_path: `${dir}/DATA/app.db` }, who, env, dir) ?? '(allowed)', /database/, 'Read through a cased folder');
  });
  await onVolume(KEEPS(), async () => {
    // the configured spelling is a database file whatever exists there (unchanged): the narrowing is only for a name that matches in another letter case
    for (const c of ['cat data/app.db', 'cat new.db', 'cd src/app.db']) assert.match(await pre('Bash', { command: c }, who, env, dir) ?? '(allowed)', NAMES, `not refused: ${c}`);
    if (WIN) assert.match(await pre('Bash', { command: 'cat data/APP.DB' }, who, env, dir) ?? '(allowed)', NAMES, 'on Windows (A271) APP.DB is app.db');
    else assert.equal(await pre('Bash', { command: 'cat data/APP.DB' }, who, env, dir), null, 'on a volume that keeps case APP.DB is not *.db');
    for (const c of ['cd src/App.Db', 'dotnet build src/App.Db', ...(WIN ? [] : ['dotnet new classlib -n App.Db', 'dotnet test --filter FullyQualifiedName~App.Db'])]) assert.equal(await pre('Bash', { command: c }, who, env, dir), null, `refused: ${c}`);
  });
});

test('A452 round 2 (S9): the case exemption costs one stat per distinct token as typed, memoised in the hook call (the lower-case pass included) and capped at 64; a token past the cap is refused', async () => {
  const { useCaseFs } = await import('../../adapters/claude/hooks/guards/db.mjs');
  const { statSync } = await import('node:fs');
  let calls = 0;
  const prev = useCaseFs({ statSync: /** @type {any} */ ((/** @type {string} */ p) => { calls++; return statSync(p); }) });
  try {
    await onVolume(FOLDS(), async () => {
      // 100 existing directories named like database files: each costs one stat until the cap, the rest are refused unseen
      for (let i = 0; i < 100; i++) mkdirSync(join(dir, 'many', `D${i}.Db`), { recursive: true });
      const many = Array.from({ length: 100 }, (_, i) => `many/D${i}.Db`).join(' ');
      assert.match(await pre('Bash', { command: `ls ${many}` }, who, env, dir) ?? '(allowed)', /names the database file/);
      assert.equal(calls, 64, 'the cap counts lookups, not passes');
      calls = 0;
      // final round: 33 directories are 33 stats and allowed (the lower-case pass reuses the typed answer); 65 are 64 stats and refused
      assert.equal(await pre('Bash', { command: `ls ${Array.from({ length: 33 }, (_, i) => `many/D${i}.Db`).join(' ')}` }, who, env, dir), null, '33 directories are below the cap');
      assert.equal(calls, 33, `one stat per token for 33 tokens: ${calls}`);
      calls = 0;
      assert.match(await pre('Bash', { command: `ls ${Array.from({ length: 65 }, (_, i) => `many/D${i}.Db`).join(' ')}` }, who, env, dir) ?? '(allowed)', /names the database file/, '65 directories pass the cap');
      assert.equal(calls, 64, `one stat per token up to the cap: ${calls}`);
      calls = 0;
      assert.equal(await pre('Bash', { command: 'ls many/D1.Db many/D2.Db' }, who, env, dir), null, 'below the cap a directory is no database file');
      calls = 0;
      assert.match(await pre('Bash', { command: `cat ${Array.from({ length: 3000 }, (_, i) => `x${i}/New${i}.Db`).join(' ')}` }, who, env, dir) ?? '(allowed)', /names the database file/);
      assert.ok(calls <= 2, `a name nothing exists under is refused at once: ${calls}`);
      calls = 0;
      assert.equal(await pre('Bash', { command: 'ls src/App.Db src/App.Db src/App.Db' }, who, env, dir), null);
      assert.equal(calls, 1, `one stat per distinct token, memoised across both passes: ${calls}`);
    });
  } finally { useCaseFs(prev); }
});
