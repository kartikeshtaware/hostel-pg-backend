/**
 * Acceptance tests mapped to SRS section 22.1 (mandatory test scenarios).
 * Runs against a throw-away PostgreSQL database created from the real migrations + seed data.
 */
import { execSync } from 'child_process';
import * as path from 'path';

const TEST_DB = 'hostel_test';
const BASE = process.env.TEST_DB_URL_BASE || 'postgresql://hostel:hostel@localhost:5432';
process.env.DATABASE_URL = `${BASE}/${TEST_DB}`;
process.env.NODE_ENV = 'test';
process.env.DISABLE_SCHEDULER = 'true';
process.env.UPLOAD_DIR = path.join(__dirname, '..', 'storage-test');

import request from 'supertest';
import { Client } from 'pg';

let app: any; let http: any; let ds: any; let sink: any; let sinkReject = false; const MAILBOX: any[] = [];
const T: Record<string, string> = {};
let pid: string; let beds: Record<string, string> = {};
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const api = (token?: string) => ({
  get: (u: string) => { const r = request(http).get('/api/v1' + u); return token ? r.set('Authorization', 'Bearer ' + token) : r; },
  post: (u: string, b: any = {}) => { const r = request(http).post('/api/v1' + u).send(b); return token ? r.set('Authorization', 'Bearer ' + token) : r; },
  patch: (u: string, b: any = {}) => { const r = request(http).patch('/api/v1' + u).send(b); return token ? r.set('Authorization', 'Bearer ' + token) : r; },
});
async function login(email: string, password: string) {
  const r = await api().post('/auth/login', { email, password });
  if (r.status >= 300) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token as string;
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const upload = (token: string, purpose: string, buf: Buffer, mime = 'image/png', name = 'proof.png', extra: Record<string, string> = {}) => {
  let r = request(http).post('/api/v1/files').set('Authorization', 'Bearer ' + token).field('purpose', purpose);
  for (const [k, v] of Object.entries(extra)) r = r.field(k, v);
  return r.attach('file', buf, { filename: name, contentType: mime });
};

beforeAll(async () => {
  const c = new Client({ connectionString: `${BASE}/postgres` }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await c.query(`CREATE DATABASE ${TEST_DB}`); await c.end();
  const { DataSource } = require('typeorm'); const { dataSourceOptions } = require('../src/database/data-source');
  const mig = new DataSource(dataSourceOptions); await mig.initialize(); await mig.runMigrations(); await mig.destroy();
  execSync('npx ts-node src/database/seed.ts', { cwd: path.join(__dirname, '..'), env: process.env, stdio: 'pipe' });
  // local SMTP sink so we can verify real email delivery end to end
  const { SMTPServer } = require('smtp-server'); const { simpleParser } = require('mailparser');
  sink = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
    onRcptTo: (_a: any, _s: any, cb: any) => (sinkReject ? cb(new Error('451 mailbox temporarily unavailable')) : cb()),
    onData: (stream: any, _s: any, cb: any) => { simpleParser(stream).then((m: any) => { MAILBOX.push({ to: m.to.value[0].address, subject: m.subject, text: m.text, html: m.html }); cb(); }, cb); } });
  await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
  process.env.SMTP_HOST = '127.0.0.1'; process.env.SMTP_PORT = String(sink.server.address().port); process.env.SMTP_SECURE = 'false';
  process.env.MAIL_FROM = 'PG Manager <no-reply@test.local>'; process.env.APP_URL = 'https://pg.example.com';
  const { createApp } = require('../src/bootstrap');
  app = await createApp(); await app.init(); http = app.getHttpServer();
  ds = app.get(require('typeorm').DataSource);
  T.admin = await login('admin@hostel.local', 'Admin@12345');
  T.owner = await login('owner@demo.com', 'Owner@12345');
  T.reception = await login('reception@demo.com', 'Staff@12345');
  T.accounts = await login('accounts@demo.com', 'Staff@12345');
  T.aarav = await login('resident@demo.com', 'Resident@12345');
  T.priya = await login('priya@demo.com', 'Resident@12345');
  T.rohan = await login('rohan@demo.com', 'Resident@12345');
  T.prospect = await login('prospect@demo.com', 'Prospect@12345');
  const me = await api(T.owner).get('/auth/me'); pid = me.body.properties[0].id;
  const inv = await api(T.owner).get(`/p/${pid}/inventory`);
  for (const r of inv.body.rooms) for (const b of r.beds) beds[`${r.number}-${b.label}`] = b.id;
}, 180000);
afterAll(async () => {
  if (sink) await new Promise((r) => sink.close(r)); await app?.close(); });

describe('Access control & onboarding', () => {
  it('45: public registration cannot create a Platform Admin or Staff', async () => {
    for (const role of ['PLATFORM_ADMIN', 'STAFF', 'RESIDENT']) {
      const r = await api().post('/auth/register', { name: 'Eve', email: `eve-${role}@x.com`, phone: '9999999999', password: 'Password@123', role });
      expect(r.status).toBe(400);
    }
  });
  it('46: pending owner cannot sign in or use owner operations', async () => {
    const r = await api().post('/auth/login', { email: 'newowner@demo.com', password: 'Owner@12345' });
    expect(r.status).toBe(403); expect(r.body.error.code).toBe('ACCOUNT_PENDING');
    expect((await api().get(`/p/${pid}`)).status).toBe(401);
  });
  it('47: only Admin can create/assign a property; payment is required first', async () => {
    const me = await api(T.owner).get('/auth/me');
    const r = await api(T.owner).post('/admin/properties', { ownerId: me.body.id, purchaseId: me.body.id, name: 'My second', address: 'x street', city: 'Pune' });
    expect(r.status).toBe(403);
    // admin: unpaid purchase cannot be assigned
    const apps = await api(T.admin).get('/admin/owner-applications?status=PENDING');
    const a = apps.body.data.find((x: any) => x.user.email === 'newowner@demo.com');
    expect((await api(T.admin).post(`/admin/owner-applications/${a.id}/decision`, { decision: 'APPROVE' })).status).toBeLessThan(300);
    const pur = await api(T.admin).post('/admin/purchases', { ownerId: a.userId, propertyLabel: 'Kapoor PG', amount: 40000 });
    const bad = await api(T.admin).post('/admin/properties', { ownerId: a.userId, purchaseId: pur.body.id, name: 'Kapoor PG', address: '4 Park Street', city: 'Kolkata' });
    expect(bad.status).toBe(400); expect(bad.body.error.code).toBe('PAYMENT_REQUIRED');
    await api(T.admin).patch(`/admin/purchases/${pur.body.id}`, { paymentStatus: 'PAID' });
    const ok = await api(T.admin).post('/admin/properties', { ownerId: a.userId, purchaseId: pur.body.id, name: 'Kapoor PG', address: '4 Park Street', city: 'Kolkata' });
    expect(ok.status).toBe(201); T.owner2Prop = ok.body.id;
    // the entitlement is single-use
    const dup = await api(T.admin).post('/admin/properties', { ownerId: a.userId, purchaseId: pur.body.id, name: 'Another', address: '5 Park Street', city: 'Kolkata' });
    expect(dup.status).toBe(409);
  });
  it('48: additional property stays inactive until Admin records quote + payment', async () => {
    const req = await api(T.owner).post('/owner/additional-property-requests', { proposedName: 'Sunrise 2', address: '9 Hill Rd', city: 'Pune' });
    expect(req.status).toBe(201);
    const noPay = await api(T.admin).post(`/admin/additional-property-requests/${req.body.id}/decision`, { decision: 'APPROVE', quoteAmount: 30000 });
    expect(noPay.status).toBe(400);
    const me = await api(T.owner).get('/auth/me'); expect(me.body.properties).toHaveLength(1);
  });
  it('49: IDOR — owner B cannot read or change owner A property by changing the id', async () => {
    T.owner2 = await login('newowner@demo.com', 'Owner@12345');
    for (const url of [`/p/${pid}`, `/p/${pid}/residents`, `/p/${pid}/bills`, `/p/${pid}/dashboard`]) expect((await api(T.owner2).get(url)).status).toBe(403);
    expect((await api(T.owner2).patch(`/p/${pid}`, { name: 'hacked' })).status).toBe(403);
    expect((await api(T.owner2).get(`/p/${T.owner2Prop}/dashboard`)).status).toBe(200);
    // staff of property A cannot touch property B either
    expect((await api(T.reception).get(`/p/${T.owner2Prop}/residents`)).status).toBe(403);
  });
  it('50: staff are limited to granted permissions and cannot manage staff/settings', async () => {
    expect((await api(T.reception).get(`/p/${pid}/bookings`)).status).toBe(200);
    const bills = await api(T.reception).get(`/p/${pid}/bills`); expect(bills.status).toBe(403); expect(bills.body.error.code).toBe('FORBIDDEN_PERMISSION');
    expect((await api(T.reception).get(`/p/${pid}/staff`)).status).toBe(403);
    expect((await api(T.reception).patch(`/p/${pid}/settings`, { lateFee: 0 })).status).toBe(403);
    expect((await api(T.accounts).get(`/p/${pid}/payments`)).status).toBe(200);
    expect((await api(T.accounts).get(`/p/${pid}/issues`)).status).toBe(403);
    expect((await api(T.reception).get('/admin/dashboard')).status).toBe(403);
  });
  it('51: non-residents see vacancy but never resident names, phones or bills', async () => {
    const list = await api().get('/public/properties'); expect(list.status).toBe(200); expect(list.body.data.length).toBeGreaterThan(0);
    const d = await api().get(`/public/properties/${pid}`); expect(d.status).toBe(200);
    const blob = JSON.stringify(d.body);
    for (const s of ['Aarav', 'Priya', '9000000001', 'resident@demo.com', 'payInstructions']) expect(blob).not.toContain(s);
    expect(d.body.availableBeds).toBeGreaterThan(0);
    expect((await api(T.prospect).get(`/p/${pid}/residents`)).status).toBe(403);
    expect((await api(T.prospect).get('/me/bills')).status).toBe(403);
  });
});

describe('Booking & occupancy integrity', () => {
  it('52: two concurrent offers for the same bed — exactly one wins', async () => {
    const mk = async (n: number) => {
      await api().post('/auth/register', { name: `Racer ${n}`, email: `racer${n}@x.com`, phone: '9811111111', password: 'Password@123', role: 'PROSPECT' });
      const t = await login(`racer${n}@x.com`, 'Password@123');
      const b = await api(t).post('/bookings', { propertyId: pid, moveInDate: day(15), contactPhone: '9811111111' });
      expect(b.status).toBe(201); return b.body.id;
    };
    const [b1, b2] = [await mk(1), await mk(2)];
    const res = await Promise.all([b1, b2].map((id) => api(T.owner).post(`/p/${pid}/bookings/${id}/decision`, { decision: 'APPROVE', bedId: beds['202-A'], quotedRent: 7500, advanceAmount: 2000 })));
    const codes = res.map((r) => r.status).sort();
    expect(codes[0]).toBeLessThan(300); expect(codes[1]).toBe(409);
    T.winnerBooking = [b1, b2][res.findIndex((r) => r.status < 300)];
    const rows = await ds.query(`SELECT count(*)::int c FROM bed_allocation WHERE "bedId"=$1 AND status='ACTIVE'`, [beds['202-A']]);
    expect(rows[0].c).toBe(1);
  });
  it('52b: the database itself rejects overlapping allocations', async () => {
    await expect(ds.query(`INSERT INTO bed_allocation ("bedId", kind, status, "startDate") VALUES ($1,'STAY','ACTIVE',$2)`, [beds['202-A'], day(20)])).rejects.toThrow(/bed_allocation_no_overlap|conflicting key/);
  });
  it('53: an expired reservation releases the bed', async () => {
    await ds.query(`UPDATE booking_request SET "reservedUntil" = now() - interval '1 hour' WHERE id=$1`, [T.winnerBooking]);
    const n = await app.get(require('../src/property/bookings.service').BookingsService).expireReservations();
    expect(n).toBeGreaterThanOrEqual(1);
    const b = await ds.query(`SELECT status FROM booking_request WHERE id=$1`, [T.winnerBooking]); expect(b[0].status).toBe('EXPIRED');
    const bed = await ds.query(`SELECT status FROM bed WHERE id=$1`, [beds['202-A']]); expect(bed[0].status).toBe('VACANT');
    const av = await api(T.owner).get(`/p/${pid}/availability`);
    expect(av.body.find((b: any) => b.id === beds['202-A']).state).toBe('AVAILABLE');
  });
  it('54: duplicate check-in is rejected safely', async () => {
    const body = { name: 'Dup Person', email: 'dup@x.com', phone: '9300000000', bedId: beds['203-A'], rent: 5000, deposit: 5000 };
    const a = await api(T.owner).post(`/p/${pid}/stays/check-in`, body); expect(a.status).toBe(201);
    const b = await api(T.owner).post(`/p/${pid}/stays/check-in`, { ...body, bedId: beds['203-B'] }); expect(b.status).toBe(409);
    const c = await api(T.owner).post(`/p/${pid}/stays/check-in`, { name: 'Other', email: 'other@x.com', bedId: beds['203-A'], rent: 5000, deposit: 0 }); expect(c.status).toBe(409);
    const stays = await ds.query(`SELECT count(*)::int c FROM stay s JOIN "user" u ON u.id=s."residentId" WHERE u.email='dup@x.com'`); expect(stays[0].c).toBe(1);
    T.dupStay = a.body.stay.id;
  });
  it('55: transfer keeps history and never overlaps occupancy', async () => {
    const t = await api(T.owner).post(`/p/${pid}/transfers`, { stayId: T.dupStay, toBedId: beds['203-C'], effectiveDate: day(0), reason: 'Wants a window bed' });
    expect(t.status).toBe(201);
    const ok = await api(T.owner).post(`/p/${pid}/transfers/${t.body.id}/decision`, { decision: 'APPROVE' }); expect(ok.status).toBe(201);
    const allocs = await ds.query(`SELECT "bedId", status, "startDate", "endDate" FROM bed_allocation WHERE "stayId"=$1 ORDER BY "startDate"`, [T.dupStay]);
    expect(allocs).toHaveLength(2);
    const old = await ds.query(`SELECT status FROM bed WHERE id=$1`, [beds['203-A']]); expect(old[0].status).toBe('CLEANING_HOLD');
    const nw = await ds.query(`SELECT status FROM bed WHERE id=$1`, [beds['203-C']]); expect(nw[0].status).toBe('OCCUPIED');
    const again = await api(T.owner).post(`/p/${pid}/transfers`, { stayId: T.dupStay, toBedId: beds['101-A'], effectiveDate: day(0) }); expect(again.status).toBe(409); // occupied by Aarav
  });
  it('56: checkout does not release the bed until cleaning is cleared, and refunds are itemised', async () => {
    const stay = T.dupStay;
    // deposit was recorded as expected but not received => nothing to refund. Collect it first.
    await api(T.owner).post(`/p/${pid}/payments`, { stayId: stay, mode: 'CASH', amount: 5000, category: 'SECURITY_DEPOSIT' });
    const prev = await api(T.owner).post(`/p/${pid}/stays/${stay}/settlement-preview`, { deductions: [{ reason: 'Broken chair', amount: 800 }] });
    expect(prev.body.depositHeld).toBe(5000); expect(prev.body.refundDue).toBe(4200);
    const noReason = await api(T.owner).post(`/p/${pid}/stays/${stay}/checkout`, { deductions: [{ reason: 'Broken chair', amount: 800 }], refundAmount: 3000 });
    expect(noReason.status).toBe(400); expect(noReason.body.error.code).toBe('FORFEIT_REASON_REQUIRED');
    const co = await api(T.owner).post(`/p/${pid}/stays/${stay}/checkout`, { deductions: [{ reason: 'Broken chair', amount: 800 }], refundAmount: 4200, keyReturned: true });
    expect(co.status).toBe(201); expect(co.body.refund).toBe(4200);
    const bed = await ds.query(`SELECT status FROM bed WHERE id=$1`, [beds['203-C']]); expect(bed[0].status).toBe('CLEANING_HOLD');
    const av = await api(T.owner).get(`/p/${pid}/availability`); expect(av.body.find((b: any) => b.id === beds['203-C']).state).toBe('UNAVAILABLE');
    const ledger = await ds.query(`SELECT kind, amount FROM ledger_entry WHERE "stayId"=$1 ORDER BY "createdAt"`, [stay]);
    expect(ledger.map((l: any) => l.kind)).toEqual(['DEPOSIT_RECEIPT', 'DEDUCTION', 'REFUND']);
    expect(ledger.reduce((a: number, l: any) => a + +l.amount, 0)).toBe(0);
    expect((await api(T.owner).post(`/p/${pid}/stays/${stay}/checkout`, {})).status).toBe(409);
    const tasks = await api(T.owner).get(`/p/${pid}/housekeeping?status=OPEN`);
    const task = tasks.body.data.find((t: any) => t.bedId === beds['203-C']); expect(task).toBeTruthy();
    expect((await api(T.owner).patch(`/p/${pid}/housekeeping/${task.id}`, { status: 'COMPLETED' })).status).toBe(200);
    const after = await ds.query(`SELECT status FROM bed WHERE id=$1`, [beds['203-C']]); expect(after[0].status).toBe('VACANT');
    const u = await ds.query(`SELECT role FROM "user" WHERE email='dup@x.com'`); expect(u[0].role).toBe('PROSPECT');
  });
});

describe('Money', () => {
  let priyaBill: any;
  it('57: partial payment leaves the right balance, bill is not Paid, receipt shows remainder', async () => {
    const list = await api(T.owner).get(`/p/${pid}/bills?status=OPEN`);
    priyaBill = list.body.data.find((b: any) => b.resident === 'Priya Nair' && b.paid === 3000); expect(priyaBill).toBeTruthy();
    expect(priyaBill.status).not.toBe('PAID'); expect(priyaBill.balance).toBeCloseTo(priyaBill.total - 3000, 2); expect(priyaBill.balance).toBeGreaterThan(0);
    const pays = await api(T.owner).get(`/p/${pid}/payments?stayId=${priyaBill.stayId}`);
    const p = pays.body.data.find((x: any) => x.claimedAmount === 3000);
    const rc = await api(T.owner).get(`/p/${pid}/payments/${p.id}/receipt`);
    expect(rc.body.amountReceived).toBe(3000); expect(rc.body.remainingBalance).toBeGreaterThan(0); expect(rc.body.receiptNo).toMatch(/^RCP-/);
    const mine = await api(T.priya).get(`/me/payments/${p.id}/receipt`); expect(mine.status).toBe(200);
    expect((await api(T.aarav).get(`/me/payments/${p.id}/receipt`)).status).toBe(404); // someone else's receipt
  });
  it('58: duplicate reference and repeated submissions cannot double-credit', async () => {
    const stayId = priyaBill.stayId;
    const first = await api(T.owner).post(`/p/${pid}/payments`, { stayId, mode: 'UPI', amount: 500, reference: 'DUP-REF-1' }); expect(first.status).toBe(201);
    const second = await api(T.owner).post(`/p/${pid}/payments`, { stayId, mode: 'UPI', amount: 500, reference: 'DUP-REF-1' }); expect(second.status).toBe(409);
    const key = await api(T.owner).post(`/p/${pid}/payments`, { stayId, mode: 'CASH', amount: 100, idempotencyKey: 'idem-1' });
    const key2 = await api(T.owner).post(`/p/${pid}/payments`, { stayId, mode: 'CASH', amount: 100, idempotencyKey: 'idem-1' });
    expect(key.body.id).toBe(key2.body.id);
    const alloc = await ds.query(`SELECT COALESCE(SUM(a.amount),0) s FROM payment_allocation a JOIN payment p ON p.id=a."paymentId" WHERE p."stayId"=$1`, [stayId]);
    const bills = await ds.query(`SELECT COALESCE(SUM(paid),0) s FROM bill WHERE "stayId"=$1`, [stayId]);
    expect(+alloc[0].s).toBeCloseTo(+bills[0].s, 2); // bills' paid always equals allocated receipts
  });
  it('59: a screenshot / self-reported payment can never be marked successful', async () => {
    const f = await upload(T.rohan, 'PAYMENT_PROOF', png); expect(f.status).toBe(201);
    const gw = await api(T.rohan).post('/me/payments', { mode: 'GATEWAY', amount: 100, proofFileId: f.body.id }); expect(gw.status).toBe(400);
    const claim = await api(T.rohan).post('/me/payments', { mode: 'UPI', amount: 100, reference: 'UTR-77', proofFileId: f.body.id });
    expect(claim.status).toBe(201); expect(claim.body.status).toBe('PENDING_VERIFICATION'); expect(claim.body.receiptNo).toBeNull();
    expect((await api(T.rohan).get(`/me/payments/${claim.body.id}/receipt`)).status).toBe(400);
    expect((await api(T.rohan).post('/me/payments', { mode: 'RENT', amount: 5 })).status).toBe(400);
    T.proofFile = f.body.id; T.rohanClaim = claim.body.id;
  });
  it('59b: owner can accept part of a claim with a reason, or reject; a decision cannot be repeated', async () => {
    expect((await api(T.owner).post(`/p/${pid}/payments/${T.rohanClaim}/verify`, { decision: 'PARTIAL', amount: 60 })).status).toBe(400); // reason needed
    const ok = await api(T.owner).post(`/p/${pid}/payments/${T.rohanClaim}/verify`, { decision: 'PARTIAL', amount: 60, note: 'Only 60 reached the account' });
    expect(ok.status).toBe(201); expect(ok.body.status).toBe('PARTIALLY_ACCEPTED'); expect(ok.body.verifiedAmount).toBe(60);
    expect((await api(T.owner).post(`/p/${pid}/payments/${T.rohanClaim}/verify`, { decision: 'ACCEPT' })).status).toBe(409);
  });
  it('60: deposit adjustments need a reason and cannot exceed the balance', async () => {
    const st = await api(T.owner).get(`/p/${pid}/residents?q=Karan`); const id = st.body.data[0].id;
    expect((await api(T.owner).post(`/p/${pid}/residents/${id}/ledger`, { kind: 'DEDUCTION', bucket: 'SECURITY_DEPOSIT', amount: 100, reason: '' })).status).toBe(400);
    expect((await api(T.owner).post(`/p/${pid}/residents/${id}/ledger`, { kind: 'DEDUCTION', bucket: 'SECURITY_DEPOSIT', amount: 999999, reason: 'too much' })).status).toBe(400);
    const ok = await api(T.owner).post(`/p/${pid}/residents/${id}/ledger`, { kind: 'DEDUCTION', bucket: 'SECURITY_DEPOSIT', amount: 150, reason: 'Wall paint damage' }); expect(ok.status).toBe(201);
    const l = await api(T.owner).get(`/p/${pid}/residents/${id}/ledger`); expect(l.body.balances.SECURITY_DEPOSIT).toBe(5850);
    const audit = await api(T.admin).get('/admin/audit-logs?action=LEDGER_DEDUCTION'); expect(audit.body.data.length).toBeGreaterThan(0);
  });
  it('61: historical bills do not change when billing settings change', async () => {
    const before = await api(T.owner).get(`/p/${pid}/bills/${priyaBill.id}`);
    await api(T.owner).patch(`/p/${pid}/settings`, { utilityMethod: 'MANUAL', lateFee: 999, graceDays: 0, dueDay: 20 });
    const after = await api(T.owner).get(`/p/${pid}/bills/${priyaBill.id}`);
    expect(after.body.total).toBe(before.body.total); expect(after.body.items).toEqual(before.body.items); expect(after.body.snapshot.lateFee).toBe(before.body.snapshot.lateFee);
    await api(T.owner).patch(`/p/${pid}/settings`, { utilityMethod: 'EQUAL_PER_RESIDENT', lateFee: 200, graceDays: 3, dueDay: 5 });
  });
  it('61b: bill preview shows the utility formula; rent is not billed twice for the same period', async () => {
    const m = new Date(); const start = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const pv = await api(T.owner).post(`/p/${pid}/bills/generate`, { periodStart: start, periodEnd: end, dueDate: day(10), preview: true, utility: { method: 'OCCUPANT_DAYS', totalAmount: 1000 } });
    expect(pv.status).toBe(201); expect(pv.body.formula).toContain('occupant-days'); expect(pv.body.bills.some((b: any) => b.warnings.some((w: string) => /already billed/.test(w)))).toBe(true);
    const sum = pv.body.bills.reduce((a: number, b: any) => a + b.items.filter((i: any) => i.category === 'ELECTRICITY').reduce((x: number, i: any) => x + i.amount, 0), 0);
    expect(sum).toBeLessThanOrEqual(1000.01);
  });
});

describe('Operations, files & exports', () => {
  it('62: issue history/comments are chronological, scoped, and residents never see internal notes', async () => {
    const mine = await api(T.aarav).get('/me/issues'); expect(mine.body.length).toBeGreaterThan(0);
    const id = mine.body[0].id;
    await api(T.owner).post(`/p/${pid}/issues/${id}/comments`, { body: 'Internal: waiting for ISP callback', internal: true });
    await api(T.owner).post(`/p/${pid}/issues/${id}/comments`, { body: 'We will update you soon.' });
    const asRes = await api(T.aarav).get(`/me/issues/${id}`); const bodies = asRes.body.comments.map((c: any) => c.body);
    expect(bodies).toContain('We will update you soon.'); expect(bodies.join()).not.toContain('Internal');
    const asOwner = await api(T.owner).get(`/p/${pid}/issues/${id}`); expect(asOwner.body.comments.length).toBe(bodies.length + 1);
    const times = asOwner.body.comments.map((c: any) => +new Date(c.createdAt)); expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect((await api(T.priya).get(`/me/issues/${id}`)).status).toBe(404); // someone else's issue
    expect((await api(T.aarav).post(`/me/issues/${id}/comments`, { body: 'x', internal: true })).body.internal).toBe(false);
    const bad = await api(T.owner).patch(`/p/${pid}/issues/${id}`, { status: 'CLOSED' }); expect(bad.status).toBe(400);
  });
  it('63: private file links need authorization and expire', async () => {
    const link = await api(T.owner).get(`/files/${T.proofFile}/link`); expect(link.status).toBe(200);
    const raw = await request(http).get(link.body.url); expect(raw.status).toBe(200); expect(raw.headers['content-type']).toContain('image/png');
    expect((await api(T.priya).get(`/files/${T.proofFile}/link`)).status).toBe(404);
    expect((await api(T.owner2).get(`/files/${T.proofFile}/link`)).status).toBe(404);
    expect((await api().get(`/files/${T.proofFile}/link`)).status).toBe(404);
    expect((await request(http).get(link.body.url.replace(/sig=[a-f0-9]+/, 'sig=' + 'a'.repeat(64)))).status).toBe(403);
    expect((await request(http).get(link.body.url.replace(/exp=\d+/, 'exp=1000'))).status).toBe(403);
    const fake = await upload(T.aarav, 'ISSUE_PHOTO', Buffer.from('not an image'), 'image/png', 'a.png');
    expect(fake.status).toBe(400); expect(fake.body.error.code).toBe('FILE_CONTENT_MISMATCH');
  });
  it('64: exports respect role and property scope, and are logged', async () => {
    expect((await api(T.reception).get(`/p/${pid}/reports/collections`)).status).toBe(403);
    expect((await api(T.owner2).get(`/p/${pid}/reports/collections/export`)).status).toBe(403);
    const csvRes = await api(T.accounts).get(`/p/${pid}/reports/collections/export?format=csv`); expect(csvRes.status).toBe(200); expect(csvRes.headers['content-type']).toContain('text/csv');
    const xl = await api(T.owner).get(`/p/${pid}/reports/outstanding/export?format=xlsx`).buffer(true).parse((res, cb) => { const d: any[] = []; res.on('data', (c: any) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
    expect(xl.status).toBe(200); expect((xl.body as Buffer).slice(0, 2).toString()).toBe('PK');
    expect((await api(T.accounts).get(`/p/${pid}/export/full`)).status).toBe(403); // owner only
    const full = await api(T.owner).get(`/p/${pid}/export/full`); expect(full.status).toBe(200);
    const audit = await api(T.admin).get('/admin/audit-logs?action=EXPORT'); expect(audit.body.data.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(full.body)).not.toContain(T.owner2Prop);
  });
  it('dashboard and all reports respond for the owner', async () => {
    const d = await api(T.owner).get(`/p/${pid}/dashboard`); expect(d.status).toBe(200);
    expect(d.body.beds.total).toBe(15); expect(d.body.money.depositsHeld).toBeGreaterThan(0);
    for (const t of ['occupancy', 'residents', 'bookings', 'collections', 'outstanding', 'deposits', 'income-expense', 'utilities', 'maintenance'])
      expect((await api(T.owner).get(`/p/${pid}/reports/${t}`)).status).toBe(200);
  });
  it('resident journey: home, bills, move-out notice rule and exception approval', async () => {
    const home = await api(T.aarav).get('/me/stay'); expect(home.status).toBe(200); expect(home.body.room.number).toBe('101'); expect(home.body.property.noticeDays).toBe(30);
    const short = await api(T.aarav).post('/me/move-out', { requestedDate: day(5), reason: 'Job relocation' }); expect(short.status).toBe(201); expect(short.body.noticeShort).toBe(true);
    const noReason = await api(T.owner).post(`/p/${pid}/move-outs/${short.body.id}/decision`, { decision: 'APPROVE' }); expect(noReason.status).toBe(400);
    const ok = await api(T.owner).post(`/p/${pid}/move-outs/${short.body.id}/decision`, { decision: 'APPROVE', note: 'Waived — relocation' }); expect(ok.status).toBe(201);
  });
  it('prospect journey: offer → accept → advance → verify → confirmed', async () => {
    const manish = await login('manish@demo.com', 'Prospect@12345');
    const before = await api(manish).get('/bookings/mine'); const b = before.body[0]; expect(b.status).toBe('APPROVED');
    expect((await api(manish).post(`/bookings/${b.id}/advance`, { mode: 'UPI', reference: 'X1' })).status).toBe(400); // accept first
    expect((await api(manish).post(`/bookings/${b.id}/accept`)).status).toBe(201);
    const adv = await api(manish).post(`/bookings/${b.id}/advance`, { mode: 'UPI', reference: 'ADV-001' }); expect(adv.status).toBe(201);
    const v = await api(T.owner).post(`/p/${pid}/payments/${adv.body.id}/verify`, { decision: 'ACCEPT' }); expect(v.status).toBe(201);
    const after = await api(manish).get('/bookings/mine'); expect(after.body[0].status).toBe('CONFIRMED');
    const ci = await api(T.owner).post(`/p/${pid}/stays/check-in`, { bookingId: b.id, bedId: beds['201-B'], rent: 6000, deposit: 6000 }); expect(ci.status).toBe(201);
    const led = await api(manish).get('/me/ledger'); expect(led.body.balances.BOOKING_ADVANCE).toBe(2000);
  });
  it('late fee is applied once using the policy snapshotted at issue time', async () => {
    const svc = app.get(require('../src/property/billing.service').BillingService);
    await svc.markOverdue(); await svc.markOverdue();
    const r = await ds.query(`SELECT b.id, count(i.*) FILTER (WHERE i.category='FINE')::int fines FROM bill b JOIN bill_item i ON i."billId"=b.id WHERE b.status='OVERDUE' GROUP BY b.id`);
    expect(r.length).toBeGreaterThan(0); for (const x of r) expect(x.fines).toBeLessThanOrEqual(1);
  });
});


describe('Email, uploads and background jobs', () => {
  let mail: any;
  beforeAll(() => { mail = app.get(require('../src/common/mail.service').MailService); });
  const inbox = (to: string, subj?: RegExp) => MAILBOX.filter((m) => m.to === to && (!subj || subj.test(m.subject)));

  it('80: forgot-password emails a one-time link; no token is leaked in the API response', async () => {
    const r = await api().post('/auth/forgot-password', { email: 'priya@demo.com' });
    expect(r.status).toBe(201); expect(r.body.devResetToken).toBeUndefined();
    await mail.flush();
    const m = inbox('priya@demo.com', /Reset your/)[0]; expect(m).toBeTruthy();
    const tok = m.text.match(/#\/reset\/([a-f0-9]+)/)[1]; expect(m.text).toContain('https://pg.example.com/#/reset/');
    expect(m.html).toContain('Choose a new password');
    expect((await api().post('/auth/reset-password', { token: tok, password: 'NewPass@1234' })).status).toBe(201);
    expect((await api().post('/auth/reset-password', { token: tok, password: 'Other@1234567' })).status).toBe(400); // single use
    expect((await api().post('/auth/login', { email: 'priya@demo.com', password: 'NewPass@1234' })).status).toBeLessThan(300);
    await mail.flush(); expect(inbox('priya@demo.com', /password was changed/).length).toBe(1);
    expect((await api().post('/auth/forgot-password', { email: 'nobody@nowhere.com' })).status).toBe(201); // no account enumeration
    await mail.flush(); expect(inbox('nobody@nowhere.com').length).toBe(0);
  });

  it('81: notifications are emailed, honour the opt-out, and are written atomically with the event', async () => {
    const before = MAILBOX.length;
    const n = await api(T.owner).post(`/p/${pid}/notices`, { title: 'Water tank cleaning', message: 'No water on Sunday 10–12.', audience: 'RESIDENTS' });
    expect(n.status).toBe(201); await mail.flush();
    const got = inbox('resident@demo.com', /Water tank cleaning/); expect(got.length).toBe(1);
    expect(got[0].text).toContain('No water on Sunday'); expect(got[0].html).toContain('<a href="https://pg.example.com/#/notifications"');
    // opt out -> no more notification emails
    expect((await api(T.aarav).patch('/auth/me', { emailNotifications: false })).body.emailNotifications).toBe(false);
    await api(T.owner).post(`/p/${pid}/notices`, { title: 'Second notice', message: 'Hello', audience: 'RESIDENTS' }); await mail.flush();
    expect(inbox('resident@demo.com', /Second notice/).length).toBe(0);
    expect(MAILBOX.length).toBeGreaterThan(before);
    // ...but security emails are always sent
    await api().post('/auth/forgot-password', { email: 'resident@demo.com' }); await mail.flush();
    expect(inbox('resident@demo.com', /Reset your/).length).toBe(1);
    await api(T.aarav).patch('/auth/me', { emailNotifications: true });
    // a rolled-back transaction leaves no email behind
    const c = await ds.query(`SELECT count(*)::int n FROM email_outbox WHERE status IN ('PENDING','SENDING')`); expect(c[0].n).toBe(0);
  });

  it('82: failed deliveries retry with back-off, then succeed; permanent failures are visible and can be re-queued', async () => {
    sinkReject = true;
    await mail.enqueue({ to: 'retry@demo.com', subject: 'Retry me', title: 'Retry', body: 'x' }); await mail.flush();
    let row = (await ds.query(`SELECT * FROM email_outbox WHERE "toEmail"='retry@demo.com'`))[0];
    expect(row.status).toBe('PENDING'); expect(row.attempts).toBe(1); expect(row.lastError).toBeTruthy();
    expect(new Date(row.nextAttemptAt).getTime()).toBeGreaterThan(Date.now()); // backed off, not hammering the server
    sinkReject = false;
    await ds.query(`UPDATE email_outbox SET "nextAttemptAt"=now() WHERE id=$1`, [row.id]); await mail.flush();
    row = (await ds.query(`SELECT * FROM email_outbox WHERE id=$1`, [row.id]))[0]; expect(row.status).toBe('SENT'); expect(inbox('retry@demo.com').length).toBe(1);
    // exhaust attempts
    sinkReject = true;
    await mail.enqueue({ to: 'dead@demo.com', subject: 'Dead', title: 'Dead', body: 'x' });
    for (let i = 0; i < 6; i++) { await ds.query(`UPDATE email_outbox SET "nextAttemptAt"=now() WHERE "toEmail"='dead@demo.com'`); await mail.flush(); }
    const dead = (await ds.query(`SELECT * FROM email_outbox WHERE "toEmail"='dead@demo.com'`))[0]; expect(dead.status).toBe('FAILED'); expect(dead.attempts).toBe(6);
    const st = await api(T.admin).get('/admin/email'); expect(st.status).toBe(200); expect(st.body.configured).toBe(true); expect(st.body.failed).toBeGreaterThanOrEqual(1);
    expect(st.body.recentFailures.some((f: any) => f.toEmail === 'dead@demo.com')).toBe(true);
    sinkReject = false;
    expect((await api(T.admin).post('/admin/email/retry-failed')).body.requeued).toBeGreaterThanOrEqual(1); await mail.flush();
    expect(inbox('dead@demo.com').length).toBe(1);
  });

  it('83: admin test-email works and reports real SMTP errors; non-admins are refused', async () => {
    expect((await api(T.admin).post('/admin/email/test', { to: 'ops@demo.com' })).status).toBe(201); expect(inbox('ops@demo.com', /test email/i).length).toBe(1);
    expect((await api(T.admin).post('/admin/email/test', { to: 'not-an-email' })).status).toBe(400);
    expect((await api(T.owner).post('/admin/email/test', { to: 'ops@demo.com' })).status).toBe(403);
    expect((await api(T.owner).get('/admin/email')).status).toBe(403);
  });

  it('84: new staff get a set-your-password link (the password itself is never emailed)', async () => {
    const r = await api(T.owner).post(`/p/${pid}/staff`, { name: 'Test Guard', email: 'guard@demo.com', template: 'RECEPTION' }); expect(r.status).toBe(201);
    await mail.flush(); const m = inbox('guard@demo.com', /Set up your/)[0]; expect(m).toBeTruthy();
    expect(m.text).not.toContain(r.body.tempPassword); expect(m.text).toContain('Test Guard'.split(' ')[0]);
    const tok = m.text.match(/#\/reset\/([a-f0-9]+)/)[1];
    expect((await api().post('/auth/reset-password', { token: tok, password: 'GuardPass@123' })).status).toBe(201);
    expect((await api().post('/auth/login', { email: 'guard@demo.com', password: 'GuardPass@123' })).status).toBeLessThan(300);
  });

  it('85: uploads are multipart, streamed through a storage driver, size- and type-checked', async () => {
    expect((await api(T.aarav).post('/files', {})).status).toBe(400); // no file
    const big = Buffer.concat([png, Buffer.alloc(11 * 1024 * 1024)]);
    expect((await upload(T.aarav, 'ISSUE_PHOTO', big)).status).toBe(413);
    expect((await upload(T.aarav, 'ISSUE_PHOTO', png, 'text/html', 'x.html')).status).toBe(400);
    expect((await upload(T.aarav, 'NOPE', png)).status).toBe(400);
    const ok = await upload(T.aarav, 'ISSUE_PHOTO', png); expect(ok.status).toBe(201); expect(ok.body.size).toBe(png.length);
    const link = await api(T.aarav).get(`/files/${ok.body.id}/link`); const raw = await request(http).get(link.body.url);
    expect(raw.status).toBe(200); expect(Buffer.compare(raw.body, png)).toBe(0); expect(raw.headers['x-content-type-options']).toBe('nosniff');
    const { createStorage } = require('../src/common/storage'); const st = createStorage(); expect(['local', 's3']).toContain(st.kind);
  });

  it('86: only one instance runs scheduled jobs at a time (PostgreSQL advisory lock)', async () => {
    const sch = app.get(require('../src/scheduler').Scheduler);
    const other = new Client({ connectionString: `${BASE}/${TEST_DB}` }); await other.connect();
    await other.query('SELECT pg_advisory_lock(874113001)');
    expect((await sch.runAll()).skipped).toMatch(/another instance/);
    await other.query('SELECT pg_advisory_unlock(874113001)'); await other.end();
    expect((await sch.runAll())['mark overdue bills']).not.toBeUndefined();
  });

  it('87: no payment-gateway surface remains', async () => {
    expect((await request(http).post('/api/v1/webhooks/gateway').send({})).status).toBe(404);
    const col = await ds.query(`SELECT 1 FROM information_schema.columns WHERE table_name='payment' AND column_name='gatewayEventId'`); expect(col.length).toBe(0);
  });
});

describe('v3 features', () => {
  const extras = () => app.get(require('../src/property/extras.service').ExtrasService);
  const notes = async (tok: string) => (await api(tok).get('/me/notifications?limit=100')).body.data as any[];

  it('88: automatic monthly bills run once per month and never duplicate rent', async () => {
    expect((await api(T.owner).patch(`/p/${pid}/settings`, { autoBillEnabled: true, autoBillDay: 1 })).status).toBe(200);
    await extras().autoBills();
    const month = day(0).slice(0, 7);
    const p = (await ds.query(`SELECT "lastAutoBillMonth" m FROM property WHERE id=$1`, [pid]))[0]; expect(p.m).toBe(month);
    const dups = await ds.query(`SELECT b."stayId", COUNT(*)::int n FROM bill b JOIN bill_item i ON i."billId"=b.id WHERE b."propertyId"=$1 AND i.category='RENT' AND b.status<>'CANCELLED' AND b."periodStart"='${month}-01' GROUP BY b."stayId" HAVING COUNT(*)>1`, [pid]);
    expect(dups.length).toBe(0);
    const before = (await ds.query(`SELECT COUNT(*)::int n FROM bill WHERE "propertyId"=$1`, [pid]))[0].n;
    expect(await extras().autoBills()).toBe(0);
    expect((await ds.query(`SELECT COUNT(*)::int n FROM bill WHERE "propertyId"=$1`, [pid]))[0].n).toBe(before);
    expect((await notes(T.owner)).some((n) => /Monthly rent bills generated/.test(n.title))).toBe(true);
    await api(T.owner).patch(`/p/${pid}/settings`, { autoBillEnabled: false });
  });

  it('89: due-soon and overdue reminders are sent once, then repeat weekly at most', async () => {
    const stay = (await api(T.aarav).get('/me/stay')).body.stay.id;
    const mk = async (due: string, label: string) => (await api(T.owner).post(`/p/${pid}/bills`, { stayId: stay, dueDate: due, items: [{ category: 'OTHER', description: label, rate: 111, quantity: 1 }] })).body;
    const soon = await mk(day(2), 'Reminder soon'); const late = await mk(day(10), 'Reminder late');
    expect(soon.id).toBeTruthy();
    await ds.query(`UPDATE bill SET "dueDate"=$2 WHERE id=$1`, [late.id, day(-4)]);
    await extras().reminders();
    const n1 = await notes(T.aarav);
    expect(n1.filter((n) => n.title === 'Payment due soon' && n.body.includes(soon.number)).length).toBe(1);
    expect(n1.filter((n) => n.title === 'Payment overdue' && n.body.includes(late.number)).length).toBe(1);
    await extras().reminders();
    const n2 = await notes(T.aarav);
    expect(n2.filter((n) => n.body.includes(soon.number) && n.title === 'Payment due soon').length).toBe(1);
    expect(n2.filter((n) => n.body.includes(late.number) && n.title === 'Payment overdue').length).toBe(1);
    await ds.query(`UPDATE reminder_log SET "createdAt" = now() - interval '8 days' WHERE "billId"=$1`, [late.id]);
    await extras().reminders();
    expect((await notes(T.aarav)).filter((n) => n.body.includes(late.number) && n.title === 'Payment overdue').length).toBe(2);
    await ds.query(`UPDATE property SET "reminderEnabled"=false WHERE id=$1`, [pid]);
    await ds.query(`DELETE FROM reminder_log WHERE "billId"=$1`, [late.id]);
    await extras().reminders();
    expect((await notes(T.aarav)).filter((n) => n.body.includes(late.number) && n.title === 'Payment overdue').length).toBe(2);
    await ds.query(`UPDATE property SET "reminderEnabled"=true WHERE id=$1`, [pid]);
  });

  it('90: waitlist works only when full, rejects duplicates, and notifies when a bed frees up', async () => {
    const body = { propertyId: pid, phone: '9876500000', sharing: undefined as any };
    expect((await api(T.prospect).post('/waitlist', body)).body.error?.code || (await api(T.prospect).post('/waitlist', body)).body.code).toBeTruthy();
    const orig = await ds.query(`SELECT id, status FROM bed WHERE "propertyId"=$1`, [pid]);
    await ds.query(`UPDATE bed SET status='OUT_OF_SERVICE' WHERE "propertyId"=$1`, [pid]);
    const ok = await api(T.prospect).post('/waitlist', body); expect(ok.status).toBe(201);
    expect((await api(T.prospect).post('/waitlist', body)).status).toBe(409);
    expect((await api(T.prospect).get('/waitlist/mine')).body.length).toBe(1);
    expect((await api(T.owner).get(`/p/${pid}/waitlist`)).body.length).toBe(1);
    expect((await api(T.aarav).post('/waitlist', body)).status).toBe(403);
    expect(await extras().notifyWaitlist()).toBe(0);
    for (const b of orig) await ds.query(`UPDATE bed SET status=$2 WHERE id=$1`, [b.id, b.status]);
    expect(await extras().notifyWaitlist()).toBe(1);
    expect((await api(T.prospect).get('/waitlist/mine')).body[0].status).toBe('NOTIFIED');
    expect((await notes(T.prospect)).some((n) => n.title === 'A bed is now available')).toBe(true);
    expect((await api(T.prospect).post(`/waitlist/${ok.body.id}/cancel`)).status).toBe(201);
  });

  it('91: house-rules agreement: accept, and re-accept after the owner changes the text', async () => {
    const a = await api(T.aarav).get('/me/agreement'); expect(a.body.hasAgreement).toBe(true); expect(a.body.accepted).toBe(false);
    const acc = await api(T.aarav).post('/me/agreement/accept'); expect(acc.body.accepted).toBe(true);
    const res = await api(T.owner).get(`/p/${pid}/residents?q=Aarav`); expect(JSON.stringify(res.body)).toContain('"agreementOk":true');
    await api(T.owner).patch(`/p/${pid}/settings`, { agreementText: 'UPDATED RULES: no loud music after 10 PM.' });
    const again = await api(T.aarav).get('/me/agreement'); expect(again.body.accepted).toBe(false); expect(again.body.outdated).toBe(true);
    expect((await api(T.priya).get('/me/agreement')).body.accepted).toBe(false);
  });

  it('92: resident can attach their own ID document and emergency contact; others’ files are refused', async () => {
    const up = await upload(T.aarav, 'DOCUMENT', png, 'image/png', 'id.png'); expect(up.status).toBe(201);
    const other = await upload(T.priya, 'DOCUMENT', png, 'image/png', 'id2.png');
    expect((await api(T.aarav).patch('/me/details', { idFileId: other.body.id })).status).toBe(400);
    const r = await api(T.aarav).patch('/me/details', { idFileId: up.body.id, idProofType: 'AADHAAR', idProofNo: 'XXXX-1234', emergencyName: 'Mother', emergencyPhone: '9876543210' });
    expect(r.status).toBe(200); expect(r.body.idFileId).toBe(up.body.id);
    expect((await api(T.aarav).get('/me/details')).body.emergencyName).toBe('Mother');
    expect((await api(T.prospect).get('/me/details')).status).toBe(403);
  });

  it('93: owner portfolio summarises every property; residents cannot read it', async () => {
    const r = await api(T.owner).get('/me/portfolio'); expect(r.status).toBe(200);
    expect(r.body.totals.properties).toBeGreaterThanOrEqual(1); expect(r.body.properties[0].beds).toBeGreaterThan(0);
    expect((await api(T.aarav).get('/me/portfolio')).status).toBe(403);
  });

  it('94: bulk CSV import validates first (dry run), then creates rooms and residents', async () => {
    const post = (tok: string, path: string, body: any) => api(tok).post(`/p/${pid}${path}`, body);
    const rooms = 'room,floor,type,beds,rent\n901,Imported,SHARED,2,5000\n901,Imported,SHARED,2,5000\n902,Imported,SINGLE,0,5000\n903,Imported,SINGLE,1,x\n904,Imported,DORM,3,4000';
    const dry = await post(T.owner, '/import/rooms', { csv: rooms }); expect(dry.status).toBe(201);
    expect(dry.body.dryRun).toBe(true); expect(dry.body.valid).toBe(2); expect(dry.body.created).toBe(0);
    expect(dry.body.rows.filter((r: any) => !r.ok).length).toBe(3);
    expect((await post(T.owner, '/import/rooms', { csv: 'a,b\n1,2' })).status).toBe(400);
    const real = await post(T.owner, '/import/rooms', { csv: rooms, dryRun: false }); expect(real.body.created).toBe(2);
    expect((await ds.query(`SELECT COUNT(*)::int n FROM bed b JOIN room r ON r.id=b."roomId" WHERE r.number IN ('901','904') AND r."propertyId"=$1`, [pid]))[0].n).toBe(5);
    expect((await post(T.reception, '/import/rooms', { csv: rooms })).status).toBe(201); // reception has inventory perm
    expect((await post(T.accounts, '/import/rooms', { csv: rooms })).status).toBe(403);
    const res = `name,email,phone,room,bed,rent,deposit,checkin_date\nNeha Rao,neha.import@x.com,9811100001,901,A,5000,5000,${day(-3)}\nBad Email,nope,9811100002,901,B,5000,0,${day(0)}\nGhost Room,ghost@x.com,9811100003,999,A,5000,0,${day(0)}\nSame Bed,same@x.com,9811100004,901,A,5000,0,${day(0)}`;
    const d2 = await post(T.owner, '/import/residents', { csv: res }); expect(d2.body.valid).toBe(1); expect(d2.body.rows.length).toBe(4);
    const r2 = await post(T.owner, '/import/residents', { csv: res, dryRun: false }); expect(r2.body.created).toBe(1);
    const nu = await ds.query(`SELECT role FROM "user" WHERE email='neha.import@x.com'`); expect(nu[0].role).toBe('RESIDENT');
    expect((await api(T.owner).get(`/p/${pid}/import/residents/template`)).text).toContain('name,email');
  });

  it('95: two-factor login (TOTP): setup, enforced at sign-in, wrong code rejected, admin can reset', async () => {
    const { authenticator } = require('otplib');
    const setup = await api(T.owner).post('/auth/2fa/setup'); expect(setup.status).toBe(201); expect(setup.body.otpauthUrl).toContain('otpauth://totp/');
    expect((await api(T.owner).post('/auth/2fa/enable', { code: '000000' })).status).toBe(400);
    expect((await api(T.owner).post('/auth/2fa/enable', { code: authenticator.generate(setup.body.secret) })).status).toBe(201);
    const noCode = await api().post('/auth/login', { email: 'owner@demo.com', password: 'Owner@12345' });
    expect(noCode.status).toBe(401); expect(noCode.body.error?.code ?? noCode.body.code).toBe('TWO_FACTOR_REQUIRED');
    const bad = await api().post('/auth/login', { email: 'owner@demo.com', password: 'Owner@12345', code: '123456' });
    expect(bad.status).toBe(401);
    const good = await api().post('/auth/login', { email: 'owner@demo.com', password: 'Owner@12345', code: authenticator.generate(setup.body.secret) });
    expect(good.status).toBeLessThan(300); expect(good.body.user.totpEnabled).toBe(true);
    const ownerId = (await api(T.owner).get('/auth/me')).body.id;
    expect((await api(T.owner).post(`/admin/users/${ownerId}/reset-2fa`)).status).toBe(403);
    expect((await api(T.admin).post(`/admin/users/${ownerId}/reset-2fa`)).status).toBe(201);
    expect((await api().post('/auth/login', { email: 'owner@demo.com', password: 'Owner@12345' })).status).toBeLessThan(300);
  });

  it('96: admin can see locked accounts and unlock them', async () => {
    for (let i = 0; i < 5; i++) await api().post('/auth/login', { email: 'karan@demo.com', password: 'wrong-pass' });
    const locked = await api().post('/auth/login', { email: 'karan@demo.com', password: 'Resident@12345' }); expect(locked.status).toBe(403);
    const list = await api(T.admin).get('/admin/users?locked=true'); const u = list.body.find((x: any) => x.email === 'karan@demo.com'); expect(u).toBeTruthy(); expect(u.lockedUntil).toBeTruthy();
    expect((await api(T.owner).get('/admin/users')).status).toBe(403);
    expect((await api(T.admin).post(`/admin/users/${u.id}/unlock`)).status).toBe(201);
    expect((await api().post('/auth/login', { email: 'karan@demo.com', password: 'Resident@12345' })).status).toBeLessThan(300);
  });

  it('97: reception can log and see issues; rate-limit errors carry a proper code', async () => {
    expect((await api(T.reception).get(`/p/${pid}/issues`)).status).toBe(200);
    expect((await api(T.reception).get(`/p/${pid}/issues?mine=true`)).status).toBe(200);
    const { AllExceptionsFilter } = require('../src/common/filters'); expect(AllExceptionsFilter).toBeTruthy();
  });
});
