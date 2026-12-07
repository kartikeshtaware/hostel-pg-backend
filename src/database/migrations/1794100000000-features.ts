import { MigrationInterface, QueryRunner } from 'typeorm';

/** v3: auto bills, reminders, agreement + ID on stay, waitlist, two-factor login. */
export class Features1794100000000 implements MigrationInterface {
  name = 'Features1794100000000';
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "user" ADD "totpSecret" character varying, ADD "totpEnabled" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "property" ADD "autoBillEnabled" boolean NOT NULL DEFAULT false, ADD "autoBillDay" integer NOT NULL DEFAULT 1, ADD "lastAutoBillMonth" character varying, ADD "reminderEnabled" boolean NOT NULL DEFAULT true, ADD "reminderDaysBefore" integer NOT NULL DEFAULT 3, ADD "agreementText" text, ADD "agreementRequired" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "stay" ADD "idFileId" uuid, ADD "agreementAcceptedAt" TIMESTAMP WITH TIME ZONE, ADD "agreementHash" character varying`);
    await q.query(`CREATE TABLE "reminder_log" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "billId" uuid NOT NULL, "kind" character varying NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_reminder_log" PRIMARY KEY ("id"))`);
    await q.query(`CREATE INDEX "IDX_reminder_log_bill" ON "reminder_log" ("billId", "kind", "createdAt")`);
    await q.query(`CREATE TABLE "waitlist_entry" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "propertyId" uuid NOT NULL, "userId" uuid NOT NULL, "phone" character varying NOT NULL, "sharing" integer, "note" text, "status" character varying NOT NULL DEFAULT 'ACTIVE', "notifiedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_waitlist_entry" PRIMARY KEY ("id"))`);
    await q.query(`CREATE INDEX "IDX_waitlist_property" ON "waitlist_entry" ("propertyId")`);
    await q.query(`CREATE INDEX "IDX_waitlist_user" ON "waitlist_entry" ("userId")`);
  }
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "waitlist_entry"`);
    await q.query(`DROP TABLE "reminder_log"`);
    await q.query(`ALTER TABLE "stay" DROP COLUMN "idFileId", DROP COLUMN "agreementAcceptedAt", DROP COLUMN "agreementHash"`);
    await q.query(`ALTER TABLE "property" DROP COLUMN "autoBillEnabled", DROP COLUMN "autoBillDay", DROP COLUMN "lastAutoBillMonth", DROP COLUMN "reminderEnabled", DROP COLUMN "reminderDaysBefore", DROP COLUMN "agreementText", DROP COLUMN "agreementRequired"`);
    await q.query(`ALTER TABLE "user" DROP COLUMN "totpSecret", DROP COLUMN "totpEnabled"`);
  }
}
