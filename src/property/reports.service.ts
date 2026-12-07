import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { Property, User } from '../entities';
import { AuditService } from '../common/services';
import { bedAvailability } from '../common/vacancy';
import { csv, monthStart, today, addDays } from '../common/util';

export type Report = { title: string; columns: { key: string; label: string; type?: 'money' | 'date' | 'number' | 'text' }[]; rows: any[]; summary?: Record<string, any>; note?: string };

@Injectable()
export class ReportsService {
  constructor(private ds: DataSource, private audit: AuditService) {}

  async dashboard(p: Property) {
    const t = today(); const ms = monthStart(t);
    const me = addDays(ms.slice(0, 7) + '-28', 4).slice(0, 7) + '-01'; // first day of next month
    const q = async (sql: string, params: any[] = [p.id]) => (await this.ds.query(sql, params))[0];
    const avail = await bedAvailability(this.ds.manager, p.id, t);
    const bedRows = await this.ds.query(`SELECT b.status, COUNT(*)::int n FROM bed b WHERE b."propertyId" = $1 AND b.archived=false GROUP BY b.status`, [p.id]);
    const n = (s: string) => bedRows.find((r) => r.status === s)?.n || 0;
    const total = bedRows.reduce((a, r) => a + r.n, 0);
    const occupied = n('OCCUPIED');
    const rooms = (await q(`SELECT COUNT(*)::int c FROM room WHERE "propertyId"=$1 AND archived=false`)).c;
    const expected = await q(`SELECT COALESCE(SUM(total),0) s FROM bill WHERE "propertyId"=$1 AND status<>'CANCELLED' AND "dueDate" >= $2 AND "dueDate" < $3`, [p.id, ms, me]);
    const collected = await q(`SELECT COALESCE(SUM("verifiedAmount"),0) s FROM payment WHERE "propertyId"=$1 AND status IN ('VERIFIED','PARTIALLY_ACCEPTED') AND category IN ('RENT','PREPAYMENT') AND "verifiedAt" >= $2 AND "verifiedAt" < $3`, [p.id, ms, me]);
    const overdue = await q(`SELECT COALESCE(SUM(total-paid),0) s, COUNT(*)::int c FROM bill WHERE "propertyId"=$1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND "dueDate" < CURRENT_DATE`);
    const upcoming = await this.ds.query(`SELECT b.id, b.number, b."dueDate", b.total - b.paid AS balance, u.name FROM bill b JOIN stay s ON s.id=b."stayId" JOIN "user" u ON u.id=s."residentId" WHERE b."propertyId"=$1 AND b.status IN ('ISSUED','PARTIALLY_PAID') AND b."dueDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + 7 ORDER BY b."dueDate" LIMIT 6`, [p.id]);
    const deposits = await q(`SELECT COALESCE(SUM(amount),0) s FROM ledger_entry WHERE "propertyId"=$1 AND bucket='SECURITY_DEPOSIT'`);
    const pendingBookings = (await q(`SELECT COUNT(*)::int c FROM booking_request WHERE "propertyId"=$1 AND status='PENDING'`)).c;
    const pendingPayments = (await q(`SELECT COUNT(*)::int c FROM payment WHERE "propertyId"=$1 AND status='PENDING_VERIFICATION'`)).c;
    const moveOuts = (await q(`SELECT COUNT(*)::int c FROM move_out_request WHERE "propertyId"=$1 AND status='PENDING'`)).c;
    const transfers = (await q(`SELECT COUNT(*)::int c FROM transfer_request WHERE "propertyId"=$1 AND status='PENDING'`)).c;
    const openIssues = (await q(`SELECT COUNT(*)::int c FROM issue WHERE "propertyId"=$1 AND status NOT IN ('RESOLVED','CLOSED')`)).c;
    const tasks = await q(`SELECT COUNT(*) FILTER (WHERE status IN ('PENDING','ASSIGNED','IN_PROGRESS'))::int open, COUNT(*) FILTER (WHERE status IN ('PENDING','ASSIGNED','IN_PROGRESS') AND "dueAt" < now())::int overdue FROM housekeeping_task WHERE "propertyId"=$1`);
    const checkInsToday = await this.ds.query(`SELECT b.id, u.name, b."moveInDate" FROM booking_request b JOIN "user" u ON u.id=b."userId" WHERE b."propertyId"=$1 AND b.status='CONFIRMED' AND b."moveInDate" <= CURRENT_DATE + 1 ORDER BY b."moveInDate" LIMIT 6`, [p.id]);
    const checkOutsSoon = await this.ds.query(`SELECT s.id, u.name, s."expectedCheckout" FROM stay s JOIN "user" u ON u.id=s."residentId" WHERE s."propertyId"=$1 AND s.status IN ('ACTIVE','MOVE_OUT_REQUESTED') AND s."expectedCheckout" BETWEEN CURRENT_DATE AND CURRENT_DATE + 7 ORDER BY s."expectedCheckout" LIMIT 6`, [p.id]);
    const trend = await this.ds.query(`SELECT to_char(date_trunc('month', "verifiedAt"),'YYYY-MM') AS month, SUM("verifiedAmount")::float AS amount FROM payment WHERE "propertyId"=$1 AND status IN ('VERIFIED','PARTIALLY_ACCEPTED') AND category IN ('RENT','PREPAYMENT') AND "verifiedAt" >= date_trunc('month', now()) - interval '5 months' GROUP BY 1 ORDER BY 1`, [p.id]);
    return {
      property: { id: p.id, name: p.name, currency: p.currency },
      beds: { total, rooms, occupied, vacant: avail.filter((b) => b.state === 'AVAILABLE').length, vacantSoon: avail.filter((b) => b.state === 'VACANT_SOON').length, reserved: n('RESERVED'), outOfService: n('OUT_OF_SERVICE'), cleaning: n('CLEANING_HOLD') },
      occupancyPct: total ? Math.round((occupied / total) * 100) : 0,
      money: { expected: +expected.s, collected: +collected.s, overdue: +overdue.s, overdueCount: overdue.c, depositsHeld: +deposits.s },
      pending: { bookings: pendingBookings, payments: pendingPayments, moveOuts, transfers, issues: openIssues, tasks: tasks.open, tasksOverdue: tasks.overdue },
      upcomingDues: upcoming.map((u) => ({ ...u, balance: +u.balance })), checkIns: checkInsToday, checkOuts: checkOutsSoon, collectionsTrend: trend,
    };
  }

  async build(p: Property, type: string, q: any): Promise<Report> {
    const from = q.from || monthStart(); const to = q.to || today();
    const id = p.id;
    switch (type) {
      case 'occupancy': {
        const rows = await this.ds.query(`SELECT COALESCE(f.name,'—') AS floor, r.number AS room, b.label AS bed, b.status, COALESCE(u.name,'') AS resident, s."checkInAt"::date AS "since", s."expectedCheckout" AS "leaving"
          FROM bed b JOIN room r ON r.id=b."roomId" LEFT JOIN floor f ON f.id=r."floorId"
          LEFT JOIN stay s ON s."bedId"=b.id AND s.status IN ('CHECKED_IN','ACTIVE','MOVE_OUT_REQUESTED') LEFT JOIN "user" u ON u.id=s."residentId"
          WHERE b."propertyId"=$1 AND b.archived=false ORDER BY f.position NULLS FIRST, r.number, b.label`, [id]);
        const occ = rows.filter((r) => r.status === 'OCCUPIED').length;
        return { title: 'Occupancy & vacancy', columns: [c('floor', 'Floor'), c('room', 'Room'), c('bed', 'Bed'), c('status', 'Status'), c('resident', 'Resident'), c('since', 'Since', 'date'), c('leaving', 'Leaving', 'date')], rows, summary: { beds: rows.length, occupied: occ, occupancy: rows.length ? Math.round((occ / rows.length) * 100) + '%' : '0%' } };
      }
      case 'residents': {
        const rows = await this.ds.query(`SELECT u.name, u.phone, r.number AS room, b.label AS bed, s.status, s."checkInAt"::date AS "checkIn", s."checkOutAt"::date AS "checkOut", s.rent, s.deposit FROM stay s JOIN "user" u ON u.id=s."residentId" JOIN bed b ON b.id=s."bedId" JOIN room r ON r.id=b."roomId" WHERE s."propertyId"=$1 AND s."checkInAt"::date <= $3 AND COALESCE(s."checkOutAt"::date, '9999-12-31') >= $2 ORDER BY s."checkInAt" DESC`, [id, from, to]);
        return { title: 'Admissions & checkouts', columns: [c('name', 'Resident'), c('phone', 'Phone'), c('room', 'Room'), c('bed', 'Bed'), c('status', 'Status'), c('checkIn', 'Check-in', 'date'), c('checkOut', 'Check-out', 'date'), c('rent', 'Rent', 'money'), c('deposit', 'Deposit', 'money')], rows: rows.map(num(['rent', 'deposit'])), summary: { residents: rows.length } };
      }
      case 'bookings': {
        const rows = await this.ds.query(`SELECT b."createdAt"::date AS date, u.name, b."moveInDate", b.status, b."quotedRent", b."advanceAmount", b."advancePaid" FROM booking_request b JOIN "user" u ON u.id=b."userId" WHERE b."propertyId"=$1 AND b."createdAt"::date BETWEEN $2 AND $3 ORDER BY b."createdAt" DESC`, [id, from, to]);
        const conv = rows.filter((r) => r.status === 'CONFIRMED').length;
        return { title: 'Booking requests & conversion', columns: [c('date', 'Requested', 'date'), c('name', 'Applicant'), c('moveInDate', 'Move-in', 'date'), c('status', 'Status'), c('quotedRent', 'Rent', 'money'), c('advanceAmount', 'Advance', 'money'), c('advancePaid', 'Advance paid')], rows: rows.map(num(['quotedRent', 'advanceAmount'])), summary: { requests: rows.length, confirmed: conv, conversion: rows.length ? Math.round((conv / rows.length) * 100) + '%' : '0%' } };
      }
      case 'collections': {
        const rows = await this.ds.query(`SELECT x."verifiedAt"::date AS date, x."receiptNo" AS receipt, u.name, x.category, x.mode, x."verifiedAmount" AS amount FROM payment x JOIN "user" u ON u.id=x."payerId" WHERE x."propertyId"=$1 AND x.status IN ('VERIFIED','PARTIALLY_ACCEPTED') AND x."verifiedAt"::date BETWEEN $2 AND $3 ORDER BY x."verifiedAt" DESC`, [id, from, to]);
        const by = (cat: string) => rows.filter((r) => r.category === cat).reduce((a, r) => a + +r.amount, 0);
        return { title: 'Collections', columns: [c('date', 'Date', 'date'), c('receipt', 'Receipt'), c('name', 'Received from'), c('category', 'Type'), c('mode', 'Mode'), c('amount', 'Amount', 'money')], rows: rows.map(num(['amount'])), summary: { rentAndCharges: by('RENT'), prepayments: by('PREPAYMENT'), depositsReceived: by('SECURITY_DEPOSIT'), advancesReceived: by('BOOKING_ADVANCE') }, note: 'Security deposits and booking advances are shown for reference. They are held balances, not rent income.' };
      }
      case 'outstanding': {
        const rows = await this.ds.query(`SELECT u.name, r.number AS room, b.number AS bill, b."dueDate", (b.total - b.paid) AS balance, GREATEST(CURRENT_DATE - b."dueDate",0) AS "daysOverdue",
          CASE WHEN CURRENT_DATE <= b."dueDate" THEN 'Not due' WHEN CURRENT_DATE - b."dueDate" <= 30 THEN '1-30 days' WHEN CURRENT_DATE - b."dueDate" <= 60 THEN '31-60 days' WHEN CURRENT_DATE - b."dueDate" <= 90 THEN '61-90 days' ELSE '90+ days' END AS ageing
          FROM bill b JOIN stay s ON s.id=b."stayId" JOIN "user" u ON u.id=s."residentId" JOIN bed d ON d.id=s."bedId" JOIN room r ON r.id=d."roomId"
          WHERE b."propertyId"=$1 AND b.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND b.total > b.paid ORDER BY b."dueDate"`, [id]);
        const sum: any = {}; for (const r of rows) sum[r.ageing] = Math.round(((sum[r.ageing] || 0) + +r.balance) * 100) / 100;
        return { title: 'Outstanding & ageing', columns: [c('name', 'Resident'), c('room', 'Room'), c('bill', 'Bill'), c('dueDate', 'Due', 'date'), c('balance', 'Balance', 'money'), c('daysOverdue', 'Days overdue', 'number'), c('ageing', 'Ageing')], rows: rows.map(num(['balance'])), summary: { total: Math.round(rows.reduce((a, r) => a + +r.balance, 0) * 100) / 100, ...sum } };
      }
      case 'deposits': {
        const rows = await this.ds.query(`SELECT l."createdAt"::date AS date, u.name, l.bucket, l.kind, l.amount, l.reason FROM ledger_entry l LEFT JOIN "user" u ON u.id=l."userId" WHERE l."propertyId"=$1 AND l."createdAt"::date BETWEEN $2 AND $3 ORDER BY l."createdAt" DESC`, [id, from, to]);
        const held = await this.ds.query(`SELECT bucket, COALESCE(SUM(amount),0) s FROM ledger_entry WHERE "propertyId"=$1 GROUP BY bucket`, [id]);
        return { title: 'Deposits & advances', columns: [c('date', 'Date', 'date'), c('name', 'Resident'), c('bucket', 'Balance'), c('kind', 'Entry'), c('amount', 'Amount', 'money'), c('reason', 'Note')], rows: rows.map(num(['amount'])), summary: Object.fromEntries(held.map((h) => ['held_' + h.bucket, +h.s])) };
      }
      case 'income-expense': {
        const inc = await this.ds.query(`SELECT COALESCE(SUM("verifiedAmount"),0) s FROM payment WHERE "propertyId"=$1 AND status IN ('VERIFIED','PARTIALLY_ACCEPTED') AND category IN ('RENT','PREPAYMENT') AND "verifiedAt"::date BETWEEN $2 AND $3`, [id, from, to]);
        const exp = await this.ds.query(`SELECT category, COALESCE(SUM(amount),0) AS amount FROM expense WHERE "propertyId"=$1 AND date BETWEEN $2 AND $3 GROUP BY category ORDER BY 2 DESC`, [id, from, to]);
        const dep = await this.ds.query(`SELECT COALESCE(SUM(amount),0) s FROM ledger_entry WHERE "propertyId"=$1 AND bucket='SECURITY_DEPOSIT'`, [id]);
        const receivables = await this.ds.query(`SELECT COALESCE(SUM(total-paid),0) s FROM bill WHERE "propertyId"=$1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE')`, [id]);
        const totalExp = exp.reduce((a, r) => a + +r.amount, 0);
        return { title: 'Income & expense summary', columns: [c('category', 'Expense category'), c('amount', 'Amount', 'money')], rows: exp.map(num(['amount'])), summary: { grossCollections: +inc[0].s, totalExpenses: totalExp, netOperating: Math.round((+inc[0].s - totalExp) * 100) / 100, outstandingReceivables: +receivables[0].s, refundableDepositsHeld: +dep[0].s }, note: 'Operational summary only — not a statutory accounting or tax statement. Refundable deposits are excluded from income.' };
      }
      case 'utilities': {
        const rows = await this.ds.query(`SELECT b.number AS bill, u.name, b."periodStart", b."periodEnd", i.description, i.amount, b.snapshot->>'method' AS method, b.snapshot->>'formula' AS formula FROM bill_item i JOIN bill b ON b.id=i."billId" JOIN stay s ON s.id=b."stayId" JOIN "user" u ON u.id=s."residentId" WHERE b."propertyId"=$1 AND i.category IN ('ELECTRICITY','WATER') AND b.status<>'CANCELLED' AND b."periodStart" >= $2 AND b."periodEnd" <= $3 ORDER BY b."periodStart" DESC`, [id, from, to]);
        return { title: 'Utility allocation detail', columns: [c('bill', 'Bill'), c('name', 'Resident'), c('periodStart', 'From', 'date'), c('periodEnd', 'To', 'date'), c('description', 'Charge'), c('amount', 'Amount', 'money'), c('method', 'Method'), c('formula', 'Formula')], rows: rows.map(num(['amount'])) };
      }
      case 'maintenance': {
        const rows = await this.ds.query(`SELECT i."createdAt"::date AS raised, i.category, i.title, i.urgency, i.status, i."resolvedAt"::date AS resolved, EXTRACT(EPOCH FROM (COALESCE(i."resolvedAt", now()) - i."createdAt"))/3600 AS hours FROM issue i WHERE i."propertyId"=$1 AND i."createdAt"::date BETWEEN $2 AND $3 ORDER BY i."createdAt" DESC`, [id, from, to]);
        const hk = await this.ds.query(`SELECT COUNT(*) FILTER (WHERE status='COMPLETED')::int done, COUNT(*)::int total FROM housekeeping_task WHERE "propertyId"=$1 AND "dueAt"::date BETWEEN $2 AND $3`, [id, from, to]);
        return { title: 'Maintenance & housekeeping', columns: [c('raised', 'Raised', 'date'), c('category', 'Category'), c('title', 'Issue'), c('urgency', 'Urgency'), c('status', 'Status'), c('resolved', 'Resolved', 'date'), c('hours', 'Hours open', 'number')], rows: rows.map((r) => ({ ...r, hours: Math.round(+r.hours) })), summary: { issues: rows.length, resolved: rows.filter((r) => ['RESOLVED', 'CLOSED'].includes(r.status)).length, housekeepingCompleted: `${hk[0].done}/${hk[0].total}` } };
      }
      default: throw new BadRequestException({ code: 'UNKNOWN_REPORT', message: 'Unknown report type.' });
    }
  }

  async export(p: Property, type: string, q: any, format: 'csv' | 'xlsx', actor: User) {
    const r = await this.build(p, type, q);
    await this.audit.log(actor, 'EXPORT_REPORT', 'Report', type, { propertyId: p.id, summary: { filters: q, format, rows: r.rows.length } });
    if (format === 'csv') {
      const rows = r.rows.map((row) => Object.fromEntries(r.columns.map((col) => [col.label, row[col.key]])));
      return { body: Buffer.from(rows.length ? csv(rows) : r.columns.map((c) => c.label).join(',')), mime: 'text/csv', ext: 'csv' };
    }
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(r.title.slice(0, 30));
    ws.columns = r.columns.map((col) => ({ header: col.label, key: col.key, width: Math.max(14, col.label.length + 4) }));
    ws.getRow(1).font = { bold: true };
    r.rows.forEach((row) => ws.addRow(row));
    r.columns.forEach((col, i) => { if (col.type === 'money') ws.getColumn(i + 1).numFmt = '#,##0.00'; });
    return { body: Buffer.from(await wb.xlsx.writeBuffer()), mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  }

  /** Complete property data export for the owner (SRS 15.2). */
  async fullExport(p: Property, actor: User) {
    const t = async (sql: string) => this.ds.query(sql, [p.id]);
    const data = {
      exportedAt: new Date().toISOString(), property: { ...p, receiptSeq: undefined, billSeq: undefined },
      floors: await t(`SELECT * FROM floor WHERE "propertyId"=$1`), rooms: await t(`SELECT * FROM room WHERE "propertyId"=$1`), beds: await t(`SELECT * FROM bed WHERE "propertyId"=$1`),
      residents: await t(`SELECT s.*, u.name, u.email, u.phone FROM stay s JOIN "user" u ON u.id=s."residentId" WHERE s."propertyId"=$1`),
      bedAllocations: await t(`SELECT a.* FROM bed_allocation a JOIN bed b ON b.id=a."bedId" WHERE b."propertyId"=$1`),
      bookings: await t(`SELECT * FROM booking_request WHERE "propertyId"=$1`),
      bills: await t(`SELECT * FROM bill WHERE "propertyId"=$1`), billItems: await t(`SELECT i.* FROM bill_item i JOIN bill b ON b.id=i."billId" WHERE b."propertyId"=$1`),
      payments: await t(`SELECT * FROM payment WHERE "propertyId"=$1`), paymentAllocations: await t(`SELECT a.* FROM payment_allocation a JOIN payment p ON p.id=a."paymentId" WHERE p."propertyId"=$1`),
      ledger: await t(`SELECT * FROM ledger_entry WHERE "propertyId"=$1`), expenses: await t(`SELECT * FROM expense WHERE "propertyId"=$1`),
      issues: await t(`SELECT * FROM issue WHERE "propertyId"=$1`), housekeeping: await t(`SELECT * FROM housekeeping_task WHERE "propertyId"=$1`), notices: await t(`SELECT * FROM notice WHERE "propertyId"=$1`),
    };
    await this.audit.log(actor, 'EXPORT_FULL_PROPERTY_DATA', 'Property', p.id, { propertyId: p.id });
    return data;
  }
}
const c = (key: string, label: string, type: any = 'text') => ({ key, label, type });
const num = (keys: string[]) => (row: any) => { const o = { ...row }; for (const k of keys) if (o[k] != null) o[k] = +o[k]; return o; };
