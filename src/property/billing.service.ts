import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, timingSafeEqual } from 'crypto';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Bill, BillItem, BookingRequest, Expense, LedgerEntry, Payment, PaymentAllocation, Property, Stay, User } from '../entities';
import { AuditService, NotifyService } from '../common/services';
import { OPEN_STAY } from '../common/constants';
import { fromMinor, round2, splitMinor, toMinor } from '../common/money';
import { addDays, assertDate, csv, daysBetween, pageOf, paged, today } from '../common/util';
import * as D from './dto';

const BUCKET_OF: Record<string, string> = { SECURITY_DEPOSIT: 'SECURITY_DEPOSIT', BOOKING_ADVANCE: 'BOOKING_ADVANCE', PREPAYMENT: 'PREPAYMENT' };
const LEDGER_KIND: Record<string, string> = { SECURITY_DEPOSIT: 'DEPOSIT_RECEIPT', BOOKING_ADVANCE: 'ADVANCE_RECEIPT', PREPAYMENT: 'PREPAYMENT_RECEIPT' };

/** Next sequence number, atomically (row lock via UPDATE ... RETURNING). */
export async function nextSeq(em: EntityManager, propertyId: string, col: 'billSeq' | 'receiptSeq'): Promise<number> {
  const r = await em.query(`UPDATE property SET "${col}" = "${col}" + 1 WHERE id = $1 RETURNING "${col}" AS n`, [propertyId]);
  const row = Array.isArray(r[0]) ? r[0][0] : r[0]; // UPDATE ... RETURNING comes back as [rows, count] on pg
  return row.n;
}

/** Bucket balance for a resident (stay-linked entries plus pre-stay booking advances for the same user). */
export async function ledgerBalance(em: EntityManager, propertyId: string, stay: Pick<Stay, 'id' | 'residentId'>, bucket?: string): Promise<number> {
  const r = await em.query(
    `SELECT COALESCE(SUM(amount),0) AS s FROM ledger_entry WHERE "propertyId" = $1 AND ("stayId" = $2 OR ("stayId" IS NULL AND "userId" = $3)) ${bucket ? 'AND bucket = $4' : ''}`,
    bucket ? [propertyId, stay.id, stay.residentId, bucket] : [propertyId, stay.id, stay.residentId]);
  return toMinor(r[0].s) / 100;
}

export async function recomputeBill(em: EntityManager, billId: string) {
  const bill = await em.findOneOrFail(Bill, { where: { id: billId } });
  if (bill.status === 'CANCELLED') return bill;
  const items = await em.find(BillItem, { where: { billId } });
  const total = fromMinor(items.reduce((s, i) => s + toMinor(i.amount), 0));
  const alloc = await em.query(`SELECT COALESCE(SUM(amount),0) s FROM payment_allocation WHERE "billId" = $1`, [billId]);
  const credit = await em.query(`SELECT COALESCE(-SUM(amount),0) s FROM ledger_entry WHERE kind = 'APPLIED_TO_BILL' AND "refId" = $1`, [billId]);
  bill.total = total; bill.paid = fromMinor(toMinor(alloc[0].s) + toMinor(credit[0].s));
  if (bill.paid >= bill.total && bill.total >= 0) bill.status = 'PAID';
  else if (bill.paid > 0) bill.status = 'PARTIALLY_PAID';
  else bill.status = 'ISSUED';
  if (bill.status !== 'PAID' && bill.dueDate < today()) bill.status = 'OVERDUE';
  return em.save(bill);
}

@Injectable()
export class BillingService {
  constructor(
    private ds: DataSource, private audit: AuditService, private notify: NotifyService,
    @InjectRepository(Bill) private bills: Repository<Bill>,
    @InjectRepository(BillItem) private items: Repository<BillItem>,
    @InjectRepository(Payment) private payments: Repository<Payment>,
    @InjectRepository(Stay) private stays: Repository<Stay>,
    @InjectRepository(Expense) private expenses: Repository<Expense>,
    @InjectRepository(LedgerEntry) private ledger: Repository<LedgerEntry>,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  // ====================== Bills ======================
  private async openStays(propertyId: string, ids?: string[]) {
    const qb = this.stays.createQueryBuilder('s').where('s.propertyId = :p AND s.status IN (:...st)', { p: propertyId, st: OPEN_STAY });
    if (ids?.length) qb.andWhere('s.id IN (:...ids)', { ids });
    return qb.getMany();
  }
  private occupiedDays(stay: Stay, start: string, end: string): number {
    const from = stay.checkInAt.toISOString().slice(0, 10) > start ? stay.checkInAt.toISOString().slice(0, 10) : start;
    const stayEnd = stay.checkOutAt ? stay.checkOutAt.toISOString().slice(0, 10) : null;
    const to = stayEnd && stayEnd < end ? stayEnd : end;
    return Math.max(0, daysBetween(from, to) + 1);
  }

  async generate(p: Property, dto: D.GenerateBillsDto, actor: User) {
    assertDate(dto.periodStart); assertDate(dto.periodEnd); assertDate(dto.dueDate);
    if (dto.periodEnd < dto.periodStart) throw new BadRequestException({ code: 'BAD_PERIOD', message: 'Period end must be after the start.' });
    if (daysBetween(dto.periodStart, dto.periodEnd) > 92) throw new BadRequestException({ code: 'BAD_PERIOD', message: 'A billing period can be at most 3 months.' });
    const periodDays = daysBetween(dto.periodStart, dto.periodEnd) + 1;
    const selected = await this.openStays(p.id, dto.stayIds);
    if (!selected.length) throw new BadRequestException({ code: 'NO_RESIDENTS', message: 'No eligible residents found for billing.' });
    const allStays = await this.openStays(p.id);
    const residents = await this.users.findByIds(selected.map((s) => s.residentId));
    const bedInfo = await this.ds.query(`SELECT b.id, b.label, r.number FROM bed b JOIN room r ON r.id=b."roomId" WHERE b."propertyId" = $1`, [p.id]);
    const includeRent = dto.includeRent !== false;

    // --- utility allocation (SRS 13.2): formula + inputs are shown in the preview and snapshotted ---
    const util = dto.utility && (dto.utility.totalAmount || dto.utility.readings || dto.utility.manual) ? dto.utility : null;
    const method = util?.method || p.utilityMethod;
    const utilShare = new Map<string, number>();
    let formula = '';
    const inputs: any = {};
    if (util) {
      const total = toMinor(util.totalAmount || 0);
      const days = (s: Stay) => this.occupiedDays(s, dto.periodStart, dto.periodEnd);
      const eligible = selected.filter((s) => days(s) > 0);
      if (method === 'EQUAL_PER_RESIDENT') {
        const parts = splitMinor(total, eligible.length || 1);
        eligible.forEach((s, i) => utilShare.set(s.id, parts[i]));
        formula = `Total ${fromMinor(total)} ÷ ${eligible.length} eligible residents`; Object.assign(inputs, { total: fromMinor(total), residents: eligible.length });
      } else if (method === 'PER_OCCUPIED_BED') {
        const beds = allStays.filter((s) => days(s) > 0).length || 1;
        eligible.forEach((s) => utilShare.set(s.id, Math.round(total / beds)));
        formula = `Total ${fromMinor(total)} ÷ ${beds} occupied beds`; Object.assign(inputs, { total: fromMinor(total), occupiedBeds: beds });
      } else if (method === 'OCCUPANT_DAYS') {
        const everyone = allStays.filter((s) => days(s) > 0);
        const sumDays = everyone.reduce((a, s) => a + days(s), 0) || 1;
        // largest-remainder so the shares add up exactly
        const raw = everyone.map((s) => ({ s, exact: (total * days(s)) / sumDays }));
        const floors = raw.map((r) => Math.floor(r.exact)); let rem = total - floors.reduce((a, b) => a + b, 0);
        raw.map((r, i) => ({ i, f: r.exact - floors[i] })).sort((a, b) => b.f - a.f).forEach((x) => { if (rem-- > 0) floors[x.i]++; });
        raw.forEach((r, i) => { if (selected.some((x) => x.id === r.s.id)) utilShare.set(r.s.id, floors[i]); });
        formula = `Total ${fromMinor(total)} × (resident days ÷ ${sumDays} total occupant-days)`; Object.assign(inputs, { total: fromMinor(total), totalOccupantDays: sumDays, days: Object.fromEntries(everyone.map((s) => [s.id, days(s)])) });
      } else if (method === 'SUB_METER') {
        if (util.ratePerUnit == null) throw new BadRequestException({ code: 'RATE_REQUIRED', message: 'Enter the rate per unit for sub-meter billing.' });
        for (const s of selected) { const u = util.readings?.[s.id]; if (u != null) utilShare.set(s.id, toMinor(u * util.ratePerUnit)); }
        formula = `Units used × ${util.ratePerUnit} per unit`; Object.assign(inputs, { ratePerUnit: util.ratePerUnit, readings: util.readings });
      } else if (method === 'MANUAL') {
        for (const s of selected) { const a = util.manual?.[s.id]; if (a != null) utilShare.set(s.id, toMinor(a)); }
        formula = 'Manually entered by authorized user'; Object.assign(inputs, { manual: util.manual });
      }
    }

    const out: any[] = [];
    for (const stay of selected) {
      const resident = residents.find((r) => r.id === stay.residentId);
      const bed = bedInfo.find((b) => b.id === stay.bedId);
      const warnings: string[] = [];
      const items: { category: string; description: string; quantity: number; rate: number; amount: number }[] = [];
      const days = this.occupiedDays(stay, dto.periodStart, dto.periodEnd);
      if (includeRent && days > 0) {
        const dup = await this.ds.query(
          `SELECT b.number FROM bill b JOIN bill_item i ON i."billId" = b.id WHERE b."stayId" = $1 AND b.status <> 'CANCELLED' AND i.category = 'RENT'
             AND b."periodStart" <= $3::date AND b."periodEnd" >= $2::date LIMIT 1`, [stay.id, dto.periodStart, dto.periodEnd]);
        if (dup.length) warnings.push(`Rent already billed for this period (${dup[0].number}) — skipped`);
        else if (stay.billingFrequency === 'DAILY') items.push({ category: 'RENT', description: `Rent (${days} days)`, quantity: days, rate: stay.rent, amount: round2(stay.rent * days) });
        else if (stay.billingFrequency === 'WEEKLY') items.push({ category: 'RENT', description: `Rent (${days} days @ weekly rate)`, quantity: 1, rate: round2((stay.rent * days) / 7), amount: round2((stay.rent * days) / 7) });
        else { const amt = days >= periodDays ? stay.rent : round2((stay.rent * days) / periodDays); items.push({ category: 'RENT', description: days >= periodDays ? 'Rent' : `Rent (${days} of ${periodDays} days)`, quantity: 1, rate: amt, amount: amt }); }
      }
      if (days === 0) warnings.push('Resident not in residence during this period');
      if (utilShare.has(stay.id)) { const a = fromMinor(utilShare.get(stay.id)); items.push({ category: 'ELECTRICITY', description: util.description || 'Electricity / utilities', quantity: 1, rate: a, amount: a }); }
      for (const e of dto.extraItems || []) { const q = e.quantity ?? 1; items.push({ category: e.category, description: e.description, quantity: q, rate: e.rate, amount: round2(q * e.rate) }); }
      const total = fromMinor(items.reduce((a, i) => a + toMinor(i.amount), 0));
      out.push({ stayId: stay.id, resident: resident?.name, room: bed ? `${bed.number}-${bed.label}` : null, items, total, warnings });
    }
    const snapshot = { method: util ? method : null, formula, inputs, rentFrequency: p.rentFrequency, lateFee: p.lateFee, graceDays: p.graceDays, currency: p.currency, periodDays, generatedAt: new Date().toISOString() };
    if (dto.preview) return { preview: true, formula, method: util ? method : null, bills: out, grandTotal: fromMinor(out.reduce((a, b) => a + toMinor(b.total), 0)) };

    const created = await this.ds.transaction(async (em) => {
      const res: Bill[] = [];
      for (const b of out) {
        if (!b.items.length || b.total <= 0) continue;
        const n = await nextSeq(em, p.id, 'billSeq');
        const bill = await em.save(em.create(Bill, { propertyId: p.id, stayId: b.stayId, number: `INV-${dto.periodStart.slice(0, 4)}-${String(n).padStart(5, '0')}`, periodStart: dto.periodStart, periodEnd: dto.periodEnd, dueDate: dto.dueDate, status: 'ISSUED', total: b.total, paid: 0, snapshot, createdById: actor.id }));
        await em.save(b.items.map((i) => em.create(BillItem, { billId: bill.id, ...i })));
        res.push(bill);
        const stay = selected.find((s) => s.id === b.stayId);
        await this.notify.to(stay.residentId, 'New bill', `${bill.number}: ${p.currency} ${bill.total} due ${bill.dueDate}.`, '/bills', em);
      }
      await this.audit.log(actor, 'BILLS_GENERATED', 'Bill', undefined, { propertyId: p.id, summary: { count: res.length, period: [dto.periodStart, dto.periodEnd], method: util ? method : null }, em });
      return res;
    });
    return { preview: false, created: created.length, skipped: out.length - created.length, bills: created.map((b) => ({ id: b.id, number: b.number, total: b.total })) };
  }

  async oneTime(p: Property, dto: D.OneTimeBillDto, actor: User) {
    assertDate(dto.dueDate);
    const stay = await this.stays.findOne({ where: { id: dto.stayId, propertyId: p.id } });
    if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident stay not found.' });
    return this.ds.transaction(async (em) => {
      const items = dto.items.map((i) => ({ ...i, quantity: i.quantity ?? 1, amount: round2((i.quantity ?? 1) * i.rate) }));
      const total = fromMinor(items.reduce((a, i) => a + toMinor(i.amount), 0));
      if (total <= 0) throw new BadRequestException({ code: 'BAD_AMOUNT', message: 'Bill total must be greater than zero.' });
      const n = await nextSeq(em, p.id, 'billSeq');
      const bill = await em.save(em.create(Bill, { propertyId: p.id, stayId: stay.id, number: `INV-${today().slice(0, 4)}-${String(n).padStart(5, '0')}`, periodStart: today(), periodEnd: today(), dueDate: dto.dueDate, total, paid: 0, status: 'ISSUED', snapshot: { oneTime: true, lateFee: p.lateFee, graceDays: p.graceDays }, createdById: actor.id }));
      await em.save(items.map((i) => em.create(BillItem, { billId: bill.id, ...i })));
      await this.notify.to(stay.residentId, 'New charge', `${bill.number}: ${p.currency} ${total}`, '/bills', em);
      await this.audit.log(actor, 'BILL_CREATED', 'Bill', bill.id, { propertyId: p.id, em });
      return bill;
    });
  }

  async list(p: Property, q: any) {
    const pg = pageOf(q);
    const qb = this.bills.createQueryBuilder('b').where('b.propertyId = :p', { p: p.id }).orderBy('b.dueDate', 'DESC').addOrderBy('b.number', 'DESC').skip(pg.skip).take(pg.take);
    if (q.status === 'OVERDUE') qb.andWhere("b.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND b.dueDate < CURRENT_DATE");
    else if (q.status === 'OPEN') qb.andWhere("b.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE')");
    else if (q.status) qb.andWhere('b.status = :s', { s: q.status });
    if (q.stayId) qb.andWhere('b.stayId = :st', { st: q.stayId });
    if (q.from) qb.andWhere('b.dueDate >= :f', { f: q.from });
    if (q.to) qb.andWhere('b.dueDate <= :t', { t: q.to });
    const [rows, total] = await qb.getManyAndCount();
    const stays = rows.length ? await this.ds.query(`SELECT s.id, u.name, r.number, b.label FROM stay s JOIN "user" u ON u.id = s."residentId" JOIN bed b ON b.id = s."bedId" JOIN room r ON r.id=b."roomId" WHERE s.id = ANY($1)`, [[...new Set(rows.map((r) => r.stayId))]]) : [];
    return paged(rows.map((b) => { const s = stays.find((x) => x.id === b.stayId); return { ...b, balance: round2(b.total - b.paid), resident: s?.name, room: s ? `${s.number}-${s.label}` : null }; }), total, pg);
  }
  async get(p: Property, id: string) {
    const bill = await this.bills.findOne({ where: { id, propertyId: p.id } });
    if (!bill) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bill not found.' });
    return this.billDetail(bill);
  }
  async billDetail(bill: Bill) {
    const items = await this.items.find({ where: { billId: bill.id }, order: { category: 'ASC' } });
    const allocs = await this.ds.query(`SELECT a.amount, p."receiptNo", p.mode, p."verifiedAt", p.reference FROM payment_allocation a JOIN payment p ON p.id = a."paymentId" WHERE a."billId" = $1 ORDER BY p."verifiedAt"`, [bill.id]);
    const credits = await this.ledger.find({ where: { kind: 'APPLIED_TO_BILL', refId: bill.id } });
    return { ...bill, balance: round2(bill.total - bill.paid), items, payments: allocs.map((a) => ({ ...a, amount: +a.amount })), creditsApplied: credits.map((c) => ({ bucket: c.bucket, amount: -c.amount, at: c.createdAt })) };
  }

  async adjust(p: Property, id: string, dto: D.AdjustBillDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const bill = await em.findOne(Bill, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!bill) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bill not found.' });
      if (bill.status === 'CANCELLED') throw new BadRequestException({ code: 'BAD_STATE', message: 'This bill is cancelled.' });
      if (dto.amount === 0) throw new BadRequestException({ code: 'BAD_AMOUNT', message: 'Adjustment cannot be zero.' });
      if (toMinor(bill.total) + toMinor(dto.amount) < toMinor(bill.paid)) throw new BadRequestException({ code: 'BELOW_PAID', message: 'The adjusted total cannot be lower than what has already been paid.' });
      await em.save(em.create(BillItem, { billId: id, category: 'ADJUSTMENT', description: `${dto.description} (${dto.reason})`, quantity: 1, rate: dto.amount, amount: dto.amount }));
      const b = await recomputeBill(em, id);
      await this.audit.log(actor, 'BILL_ADJUSTED', 'Bill', id, { propertyId: p.id, reason: dto.reason, summary: { amount: dto.amount }, em });
      return b;
    });
  }
  async cancel(p: Property, id: string, dto: D.CancelBillDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const bill = await em.findOne(Bill, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!bill) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bill not found.' });
      if (bill.paid > 0) throw new BadRequestException({ code: 'HAS_PAYMENTS', message: 'This bill has payments. Adjust it instead of cancelling.' });
      bill.status = 'CANCELLED'; bill.cancelReason = dto.reason;
      await em.save(bill);
      await this.audit.log(actor, 'BILL_CANCELLED', 'Bill', id, { propertyId: p.id, reason: dto.reason, em });
      return bill;
    });
  }
  /** Apply held deposit/advance/prepayment credit to a bill — an explicit, logged ledger entry. */
  async applyCredit(p: Property, id: string, dto: D.ApplyCreditDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const bill = await em.findOne(Bill, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!bill || bill.status === 'CANCELLED') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bill not found.' });
      const stay = await em.findOneOrFail(Stay, { where: { id: bill.stayId } });
      const due = toMinor(bill.total) - toMinor(bill.paid);
      const bal = toMinor(await ledgerBalance(em, p.id, stay, dto.bucket));
      const amt = toMinor(dto.amount);
      if (amt > due) throw new BadRequestException({ code: 'EXCEEDS_DUE', message: 'Amount is more than the balance due on this bill.' });
      if (amt > bal) throw new BadRequestException({ code: 'INSUFFICIENT_CREDIT', message: 'Not enough credit in that balance.' });
      await em.save(em.create(LedgerEntry, { propertyId: p.id, stayId: stay.id, userId: stay.residentId, kind: 'APPLIED_TO_BILL', bucket: dto.bucket, amount: -dto.amount, reason: `Applied to ${bill.number}`, refId: bill.id, actorId: actor.id }));
      const b = await recomputeBill(em, bill.id);
      await this.audit.log(actor, 'CREDIT_APPLIED', 'Bill', bill.id, { propertyId: p.id, summary: dto, em });
      return b;
    });
  }

  /** Daily sweep: mark overdue and add the late fee once, using the policy snapshotted at issue time. */
  async markOverdue() {
    const due = await this.ds.query(`SELECT id FROM bill WHERE status IN ('ISSUED','PARTIALLY_PAID') AND "dueDate" < CURRENT_DATE`);
    for (const { id } of due) {
      await this.ds.transaction(async (em) => {
        const b = await em.findOne(Bill, { where: { id }, lock: { mode: 'pessimistic_write' } });
        if (!b || !['ISSUED', 'PARTIALLY_PAID'].includes(b.status)) return;
        const snap: any = b.snapshot || {};
        const grace = snap.graceDays ?? 0;
        if (b.dueDate >= addDays(today(), -grace)) return;
        const fee = Number(snap.lateFee || 0);
        if (fee > 0 && !(await em.findOne(BillItem, { where: { billId: b.id, category: 'FINE' } })))
          await em.save(em.create(BillItem, { billId: b.id, category: 'FINE', description: 'Late fee', quantity: 1, rate: fee, amount: fee }));
        await recomputeBill(em, b.id);
        const st = await em.findOne(Stay, { where: { id: b.stayId } });
        if (st) await this.notify.to(st.residentId, 'Payment overdue', `Bill ${b.number} is overdue.`, '/bills', em);
      });
    }
    return due.length;
  }

  // ====================== Payments ======================
  /** Resident / prospect payment claim (cash, UPI, bank). Never trusted until verified by authorized staff. */
  async claim(user: User, dto: { propertyId: string; bookingId?: string; category?: string; mode: string; amount: number; reference?: string; proofFileId?: string; idempotencyKey?: string; billId?: string; note?: string }) {
    if (!['CASH', 'UPI', 'BANK'].includes(dto.mode)) throw new BadRequestException({ code: 'BAD_MODE', message: 'Choose Cash, UPI or Bank transfer.' });
    if (!(dto.amount > 0)) throw new BadRequestException({ code: 'BAD_AMOUNT', message: 'Enter an amount greater than zero.' });
    if (dto.mode !== 'CASH' && !dto.reference?.trim() && !dto.proofFileId) throw new BadRequestException({ code: 'REFERENCE_REQUIRED', message: 'Add the transaction reference or upload proof so the owner can verify it.' });
    if (dto.idempotencyKey) { const ex = await this.payments.findOne({ where: { idempotencyKey: dto.idempotencyKey, payerId: user.id } }); if (ex) return ex; }
    let stayId: string | null = null; let category = dto.category || 'RENT';
    if (dto.bookingId) {
      const bk = await this.ds.getRepository(BookingRequest).findOne({ where: { id: dto.bookingId, userId: user.id, propertyId: dto.propertyId } });
      if (!bk) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' });
      category = 'BOOKING_ADVANCE';
    } else {
      const st = await this.stays.createQueryBuilder('s').where('s.residentId = :u AND s.propertyId = :p AND s.status IN (:...st)', { u: user.id, p: dto.propertyId, st: OPEN_STAY }).getOne();
      if (!st) throw new ForbiddenException({ code: 'NO_ACTIVE_STAY', message: 'You need an active stay to make payments.' });
      stayId = st.id;
      if (dto.billId && !(await this.bills.findOne({ where: { id: dto.billId, stayId } }))) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bill not found.' });
    }
    const prop = await this.props.findOneOrFail({ where: { id: dto.propertyId } });
    try {
      const pay = await this.payments.save(this.payments.create({ propertyId: dto.propertyId, stayId, bookingId: dto.bookingId ?? null, payerId: user.id, category, mode: dto.mode, claimedAmount: dto.amount, reference: dto.reference?.trim() || null, proofFileId: dto.proofFileId ?? null, billId: dto.billId ?? null, note: dto.note, status: 'PENDING_VERIFICATION', idempotencyKey: dto.idempotencyKey ?? null }));
      const staff = await this.ds.query(`SELECT "userId" FROM staff_membership WHERE "propertyId"=$1 AND status='ACTIVE' AND 'payments' = ANY(permissions)`, [prop.id]);
      await this.notify.to([prop.ownerId, ...staff.map((s) => s.userId)], 'Payment needs verification', `${user.name} reported a payment of ${prop.currency} ${dto.amount} (${dto.mode}).`, '/payments');
      return pay;
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException({ code: 'DUPLICATE_REFERENCE', message: 'This payment reference was already submitted.' });
      throw e;
    }
  }

  /** Staff-recorded payment (e.g. cash received at the desk). Verified immediately unless autoVerify=false. */
  async record(p: Property, dto: D.RecordPaymentDto & { autoVerify?: boolean }, actor: User) {
    let stay: Stay | null = null; let payerId = actor.id;
    if (dto.stayId) { stay = await this.stays.findOne({ where: { id: dto.stayId, propertyId: p.id } }); if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident stay not found.' }); payerId = stay.residentId; }
    if (dto.bookingId) { const bk = await this.ds.getRepository(BookingRequest).findOne({ where: { id: dto.bookingId, propertyId: p.id } }); if (!bk) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' }); payerId = bk.userId; }
    if (!stay && !dto.bookingId) throw new BadRequestException({ code: 'TARGET_REQUIRED', message: 'Choose a resident or a booking.' });
    const category = dto.bookingId ? 'BOOKING_ADVANCE' : dto.category || 'RENT';
    if (dto.idempotencyKey) { const ex = await this.payments.findOne({ where: { idempotencyKey: dto.idempotencyKey } }); if (ex) return ex; }
    try {
      return await this.ds.transaction(async (em) => {
        const pay = await em.save(em.create(Payment, { propertyId: p.id, stayId: stay?.id ?? null, bookingId: dto.bookingId ?? null, payerId, category, mode: dto.mode, claimedAmount: dto.amount, reference: dto.reference?.trim() || null, billId: dto.billId ?? null, note: dto.note, status: 'PENDING_VERIFICATION', idempotencyKey: dto.idempotencyKey ?? null }));
        if (dto.autoVerify === false) return pay;
        return this.applyVerified(em, p, pay, dto.amount, actor, dto.note);
      });
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException({ code: 'DUPLICATE_REFERENCE', message: 'A payment with this reference was already recorded.' });
      throw e;
    }
  }

  async verify(p: Property, id: string, dto: D.VerifyPaymentDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const pay = await em.findOne(Payment, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!pay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Payment not found.' });
      if (!['PENDING_VERIFICATION', 'SUBMITTED'].includes(pay.status)) throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This payment has already been reviewed.' });
      if (dto.decision === 'REJECT') {
        if (!dto.note?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Please give a reason for rejecting.' });
        pay.status = 'REJECTED'; pay.decisionNote = dto.note; pay.verifiedById = actor.id; pay.verifiedAt = new Date();
        await em.save(pay);
        await this.audit.log(actor, 'PAYMENT_REJECTED', 'Payment', id, { propertyId: p.id, reason: dto.note, em });
        await this.notify.to(pay.payerId, 'Payment not accepted', `Your payment of ${p.currency} ${pay.claimedAmount} was not accepted. ${dto.note}`, '/payments', em);
        return pay;
      }
      let amount = pay.claimedAmount;
      if (dto.decision === 'PARTIAL') {
        if (!dto.amount || dto.amount >= pay.claimedAmount) throw new BadRequestException({ code: 'BAD_AMOUNT', message: 'A partial amount must be less than the claimed amount.' });
        if (!dto.note?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Please explain why a different amount was accepted.' });
        amount = dto.amount;
      }
      return this.applyVerified(em, p, pay, amount, actor, dto.note);
    });
  }

  /** Core posting routine: receipt number, allocation to bills, ledger entries. Always runs inside a transaction. */
  private async applyVerified(em: EntityManager, p: Property, pay: Payment, amount: number, actor: User | null, note?: string) {
    if (pay.receiptNo) return pay; // idempotent
    const seq = await nextSeq(em, p.id, 'receiptSeq');
    pay.receiptNo = `${p.receiptPrefix}-${new Date().getFullYear()}-${String(seq).padStart(5, '0')}`;
    pay.verifiedAmount = amount; pay.status = amount < pay.claimedAmount ? 'PARTIALLY_ACCEPTED' : 'VERIFIED';
    pay.verifiedById = actor?.id ?? null; pay.verifiedAt = new Date(); pay.decisionNote = note ?? pay.decisionNote;
    await em.save(pay);

    const stay = pay.stayId ? await em.findOneOrFail(Stay, { where: { id: pay.stayId } }) : null;
    let remaining = toMinor(amount);
    if (pay.category === 'RENT' && stay) {
      const open = await em.query(`SELECT id FROM bill WHERE "stayId" = $1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') ORDER BY (id = $2::uuid) DESC, "dueDate" ASC, number ASC FOR UPDATE`, [stay.id, pay.billId]);
      for (const { id } of open) {
        if (remaining <= 0) break;
        const bill = await em.findOneOrFail(Bill, { where: { id } });
        const due = toMinor(bill.total) - toMinor(bill.paid);
        if (due <= 0) continue;
        const use = Math.min(due, remaining);
        await em.save(em.create(PaymentAllocation, { paymentId: pay.id, billId: id, amount: fromMinor(use) }));
        remaining -= use;
        await recomputeBill(em, id);
      }
    }
    // Anything not applied to a bill is held as a distinct credit bucket — never silently counted as rent income.
    const bucket = pay.category === 'RENT' ? 'PREPAYMENT' : BUCKET_OF[pay.category];
    if (remaining > 0 || pay.category !== 'RENT') {
      const held = pay.category === 'RENT' ? remaining : toMinor(amount);
      if (held > 0) await em.save(em.create(LedgerEntry, { propertyId: p.id, stayId: stay?.id ?? null, userId: pay.payerId, kind: LEDGER_KIND[bucket], bucket, amount: fromMinor(held), reason: `Payment ${pay.receiptNo}`, refId: pay.id, actorId: actor?.id }));
    }
    if (pay.category === 'BOOKING_ADVANCE' && pay.bookingId) {
      const bk = await em.findOne(BookingRequest, { where: { id: pay.bookingId } });
      if (bk && ['AWAITING_PAYMENT', 'APPROVED'].includes(bk.status)) {
        bk.advancePaid = true; bk.status = 'CONFIRMED'; bk.reservedUntil = new Date(new Date(addDays(bk.moveInDate, 2) + 'T23:59:59Z'));
        await em.save(bk);
        await this.notify.to(bk.userId, 'Booking confirmed', `Your bed at ${p.name} is confirmed for ${bk.moveInDate}.`, '/my-bookings', em);
      }
    }
    await this.audit.log(actor, 'PAYMENT_VERIFIED', 'Payment', pay.id, { propertyId: p.id, summary: { amount, claimed: pay.claimedAmount, receipt: pay.receiptNo }, em });
    await this.notify.to(pay.payerId, 'Payment received', `Receipt ${pay.receiptNo}: ${p.currency} ${amount} received.`, '/payments', em);
    return pay;
  }

  async listPayments(p: Property, q: any) {
    const pg = pageOf(q);
    const qb = this.payments.createQueryBuilder('x').where('x.propertyId = :p', { p: p.id }).orderBy('x.createdAt', 'DESC').skip(pg.skip).take(pg.take);
    if (q.status) qb.andWhere('x.status = :s', { s: q.status });
    if (q.stayId) qb.andWhere('x.stayId = :st', { st: q.stayId });
    if (q.category) qb.andWhere('x.category = :c', { c: q.category });
    const [rows, total] = await qb.getManyAndCount();
    const us = rows.length ? await this.users.findByIds([...new Set(rows.map((r) => r.payerId))]) : [];
    return paged(rows.map((r) => ({ ...r, payer: us.find((u) => u.id === r.payerId)?.name })), total, pg);
  }

  async receipt(propertyId: string, id: string, requester?: { userId: string }) {
    const pay = await this.payments.findOne({ where: { id, propertyId } });
    if (!pay || (requester && pay.payerId !== requester.userId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Receipt not found.' });
    if (!pay.receiptNo || !['VERIFIED', 'PARTIALLY_ACCEPTED'].includes(pay.status)) throw new BadRequestException({ code: 'NOT_VERIFIED', message: 'A receipt is available only after the payment is verified.' });
    const [prop, payer, allocs] = await Promise.all([
      this.props.findOneOrFail({ where: { id: propertyId } }), this.users.findOneOrFail({ where: { id: pay.payerId } }),
      this.ds.query(`SELECT b.number, a.amount, b.total, b.paid FROM payment_allocation a JOIN bill b ON b.id = a."billId" WHERE a."paymentId" = $1`, [id]),
    ]);
    let remaining = 0;
    if (pay.stayId) { const r = await this.ds.query(`SELECT COALESCE(SUM(total - paid),0) s FROM bill WHERE "stayId" = $1 AND status <> 'CANCELLED'`, [pay.stayId]); remaining = +r[0].s; }
    return {
      receiptNo: pay.receiptNo, date: pay.verifiedAt, property: { name: prop.name, address: prop.address, phone: prop.phone }, currency: prop.currency,
      payer: { name: payer.name }, category: pay.category, mode: pay.mode, reference: pay.reference, claimedAmount: pay.claimedAmount, amountReceived: pay.verifiedAmount,
      partial: pay.status === 'PARTIALLY_ACCEPTED', allocations: allocs.map((a) => ({ bill: a.number, amount: +a.amount })), remainingBalance: round2(remaining),
    };
  }

  // ====================== Deposit / advance ledger ======================
  async stayLedger(p: Property, stayId: string) {
    const stay = await this.stays.findOne({ where: { id: stayId, propertyId: p.id } });
    if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident stay not found.' });
    return this.ledgerFor(p.id, stay);
  }
  async ledgerFor(propertyId: string, stay: Stay) {
    const entries = await this.ds.query(`SELECT id, kind, bucket, amount, reason, "refId", "createdAt" FROM ledger_entry WHERE "propertyId" = $1 AND ("stayId" = $2 OR ("stayId" IS NULL AND "userId" = $3)) ORDER BY "createdAt" ASC, id`, [propertyId, stay.id, stay.residentId]);
    const balances: Record<string, number> = { SECURITY_DEPOSIT: 0, BOOKING_ADVANCE: 0, PREPAYMENT: 0 };
    let run = 0;
    const rows = entries.map((e) => { const a = +e.amount; balances[e.bucket] = round2((balances[e.bucket] || 0) + a); run = round2(run + a); return { ...e, amount: a, runningTotal: run }; });
    return { balances, total: round2(Object.values(balances).reduce((a, b) => a + b, 0)), entries: rows };
  }
  async adjustLedger(p: Property, stayId: string, dto: D.LedgerAdjustDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const stay = await em.findOne(Stay, { where: { id: stayId, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident stay not found.' });
      const signed = dto.kind === 'ADJUSTMENT' ? dto.amount : -Math.abs(dto.amount);
      if (signed === 0) throw new BadRequestException({ code: 'BAD_AMOUNT', message: 'Amount cannot be zero.' });
      const bal = await ledgerBalance(em, p.id, stay, dto.bucket);
      if (toMinor(bal) + toMinor(signed) < 0) throw new BadRequestException({ code: 'INSUFFICIENT_BALANCE', message: `Only ${p.currency} ${bal} is held in this balance.` });
      const e = await em.save(em.create(LedgerEntry, { propertyId: p.id, stayId: stay.id, userId: stay.residentId, kind: dto.kind, bucket: dto.bucket, amount: signed, reason: dto.reason, actorId: actor.id }));
      await this.audit.log(actor, 'LEDGER_' + dto.kind, 'LedgerEntry', e.id, { propertyId: p.id, reason: dto.reason, summary: { amount: signed, bucket: dto.bucket }, em });
      return e;
    });
  }

  // ====================== Expenses ======================
  async listExpenses(p: Property, q: any) {
    const pg = pageOf(q);
    const qb = this.expenses.createQueryBuilder('e').where('e.propertyId = :p', { p: p.id }).orderBy('e.date', 'DESC').addOrderBy('e.createdAt', 'DESC').skip(pg.skip).take(pg.take);
    if (q.category) qb.andWhere('e.category = :c', { c: q.category });
    if (q.from) qb.andWhere('e.date >= :f', { f: q.from });
    if (q.to) qb.andWhere('e.date <= :t', { t: q.to });
    if (q.q) qb.andWhere('(e.payee ILIKE :q OR e.notes ILIKE :q)', { q: `%${q.q}%` });
    const [rows, total] = await qb.getManyAndCount();
    const sum = await qb.clone().select('COALESCE(SUM(e.amount),0)', 's').orderBy().skip(undefined).take(undefined).getRawOne();
    return { ...paged(rows, total, pg), totalAmount: +sum.s };
  }
  async createExpense(p: Property, dto: D.ExpenseDto, actor: User) {
    assertDate(dto.date);
    const e = await this.expenses.save(this.expenses.create({ ...dto, propertyId: p.id, createdById: actor.id }));
    await this.audit.log(actor, 'EXPENSE_CREATED', 'Expense', e.id, { propertyId: p.id, summary: { amount: dto.amount, category: dto.category } });
    return e;
  }
  async updateExpense(p: Property, id: string, dto: D.ExpenseDto, actor: User) {
    const e = await this.expenses.findOne({ where: { id, propertyId: p.id } });
    if (!e) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Expense not found.' });
    const before = { amount: e.amount, category: e.category };
    Object.assign(e, dto); await this.expenses.save(e);
    await this.audit.log(actor, 'EXPENSE_UPDATED', 'Expense', id, { propertyId: p.id, summary: { before, after: dto } });
    return e;
  }
  async deleteExpense(p: Property, id: string, actor: User) {
    const e = await this.expenses.findOne({ where: { id, propertyId: p.id } });
    if (!e) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Expense not found.' });
    await this.expenses.remove(e);
    await this.audit.log(actor, 'EXPENSE_DELETED', 'Expense', id, { propertyId: p.id, summary: { amount: e.amount, category: e.category, date: e.date } });
    return { ok: true };
  }
}
