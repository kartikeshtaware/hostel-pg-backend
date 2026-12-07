import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MailService } from './common/mail.service';
import { ExtrasService } from './property/extras.service';
import { BillingService } from './property/billing.service';
import { BookingsService } from './property/bookings.service';
import { OpsService } from './property/ops.service';
import { StaysService } from './property/stays.service';

const LOCK_KEY = 874_113_001; // arbitrary app-wide advisory-lock id

/**
 * Background jobs. Safe to run in every API instance: each run first takes a PostgreSQL advisory lock,
 * so only one instance does the work at a time. Email delivery uses row-level SKIP LOCKED claims instead.
 */
@Injectable()
export class Scheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private log = new Logger('Scheduler');
  private timers: NodeJS.Timeout[] = [];
  constructor(private ds: DataSource, private mail: MailService, private bookings: BookingsService, private billing: BillingService, private stays: StaysService, private ops: OpsService, private extras: ExtrasService) {}
  onApplicationBootstrap() {
    if (process.env.DISABLE_SCHEDULER === 'true') return;
    const every = (ms: number, fn: () => Promise<any>) => { const t = setInterval(() => fn().catch((e) => this.log.error(e)), ms); t.unref(); this.timers.push(t); };
    every(5 * 60_000, () => this.runAll());
    every(15_000, () => this.mail.flush());
    every(24 * 3600_000, () => this.mail.purgeOld());
    setTimeout(() => this.runAll().catch((e) => this.log.error(e)), 5_000).unref();
  }
  onApplicationShutdown() { this.timers.forEach(clearInterval); }

  async runAll() {
    const qr = this.ds.createQueryRunner(); await qr.connect();
    try {
      const got = await qr.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
      if (!got[0]?.ok) return { skipped: 'another instance is running the jobs' };
      try { return await this.jobs(); } finally { await qr.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]); }
    } finally { await qr.release(); }
  }
  private async jobs() {
    const list: [string, () => Promise<any>][] = [
      ['expire reservations', () => this.bookings.expireReservations()],
      ['mark overdue bills', () => this.billing.markOverdue()],
      ['execute scheduled transfers', () => this.stays.runDueTransfers()],
      ['publish scheduled notices', () => this.ops.publishScheduled()],
      ['automatic monthly bills', () => this.extras.autoBills()],
      ['payment reminders', () => this.extras.reminders()],
      ['notify waitlist', () => this.extras.notifyWaitlist()],
    ];
    const out: Record<string, any> = {};
    for (const [name, fn] of list) { try { out[name] = await fn(); } catch (e) { this.log.error(`${name} failed: ${e}`); } }
    return out;
  }
}
