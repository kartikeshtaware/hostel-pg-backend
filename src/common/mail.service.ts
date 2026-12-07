import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import * as nodemailer from 'nodemailer';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { EmailOutbox, User } from '../entities';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BACKOFF_MIN = [1, 5, 30, 120, 360]; // minutes between attempts; 6th failure is final
const MAX_ATTEMPTS = BACKOFF_MIN.length + 1;
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export type MailJob = { to: string; userId?: string | null; subject: string; title: string; body: string; cta?: { label: string; url: string }; kind?: string; footer?: string };

/**
 * Reliable email: every message is written to an outbox table (inside the caller's transaction when one is given,
 * so an email is never sent for something that rolled back) and delivered by a worker with retries and back-off.
 * Works with any SMTP provider (Gmail app password, SES, SendGrid, Mailgun, Zoho, Mailpit for development…).
 */
@Injectable()
export class MailService {
  private log = new Logger('Mail');
  private transport?: nodemailer.Transporter;
  private running: Promise<{ sent: number; failed: number }> | null = null;
  constructor(@InjectRepository(EmailOutbox) private outbox: Repository<EmailOutbox>, @InjectRepository(User) private users: Repository<User>, private ds: DataSource) {}

  get enabled() { return !!process.env.SMTP_HOST; }
  get from() { return process.env.MAIL_FROM || 'PG Manager <no-reply@localhost>'; }
  appUrl() { return (process.env.APP_URL || 'http://localhost:8080').replace(/\/$/, ''); }
  private tx() {
    if (!this.transport) {
      const port = parseInt(process.env.SMTP_PORT || '587', 10);
      this.transport = nodemailer.createTransport({
        host: process.env.SMTP_HOST, port, secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
        connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
        tls: process.env.SMTP_TLS_INSECURE === 'true' ? { rejectUnauthorized: false } : undefined,
      } as any);
    }
    return this.transport;
  }

  render(j: Pick<MailJob, 'title' | 'body' | 'cta' | 'footer'>) {
    const text = `${j.title}\n\n${j.body}\n${j.cta ? `\n${j.cta.label}: ${j.cta.url}\n` : ''}\n— PG Manager${j.footer ? `\n${j.footer}` : ''}`;
    const paras = j.body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;line-height:1.55;color:#1c2540;font-size:15px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
    const html = `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:560px;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e3e7f0" cellpadding="0" cellspacing="0">
<tr><td style="background:#3347c8;padding:16px 24px;color:#fff;font-weight:700;font-size:16px">PG Manager</td></tr>
<tr><td style="padding:24px"><h1 style="margin:0 0 14px;font-size:19px;color:#0f1a3d">${esc(j.title)}</h1>${paras}
${j.cta ? `<p style="margin:22px 0 6px"><a href="${esc(j.cta.url)}" style="background:#3347c8;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block">${esc(j.cta.label)}</a></p><p style="margin:8px 0 0;font-size:12px;color:#6b7592;word-break:break-all">Or paste this link into your browser:<br>${esc(j.cta.url)}</p>` : ''}
</td></tr><tr><td style="padding:14px 24px;background:#f9fafd;color:#6b7592;font-size:12px;line-height:1.5">${esc(j.footer || 'You are receiving this because you have a PG Manager account. You can turn off notification emails in Profile → Email notifications.')}</td></tr>
</table></td></tr></table></body></html>`;
    return { text, html };
  }

  /** Queue an email. Returns false (and logs once) when SMTP is not configured. */
  async enqueue(j: MailJob, em?: EntityManager): Promise<boolean> {
    if (!this.enabled) { this.warnOnce(); return false; }
    const { text, html } = this.render(j);
    const repo = em ? em.getRepository(EmailOutbox) : this.outbox;
    await repo.save(repo.create({ userId: j.userId ?? null, toEmail: j.to, subject: j.subject.slice(0, 200), textBody: text, htmlBody: html, kind: j.kind || 'NOTIFICATION' }));
    this.kick();
    return true;
  }
  private warned = false;
  private warnOnce() { if (!this.warned) { this.warned = true; this.log.warn('SMTP_HOST is not set — emails are NOT being sent. Configure SMTP_* in the environment.'); } }

  /** Flush soon (after the caller's transaction has had time to commit). */
  kick() { if (this.enabled) setTimeout(() => this.flush().catch((e) => this.log.error(e)), 800).unref?.(); }

  /** Claim one due row at a time (SKIP LOCKED => safe with several API instances), send it, record the result. */
  async flush(limit = 25): Promise<{ sent: number; failed: number }> {
    if (!this.enabled) return { sent: 0, failed: 0 };
    // one local worker at a time; a caller arriving mid-run waits for it, then does a fresh pass so nothing queued meanwhile is missed
    if (this.running) { await this.running.catch(() => undefined); return this.flush(limit); }
    this.running = this.pass(limit);
    try { return await this.running; } finally { this.running = null; }
  }
  private async pass(limit: number): Promise<{ sent: number; failed: number }> {
    let sent = 0, failed = 0;
    {
      for (let i = 0; i < limit; i++) {
        const rows: any[] = await this.ds.query(
          `UPDATE "email_outbox" SET "status"='SENDING', "attempts"="attempts"+1, "nextAttemptAt"=now()+interval '10 minutes'
           WHERE "id" = (SELECT "id" FROM "email_outbox" WHERE "status" IN ('PENDING','SENDING') AND "nextAttemptAt" <= now() ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
           RETURNING *`);
        const row = Array.isArray(rows[0]) ? rows[0][0] : rows[0];
        if (!row) break;
        try {
          await this.tx().sendMail({ from: this.from, to: row.toEmail, subject: row.subject, text: row.textBody, html: row.htmlBody });
          await this.ds.query(`UPDATE "email_outbox" SET "status"='SENT', "sentAt"=now(), "lastError"=NULL WHERE "id"=$1`, [row.id]); sent++;
        } catch (e: any) {
          const final = row.attempts >= MAX_ATTEMPTS; failed++;
          const wait = BACKOFF_MIN[Math.min(row.attempts - 1, BACKOFF_MIN.length - 1)];
          await this.ds.query(`UPDATE "email_outbox" SET "status"=$2, "lastError"=$3, "nextAttemptAt"=now()+($4 || ' minutes')::interval WHERE "id"=$1`, [row.id, final ? 'FAILED' : 'PENDING', String(e?.message || e).slice(0, 500), String(wait)]);
          this.log.warn(`Email to ${row.toEmail} failed (attempt ${row.attempts}/${MAX_ATTEMPTS}): ${e?.message}`);
        }
      }
    }
    return { sent, failed };
  }

  async status() {
    const counts = await this.ds.query(`SELECT "status", count(*)::int AS n FROM "email_outbox" GROUP BY "status"`);
    const by = (s: string) => counts.find((c: any) => c.status === s)?.n || 0;
    const recentFailures = await this.outbox.find({ where: { status: 'FAILED' }, order: { createdAt: 'DESC' }, take: 10, select: ['id', 'toEmail', 'subject', 'lastError', 'attempts', 'createdAt'] });
    return { configured: this.enabled, host: process.env.SMTP_HOST || null, from: this.from, appUrl: this.appUrl(), pending: by('PENDING') + by('SENDING'), sent: by('SENT'), failed: by('FAILED'), recentFailures };
  }
  async retryFailed() { const r: any = await this.ds.query(`UPDATE "email_outbox" SET "status"='PENDING', "attempts"=0, "nextAttemptAt"=now() WHERE "status"='FAILED'`); this.kick(); return { requeued: Array.isArray(r) ? r[1] : r?.rowCount ?? 0 }; }
  /** Send immediately (not via the outbox) so an admin sees the real SMTP error. */
  async sendTest(to: string) {
    if (!this.enabled) throw new Error('SMTP is not configured on the server (SMTP_HOST is empty).');
    const { text, html } = this.render({ title: 'Test email', body: 'If you can read this, email delivery from PG Manager is working.', cta: { label: 'Open PG Manager', url: this.appUrl() } });
    await this.tx().sendMail({ from: this.from, to, subject: 'PG Manager test email', text, html });
  }
  async purgeOld() { await this.ds.query(`DELETE FROM "email_outbox" WHERE "status"='SENT' AND "sentAt" < now() - interval '30 days'`); }

  // ---------- account emails (sent regardless of the notification preference) ----------
  private resetLink(token: string) { return `${this.appUrl()}/#/reset/${token}`; }
  /** Issues a one-time reset token (stored hashed) and returns the plain token. */
  async issueToken(user: User, hours: number, em?: EntityManager): Promise<string> {
    const token = randomBytes(24).toString('hex');
    const repo = em ? em.getRepository(User) : this.users;
    await repo.update(user.id, { resetToken: sha(token), resetExpires: new Date(Date.now() + hours * 3600_000) });
    return token;
  }
  async sendReset(user: User, em?: EntityManager) {
    const token = await this.issueToken(user, 1, em);
    const sent = await this.enqueue({ to: user.email, userId: user.id, kind: 'PASSWORD_RESET', subject: 'Reset your PG Manager password', title: 'Reset your password', body: `Hi ${user.name.split(' ')[0]},\n\nWe received a request to reset your password. This link works for 1 hour. If you didn't ask for this, you can ignore this email — your password won't change.`, cta: { label: 'Choose a new password', url: this.resetLink(token) }, footer: 'This is a security email about your account.' }, em);
    return { token, sent };
  }
  /** For accounts created by an owner/admin: a link to choose their own password (no password is ever emailed). */
  async sendSetPassword(user: User, context: string, em?: EntityManager) {
    const token = await this.issueToken(user, 72, em);
    await this.enqueue({ to: user.email, userId: user.id, kind: 'SET_PASSWORD', subject: 'Set up your PG Manager account', title: 'Welcome to PG Manager', body: `Hi ${user.name.split(' ')[0]},\n\n${context}\n\nUse the button below to choose your own password. The link works for 3 days; after that, use “Forgot password” on the sign-in page.`, cta: { label: 'Set my password', url: this.resetLink(token) }, footer: 'This is a security email about your account.' }, em);
  }
}
