import { Migration } from '@mikro-orm/migrations';

export class Migration20261211101500 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table "item" ("id" serial primary key, "name" varchar(255) not null, "menu_id" int null);`);
    this.addSql(`alter table "item" add constraint "item_menu_id_foreign" foreign key ("menu_id") references "menu" ("id") on update cascade on delete set null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "item" cascade;`);
  }

}
