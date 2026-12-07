import { MigrationInterface, QueryRunner } from 'typeorm';

/** Email outbox + per-user email preference; removes the unused payment-gateway event column. */
export class Mail1793900000000 implements MigrationInterface {
  name = 'Mail1793900000000';
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "user" ADD "emailNotifications" boolean NOT NULL DEFAULT true`);
    await q.query(`CREATE TABLE "email_outbox" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid, "toEmail" character varying NOT NULL, "subject" character varying NOT NULL, "textBody" text NOT NULL, "htmlBody" text NOT NULL, "kind" character varying NOT NULL DEFAULT 'NOTIFICATION', "status" character varying NOT NULL DEFAULT 'PENDING', "attempts" integer NOT NULL DEFAULT '0', "nextAttemptAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastError" text, "sentAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_email_outbox" PRIMARY KEY ("id"))`);
    await q.query(`CREATE INDEX "IDX_email_outbox_status_next" ON "email_outbox" ("status", "nextAttemptAt")`);
    await q.query(`DROP INDEX IF EXISTS "IDX_99c7113a9f20a9799fa016765a"`);
    await q.query(`ALTER TABLE "payment" DROP COLUMN "gatewayEventId"`);
  }
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "payment" ADD "gatewayEventId" character varying`);
    await q.query(`CREATE UNIQUE INDEX "IDX_99c7113a9f20a9799fa016765a" ON "payment" ("gatewayEventId") WHERE "gatewayEventId" IS NOT NULL`);
    await q.query(`DROP TABLE "email_outbox"`);
    await q.query(`ALTER TABLE "user" DROP COLUMN "emailNotifications"`);
  }
}
