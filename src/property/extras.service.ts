import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { AuditService, NotifyService } from '../common/services';
import { OPEN_STAY } from '../common/constants';
import { bedAvailability } from '../common/vacancy';
import { agreementHash, today } from '../common/util';
import { FileRecord, Floor, Property, Room, Stay, User, WaitlistEntry } from '../entities';
import { BillingService } from './billing.service';
import { InventoryService } from './inventory.service';
import { StaysService } from './stays.service';

const pad = (n: number) => String(n).padStart(2, '0');

/** Minimal RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur.trim()); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur.trim()); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur.trim()); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

@Injectable()
export class ExtrasService {
  constructor(private ds: DataSource, private billing: BillingService, private inv: InventoryService, private stays: StaysService, private notify: NotifyService, private audit: AuditService) {}

  // ================= Scheduled: automatic monthly bills =================
  async autoBills() {
    const t = today(); const month = t.slice(0, 7); const day = +t.slice(8, 10);
    const props: Property[] = await this.ds.getRepository(Property).createQueryBuilder('p')
      .where(`p."autoBillEnabled" = true AND p.status = 'ACTIVE' AND p."autoBillDay" <= :d AND (p."lastAutoBillMonth" IS NULL OR p."lastAutoBillMonth" <> :m)`, { d: day, m: month }).getMany();
    let made = 0;
    for (const p of props) {
      const owner = await this.ds.getRepository(User).findOne({ where: { id: p.ownerId } });
      if (!owner) continue;
      const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
      const dto: any = { periodStart: `${month}-01`, periodEnd: `${month}-${pad(last)}`, dueDate: `${month}-${pad(Math.min(p.dueDay, 28))}`, includeRent: true, preview: false };
      let summary = 'no eligible residents';
      try { const r: any = await this.billing.generate(p, dto, owner); made += r.created; summary = `${r.created} bill(s) created${r.skipped ? `, ${r.skipped} skipped (already billed)` : ''}`; }
      catch (e: any) { if (e?.response?.code !== 'NO_RESIDENTS') { summary = `failed: ${e?.response?.message || e?.message}`; await this.notify.to(owner.id, 'Automatic bills failed', `${p.name}: ${summary}`, '/bills'); continue; } }
      await this.ds.getRepository(Property).update(p.id, { lastAutoBillMonth: month });
      await this.notify.to(owner.id, 'Monthly rent bills generated', `${p.name} · ${month}: ${summary}. Add electricity or one-time charges from Bills if needed.`, '/bills');
      await this.audit.log(null, 'AUTO_BILLS_RUN', 'Bill', undefined, { propertyId: p.id, summary: { month, result: summary } });
    }
    return made;
  }

  // ================= Scheduled: payment reminders =================
  async reminders() {
    const t = today();
    const dueSoon = await this.ds.query(
      `SELECT b.id, b.number, b."dueDate", b.total - b.paid AS bal, s."residentId", p.currency FROM bill b
         JOIN property p ON p.id = b."propertyId" JOIN stay s ON s.id = b."stayId"
        WHERE p."reminderEnabled" AND b.status IN ('ISSUED','PARTIALLY_PAID') AND b.total > b.paid
          AND b."dueDate" >= $1::date AND b."dueDate" <= ($1::date + p."reminderDaysBefore")
          AND NOT EXISTS (SELECT 1 FROM reminder_log r WHERE r."billId" = b.id AND r.kind = 'DUE_SOON')`, [t]);
    const overdue = await this.ds.query(
      `SELECT b.id, b.number, b."dueDate", b.total - b.paid AS bal, s."residentId", p.currency FROM bill b
         JOIN property p ON p.id = b."propertyId" JOIN stay s ON s.id = b."stayId"
        WHERE p."reminderEnabled" AND b.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND b.total > b.paid AND b."dueDate" < $1::date
          AND (SELECT COUNT(*) FROM reminder_log r WHERE r."billId" = b.id AND r.kind = 'OVERDUE') < 8
          AND NOT EXISTS (SELECT 1 FROM reminder_log r WHERE r."billId" = b.id AND r.kind = 'OVERDUE' AND r."createdAt" > now() - interval '7 days')`, [t]);
    for (const b of dueSoon) await this.remind(b, 'DUE_SOON', 'Payment due soon', `Bill ${b.number}: ${b.currency} ${(+b.bal).toFixed(2)} is due on ${String(b.dueDate).slice(0, 10)}.`);
    for (const b of overdue) await this.remind(b, 'OVERDUE', 'Payment overdue', `Bill ${b.number}: ${b.currency} ${(+b.bal).toFixed(2)} was due on ${String(b.dueDate).slice(0, 10)}. Please pay and submit your payment proof.`);
    return { dueSoon: dueSoon.length, overdue: overdue.length };
  }
  private async remind(b: any, kind: string, title: string, body: string) {
    await this.ds.transaction(async (em) => {
      await em.query(`INSERT INTO reminder_log ("billId", kind) VALUES ($1,$2)`, [b.id, kind]);
      await this.notify.to(b.residentId, title, body, `/bills/${b.id}`, em);
    });
  }

  // ================= Waitlist =================
  async joinWaitlist(user: User, dto: { propertyId: string; phone: string; sharing?: number; note?: string }) {
    const p = await this.ds.getRepository(Property).findOne({ where: { id: dto.propertyId, status: 'ACTIVE', listed: true } });
    if (!p) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Property not found.' });
    const repo = this.ds.getRepository(WaitlistEntry);
    if (await repo.findOne({ where: { propertyId: p.id, userId: user.id, status: 'ACTIVE' } })) throw new ConflictException({ code: 'ALREADY_WAITLISTED', message: 'You are already on this waitlist.' });
    const free = (await bedAvailability(this.ds.manager, p.id, today())).some((b) => b.state === 'AVAILABLE');
    if (free) throw new BadRequestException({ code: 'BEDS_AVAILABLE', message: 'Beds are available right now. Please request a booking instead.' });
    const e = await repo.save(repo.create({ propertyId: p.id, userId: user.id, phone: dto.phone, sharing: dto.sharing ?? null, note: dto.note ?? null }));
    await this.notify.to(p.ownerId, 'New waitlist sign-up', `${user.name} wants a bed at ${p.name}${dto.sharing ? ` (${dto.sharing}-sharing)` : ''}.`, '/bookings');
    return e;
  }
  myWaitlist(user: User) {
    return this.ds.query(`SELECT w.*, p.name AS "propertyName", p.city FROM waitlist_entry w JOIN property p ON p.id = w."propertyId" WHERE w."userId" = $1 ORDER BY w."createdAt" DESC`, [user.id]);
  }
  async leaveWaitlist(user: User, id: string) {
    const r = await this.ds.getRepository(WaitlistEntry).update({ id, userId: user.id, status: In(['ACTIVE', 'NOTIFIED']) }, { status: 'CANCELLED' });
    if (!r.affected) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Waitlist entry not found.' });
    return { ok: true };
  }
  propertyWaitlist(p: Property) {
    return this.ds.query(`SELECT w.id, w.phone, w.sharing, w.note, w.status, w."createdAt", w."notifiedAt", u.name, u.email FROM waitlist_entry w JOIN "user" u ON u.id = w."userId" WHERE w."propertyId" = $1 AND w.status <> 'CANCELLED' ORDER BY w."createdAt"`, [p.id]);
  }
  /** Scheduled: tell waitlisted prospects (oldest first) when a matching bed is free. */
  async notifyWaitlist() {
    const rows: WaitlistEntry[] = await this.ds.getRepository(WaitlistEntry).find({ where: { status: 'ACTIVE' }, order: { createdAt: 'ASC' } });
    const byProp = new Map<string, WaitlistEntry[]>();
    rows.forEach((r) => byProp.set(r.propertyId, [...(byProp.get(r.propertyId) || []), r]));
    let sent = 0;
    for (const [pid, list] of byProp) {
      const free = (await bedAvailability(this.ds.manager, pid, today())).filter((b) => b.state === 'AVAILABLE');
      if (!free.length) continue;
      const p = await this.ds.getRepository(Property).findOne({ where: { id: pid } });
      if (!p || p.status !== 'ACTIVE' || !p.listed) continue;
      let left = free.length;
      for (const w of list) {
        if (left <= 0) break;
        if (w.sharing && !free.some((b) => b.capacity === w.sharing)) continue;
        await this.ds.getRepository(WaitlistEntry).update(w.id, { status: 'NOTIFIED', notifiedAt: new Date() });
        await this.notify.to(w.userId, 'A bed is now available', `${p.name} has a free bed. Request your booking now before it is taken.`, `/property/${pid}`);
        left--; sent++;
      }
    }
    return sent;
  }

  // ================= Agreement / resident self-service =================
  private async stayOf(user: User): Promise<Stay> {
    const s = await this.ds.getRepository(Stay).createQueryBuilder('s').where('s.residentId = :u AND s.status IN (:...st)', { u: user.id, st: OPEN_STAY }).getOne();
    if (!s) throw new NotFoundException({ code: 'NO_ACTIVE_STAY', message: 'You do not have an active stay.' });
    return s;
  }
  async myAgreement(user: User) {
    const s = await this.stayOf(user);
    const p = await this.ds.getRepository(Property).findOneOrFail({ where: { id: s.propertyId } });
    const hash = agreementHash(p.agreementText);
    return { text: p.agreementText, required: p.agreementRequired, hasAgreement: !!p.agreementText, accepted: !!s.agreementAcceptedAt && s.agreementHash === hash, acceptedAt: s.agreementAcceptedAt, outdated: !!s.agreementAcceptedAt && s.agreementHash !== hash };
  }
  async acceptAgreement(user: User) {
    const s = await this.stayOf(user);
    const p = await this.ds.getRepository(Property).findOneOrFail({ where: { id: s.propertyId } });
    if (!p.agreementText) throw new BadRequestException({ code: 'NO_AGREEMENT', message: 'This property has no agreement to accept.' });
    s.agreementAcceptedAt = new Date(); s.agreementHash = agreementHash(p.agreementText);
    await this.ds.getRepository(Stay).save(s);
    await this.audit.log(user, 'AGREEMENT_ACCEPTED', 'Stay', s.id, { propertyId: p.id, summary: { version: s.agreementHash } });
    await this.notify.to(p.ownerId, 'Agreement accepted', `${user.name} accepted the house rules and agreement.`, '/residents');
    return this.myAgreement(user);
  }
  async updateMyDetails(user: User, dto: { emergencyName?: string; emergencyPhone?: string; idProofType?: string; idProofNo?: string; idFileId?: string }) {
    const s = await this.stayOf(user);
    if (dto.idFileId) {
      const f = await this.ds.getRepository(FileRecord).findOne({ where: { id: dto.idFileId, uploaderId: user.id } });
      if (!f || f.purpose !== 'DOCUMENT') throw new BadRequestException({ code: 'BAD_FILE', message: 'Upload your ID as a document first.' });
    }
    if (dto.idFileId) await this.ds.getRepository(FileRecord).update(dto.idFileId, { propertyId: s.propertyId });
    for (const k of ['emergencyName', 'emergencyPhone', 'idProofType', 'idProofNo', 'idFileId'] as const) if (dto[k] !== undefined) (s as any)[k] = dto[k] || null;
    await this.ds.getRepository(Stay).save(s);
    return { emergencyName: s.emergencyName, emergencyPhone: s.emergencyPhone, idProofType: s.idProofType, idProofNo: s.idProofNo, idFileId: s.idFileId };
  }
  async myDetails(user: User) {
    const s = await this.stayOf(user);
    return { emergencyName: s.emergencyName, emergencyPhone: s.emergencyPhone, idProofType: s.idProofType, idProofNo: s.idProofNo, idFileId: s.idFileId };
  }

  // ================= Owner portfolio =================
  async portfolio(owner: User) {
    const rows = await this.ds.query(`SELECT id, name, city, currency, status FROM property WHERE "ownerId" = $1 ORDER BY "createdAt"`, [owner.id]);
    const out = [];
    for (const p of rows) {
      const [b] = await this.ds.query(`SELECT COUNT(*)::int total, COUNT(*) FILTER (WHERE status='OCCUPIED')::int occupied FROM bed WHERE "propertyId"=$1 AND archived=false`, [p.id]);
      const [m] = await this.ds.query(`SELECT COALESCE(SUM("verifiedAmount"),0)::float collected FROM payment WHERE "propertyId"=$1 AND status IN ('VERIFIED','PARTIALLY_ACCEPTED') AND "verifiedAt" >= date_trunc('month', now())`, [p.id]);
      const [o] = await this.ds.query(`SELECT COALESCE(SUM(total-paid),0)::float overdue, COUNT(*)::int "overdueCount" FROM bill WHERE "propertyId"=$1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND "dueDate" < CURRENT_DATE`, [p.id]);
      const [k] = await this.ds.query(`SELECT (SELECT COUNT(*) FROM booking_request WHERE "propertyId"=$1 AND status='PENDING')::int bookings, (SELECT COUNT(*) FROM payment WHERE "propertyId"=$1 AND status='PENDING_VERIFICATION')::int payments, (SELECT COUNT(*) FROM issue WHERE "propertyId"=$1 AND status NOT IN ('RESOLVED','CLOSED'))::int issues`, [p.id]);
      out.push({ ...p, beds: b.total, occupied: b.occupied, occupancyPct: b.total ? Math.round((b.occupied / b.total) * 100) : 0, collectedThisMonth: m.collected, overdue: o.overdue, overdueCount: o.overdueCount, pending: k });
    }
    const sum = (f: (x: any) => number) => out.reduce((a, x) => a + f(x), 0);
    const beds = sum((x) => x.beds), occ = sum((x) => x.occupied);
    return { totals: { properties: out.length, beds, occupied: occ, occupancyPct: beds ? Math.round((occ / beds) * 100) : 0, collectedThisMonth: sum((x) => x.collectedThisMonth), overdue: sum((x) => x.overdue), pending: sum((x) => x.pending.bookings + x.pending.payments + x.pending.issues) }, properties: out };
  }

  // ================= Bulk CSV import =================
  static ROOM_TEMPLATE = 'room,floor,type,beds,rent\n101,Ground,SHARED,3,6500\n102,Ground,SINGLE,1,9000\n';
  static RESIDENT_TEMPLATE = 'name,email,phone,room,bed,rent,deposit,checkin_date,emergency_name,emergency_phone\nAsha Rao,asha@example.com,9876543210,101,A,6500,6500,2026-11-01,Meena Rao,9123456780\n';
  private table(text: string, required: string[]) {
    const rows = parseCsv(text || '');
    if (rows.length < 2) throw new BadRequestException({ code: 'EMPTY_CSV', message: 'The file needs a header row and at least one data row.' });
    if (rows.length > 501) throw new BadRequestException({ code: 'TOO_MANY_ROWS', message: 'Import at most 500 rows at a time.' });
    const head = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
    const miss = required.filter((r) => !head.includes(r));
    if (miss.length) throw new BadRequestException({ code: 'BAD_HEADER', message: `Missing column(s): ${miss.join(', ')}. Download the template for the exact format.` });
    return rows.slice(1).map((r, i) => ({ line: i + 2, v: Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])) as Record<string, string> }));
  }
  async importRooms(p: Property, text: string, dryRun: boolean, actor: User) {
    const data = this.table(text, ['room', 'beds', 'rent']);
    const floors = new Map((await this.ds.getRepository(Floor).find({ where: { propertyId: p.id } })).map((f) => [f.name.toLowerCase(), f.id]));
    const seen = new Set((await this.ds.getRepository(Room).find({ where: { propertyId: p.id } })).map((r) => r.number));
    const results: any[] = []; let created = 0;
    for (const { line, v } of data) {
      const beds = +v.beds, rent = +v.rent; const type = (v.type || (beds === 1 ? 'SINGLE' : 'SHARED')).toUpperCase();
      let err = '';
      if (!v.room) err = 'Room number is required.';
      else if (seen.has(v.room)) err = `Room ${v.room} already exists${dryRun ? '' : ' or is repeated in the file'}.`;
      else if (!Number.isInteger(beds) || beds < 1 || beds > 30) err = 'Beds must be a whole number from 1 to 30.';
      else if (!(rent >= 0) || v.rent === '') err = 'Rent must be a number.';
      else if (!['SINGLE', 'SHARED', 'DORM'].includes(type)) err = 'Type must be SINGLE, SHARED or DORM.';
      if (err) { results.push({ line, ok: false, error: err }); continue; }
      seen.add(v.room);
      if (!dryRun) {
        let floorId: string | undefined;
        if (v.floor) { floorId = floors.get(v.floor.toLowerCase()); if (!floorId) { floorId = (await this.inv.createFloor(p, { name: v.floor } as any)).id; floors.set(v.floor.toLowerCase(), floorId); } }
        await this.inv.createRoom(p, { floorId, number: v.room, type, capacity: beds, rent } as any, actor); created++;
      }
      results.push({ line, ok: true });
    }
    return { dryRun, total: results.length, valid: results.filter((r) => r.ok).length, created, rows: results };
  }
  async importResidents(p: Property, text: string, dryRun: boolean, actor: User) {
    const data = this.table(text, ['name', 'email', 'room', 'bed', 'rent']);
    const avail = await bedAvailability(this.ds.manager, p.id, today());
    const used = new Set<string>(); const emails = new Set<string>();
    const results: any[] = []; let created = 0;
    for (const { line, v } of data) {
      const bed = avail.find((b) => b.roomNumber === v.room && b.label.toLowerCase() === v.bed.toLowerCase());
      const rent = +v.rent, deposit = v.deposit === '' ? 0 : +v.deposit; const date = v.checkin_date || today();
      let err = '';
      if (v.name.length < 2) err = 'Name is required.';
      else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) err = 'Email is not valid.';
      else if (emails.has(v.email.toLowerCase())) err = 'Email is repeated in the file.';
      else if (!bed) err = `Room ${v.room} bed ${v.bed} not found.`;
      else if (bed.state !== 'AVAILABLE' || used.has(bed.id)) err = `Bed ${v.room}-${v.bed} is not available.`;
      else if (!(rent >= 0) || v.rent === '') err = 'Rent must be a number.';
      else if (!(deposit >= 0)) err = 'Deposit must be a number.';
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today()) err = 'Check-in date must be YYYY-MM-DD and not in the future.';
      else if (v.phone && !/^[0-9+\-\s]{8,15}$/.test(v.phone)) err = 'Phone number is not valid.';
      if (err) { results.push({ line, ok: false, error: err }); continue; }
      used.add(bed.id); emails.add(v.email.toLowerCase());
      if (!dryRun) {
        try {
          await this.stays.checkIn(p, { name: v.name, email: v.email, phone: v.phone || undefined, bedId: bed.id, rent, deposit, checkInDate: date, emergencyName: v.emergency_name || undefined, emergencyPhone: v.emergency_phone || undefined } as any, actor);
          created++;
        } catch (e: any) { results.push({ line, ok: false, error: e?.response?.message || e?.message || 'Could not check in.' }); continue; }
      }
      results.push({ line, ok: true });
    }
    return { dryRun, total: results.length, valid: results.filter((r) => r.ok).length, created, rows: results };
  }
}
