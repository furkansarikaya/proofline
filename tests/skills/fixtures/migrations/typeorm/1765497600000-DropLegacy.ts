import { MigrationInterface, QueryRunner } from "typeorm";

export class DropLegacy1765497600000 implements MigrationInterface {
    name = 'DropLegacy1765497600000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "items" DROP COLUMN "legacy"`);
        await queryRunner.dropTable("legacy_items");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "legacy_items" ("id" SERIAL NOT NULL, CONSTRAINT "PK_0f3c0e4d1b6a4f1e9d2c7a8b5e6" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "items" ADD "legacy" character varying`);
    }

}
