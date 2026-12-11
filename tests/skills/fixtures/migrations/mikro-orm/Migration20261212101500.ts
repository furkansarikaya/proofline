import { Migration } from '@mikro-orm/migrations';

export class Migration20261212101500 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table "item" drop column "legacy";`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "item" add column "legacy" varchar(255) null;`);
  }

}
