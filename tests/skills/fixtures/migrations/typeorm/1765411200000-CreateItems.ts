import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateItems1765411200000 implements MigrationInterface {
    name = 'CreateItems1765411200000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "items" ("id" SERIAL NOT NULL, "name" character varying NOT NULL, "menuId" integer, CONSTRAINT "PK_ba5885359424c15ca6b9e79bcf6" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "items" ADD CONSTRAINT "FK_5b1d3b1e7a1e8a7a3a0a6d1c9f1" FOREIGN KEY ("menuId") REFERENCES "menus"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "items" DROP CONSTRAINT "FK_5b1d3b1e7a1e8a7a3a0a6d1c9f1"`);
        await queryRunner.query(`DROP TABLE "items"`);
    }

}
