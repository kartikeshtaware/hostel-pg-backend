import { MigrationInterface, QueryRunner } from 'typeorm';

export class Constraints1793808602000 implements MigrationInterface {
  name = 'Constraints1793808602000';
  public async up(q: QueryRunner): Promise<void> {
    // SRS 11 / 16.29: a bed can never hold overlapping ACTIVE reservations/stays.
    await q.query(`CREATE EXTENSION IF NOT EXISTS btree_gist`);
    await q.query(`ALTER TABLE "bed_allocation" ADD CONSTRAINT bed_allocation_no_overlap
      EXCLUDE USING gist ("bedId" WITH =, daterange("startDate", COALESCE("endDate", 'infinity'::date), '[)') WITH &&)
      WHERE ("status" = 'ACTIVE')`);
    await q.query(`ALTER TABLE "payment" ADD CONSTRAINT payment_amounts_chk CHECK ("claimedAmount" > 0 AND "verifiedAmount" >= 0)`);
    await q.query(`ALTER TABLE "bill" ADD CONSTRAINT bill_amounts_chk CHECK ("total" >= 0 AND "paid" >= 0)`);
    await q.query(`ALTER TABLE "room" ADD CONSTRAINT room_capacity_chk CHECK ("capacity" >= 1)`);
    // One active stay per resident (SRS 12.2 default)
    await q.query(`CREATE UNIQUE INDEX one_open_stay_per_resident ON "stay" ("residentId") WHERE "status" IN ('CHECKED_IN','ACTIVE','MOVE_OUT_REQUESTED')`);
  }
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS one_open_stay_per_resident`);
    await q.query(`ALTER TABLE "room" DROP CONSTRAINT room_capacity_chk`);
    await q.query(`ALTER TABLE "bill" DROP CONSTRAINT bill_amounts_chk`);
    await q.query(`ALTER TABLE "payment" DROP CONSTRAINT payment_amounts_chk`);
    await q.query(`ALTER TABLE "bed_allocation" DROP CONSTRAINT bed_allocation_no_overlap`);
  }
}
