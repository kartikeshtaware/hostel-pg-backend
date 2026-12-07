import { MigrationInterface, QueryRunner } from 'typeorm';

export class FilePosition1793858140913 implements MigrationInterface {
  name = 'FilePosition1793858140913';
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "file_record" ADD "position" integer NOT NULL DEFAULT '0'`);
  }
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "file_record" DROP COLUMN "position"`);
  }
}
