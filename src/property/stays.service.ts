import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { agreementHash } from '../common/util';
import {
  Bed, BedAllocation, Bill, BookingRequest, HousekeepingTask, LedgerEntry, MoveOutRequest, Payment, Property, Room, Stay, TransferRequest, User,
} from '../entities';
import { AuditService, NotifyService } from '../common/services';
import { MailService } from '../common/mail.service';
import { OPEN_STAY } from '../common/constants';
import { fromMinor, round2, toMinor } from '../common/money';
import { addDays, assertDate, daysBetween, pageOf, paged, today } from '../common/util';
import { bedAvailability } from '../common/vacancy';
import { ledgerBalance, nextSeq } from './billing.service';
import { releaseReservation } from './bookings.service';
import * as D from './dto';

@Injectable()
export class StaysService {
  constructor(
    private ds: DataSource, private audit: AuditService, private notify: NotifyService, private mail: MailService,
    @InjectRepository(Stay) private stays: Repository<Stay>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(MoveOutRequest) private moveouts: Repository<MoveOutRequest>,
    @InjectRepository(TransferRequest) private transfers: Repository<TransferRequest>,
  ) {}

  // ====================== Residents ======================
  async list(p: Property, q: any) {
    const pg = pageOf(q);
    const params: any[] = [p.id];
    let where = `s."propertyId" = $1`;
    if (q.status === 'CURRENT' || !q.status) where += ` AND s.status IN ('CHECKED_IN','ACTIVE','MOVE_OUT_REQUESTED')`;
    else if (q.status !== 'ALL') { params.push(q.status); where += ` AND s.status = $${params.length}`; }
    if (q.q) { params.push(`%${q.q}%`); where += ` AND (u.name ILIKE $${params.length} OR u.phone ILIKE $${params.length} OR u.email ILIKE $${params.length} OR r.number ILIKE $${params.length})`; }
    if (q.from) { params.push(q.from); where += ` AND s."checkInAt"::date >= $${params.length}`; }
    if (q.to) { params.push(q.to); where += ` AND s."checkInAt"::date <= $${params.length}`; }
    const base = `FROM stay s JOIN "user" u ON u.id = s."residentId" JOIN bed b ON b.id = s."bedId" JOIN room r ON r.id = b."roomId" WHERE ${where}`;
    const total = +(await this.ds.query(`SELECT COUNT(*) c ${base}`, params))[0].c;
    const rows = await this.ds.query(
      `SELECT s.id, s.status, s."checkInAt", s."checkOutAt", s."expectedCheckout", s.rent, s.deposit, s."agreementAcceptedAt", s."agreementHash", s."idFileId", u.name, u.phone, u.email, r.number AS "roomNumber", b.label AS "bedLabel",
         COALESCE((SELECT SUM(bl.total - bl.paid) FROM bill bl WHERE bl."stayId" = s.id AND bl.status <> 'CANCELLED'),0) AS "dues"
       ${base} ORDER BY u.name ASC LIMIT ${pg.limit} OFFSET ${pg.skip}`, params);
    const ah = agreementHash(p.agreementText);
    return paged(rows.map(({ agreementHash: h, idFileId, ...r }) => ({ ...r, rent: +r.rent, deposit: +r.deposit, dues: +r.dues, hasId: !!idFileId, agreementOk: !!r.agreementAcceptedAt && h === ah })), total, pg);
  }

  async detail(p: Property, id: string) {
    const stay = await this.stays.findOne({ where: { id, propertyId: p.id } });
    if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident not found.' });
    const user = await this.users.findOneOrFail({ where: { id: stay.residentId } });
    const [bed] = await this.ds.query(`SELECT b.id, b.label, r.number, r.type, f.name AS floor FROM bed b JOIN room r ON r.id=b."roomId" LEFT JOIN floor f ON f.id=r."floorId" WHERE b.id = $1`, [stay.bedId]);
    const dues = await this.ds.query(`SELECT COALESCE(SUM(total-paid),0) s FROM bill WHERE "stayId"=$1 AND status<>'CANCELLED'`, [id]);
    const history = await this.ds.query(`SELECT a."startDate", a."endDate", a.status, b.label, r.number FROM bed_allocation a JOIN bed b ON b.id = a."bedId" JOIN room r ON r.id=b."roomId" WHERE a."stayId" = $1 ORDER BY a."startDate"`, [id]);
    const moveOut = await this.moveouts.findOne({ where: { stayId: id }, order: { createdAt: 'DESC' } });
    const ah = agreementHash(p.agreementText);
    const agreement = { required: p.agreementRequired, hasAgreement: !!p.agreementText, accepted: !!stay.agreementAcceptedAt && stay.agreementHash === ah, acceptedAt: stay.agreementAcceptedAt };
    return { agreement, stay, resident: { id: user.id, name: user.name, email: user.email, phone: user.phone }, bed, dues: round2(+dues[0].s), allocationHistory: history, moveOut };
  }

  async update(p: Property, id: string, dto: D.UpdateStayDto, actor: User) {
    const stay = await this.stays.findOne({ where: { id, propertyId: p.id } });
    if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident not found.' });
    if (dto.expectedCheckout) {
      assertDate(dto.expectedCheckout);
      await this.ds.query(`UPDATE bed_allocation SET "endDate" = $2 WHERE id = (SELECT id FROM bed_allocation WHERE "stayId" = $1 AND status='ACTIVE' ORDER BY "startDate" DESC LIMIT 1) AND "startDate" < $2::date`, [id, dto.expectedCheckout]);
    }
    Object.assign(stay, dto);
    await this.stays.save(stay);
    await this.audit.log(actor, 'STAY_UPDATED', 'Stay', id, { propertyId: p.id, summary: dto }); // rent changes affect future bills only
    return stay;
  }

  // ====================== Check-in ======================
  async checkIn(p: Property, dto: D.CheckInDto, actor: User) {
    const date = dto.checkInDate || today();
    assertDate(date);
    if (dto.expectedCheckout) { assertDate(dto.expectedCheckout); if (dto.expectedCheckout <= date) throw new BadRequestException({ code: 'BAD_DATE', message: 'Expected checkout must be after check-in.' }); }
    let tempPassword: string | undefined;
    try {
      const stay = await this.ds.transaction(async (em) => {
        // 1. resolve the resident
        let booking: BookingRequest | null = null;
        let user: User;
        if (dto.bookingId) {
          booking = await em.findOne(BookingRequest, { where: { id: dto.bookingId, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
          if (!booking) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' });
          if (booking.status !== 'CONFIRMED') throw new BadRequestException({ code: 'NOT_CONFIRMED', message: 'Only confirmed bookings can be checked in. Record the advance first.' });
          user = await em.findOneOrFail(User, { where: { id: booking.userId } });
        } else {
          if (!dto.email || !dto.name) throw new BadRequestException({ code: 'RESIDENT_REQUIRED', message: 'Enter the resident name and email, or choose a confirmed booking.' });
          user = await em.findOne(User, { where: { email: dto.email.toLowerCase() } });
          if (user && !['PROSPECT', 'RESIDENT'].includes(user.role)) throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'This email belongs to a different type of account.' });
          if (!user) {
            tempPassword = dto.tempPassword || randomBytes(5).toString('hex');
            user = await em.save(em.create(User, { email: dto.email.toLowerCase(), name: dto.name, phone: dto.phone, role: 'PROSPECT', status: 'ACTIVE', passwordHash: await bcrypt.hash(tempPassword, 11) }));
          }
        }
        if (await em.count(Stay, { where: { residentId: user.id, status: 'ACTIVE' as any } }) || await em.createQueryBuilder(Stay, 's').where('s.residentId = :u AND s.status IN (:...st)', { u: user.id, st: OPEN_STAY }).getCount())
          throw new ConflictException({ code: 'ACTIVE_STAY_EXISTS', message: `${user.name} already has an active stay.` });

        // 2. lock + validate the bed
        await em.query(`SELECT id FROM bed WHERE id = $1 AND "propertyId" = $2 FOR UPDATE`, [dto.bedId, p.id]);
        const bed = await em.findOne(Bed, { where: { id: dto.bedId, propertyId: p.id } });
        if (!bed || bed.archived) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bed not found.' });
        if (['OUT_OF_SERVICE', 'CLEANING_HOLD'].includes(bed.status)) throw new BadRequestException({ code: 'BED_HELD', message: bed.status === 'CLEANING_HOLD' ? 'This bed is on a cleaning hold. Complete the cleaning task first.' : 'This bed is out of service.' });
        if (booking) await releaseReservation(em, booking.id); // the booking's own hold is converted into the stay
        else {
          // walk-in: any other reservation on this bed must not overlap (DB constraint backs this up)
          const av = (await bedAvailability(em, p.id, date)).find((x) => x.id === bed.id);
          if (!av || av.state !== 'AVAILABLE') throw new ConflictException({ code: 'BED_UNAVAILABLE', message: 'That bed is not available.' });
        }
        // 3. stay + allocation (the exclusion constraint rejects overlaps even under concurrency)
        const stay = await em.save(em.create(Stay, { propertyId: p.id, residentId: user.id, bookingId: booking?.id ?? null, bedId: bed.id, status: 'ACTIVE', checkInAt: new Date(date === today() ? Date.now() : date + 'T09:00:00Z'), expectedCheckout: dto.expectedCheckout ?? null, rent: dto.rent, billingFrequency: dto.billingFrequency || p.rentFrequency, deposit: dto.deposit, emergencyName: dto.emergencyName, emergencyPhone: dto.emergencyPhone, idProofType: dto.idProofType, idProofNo: dto.idProofNo, idFileId: dto.idFileId ?? null, checkedInById: actor.id }));
        await em.save(em.create(BedAllocation, { bedId: bed.id, kind: 'STAY', startDate: date, endDate: dto.expectedCheckout ?? null, stayId: stay.id }));
        if (date <= today()) { bed.status = 'OCCUPIED'; bed.availableOn = dto.expectedCheckout ?? null; await em.save(bed); }
        if (booking) { booking.status = 'CONFIRMED'; booking.reservedUntil = null; await em.save(booking); }
        user.role = 'RESIDENT'; await em.save(user); // resident access derives from the active stay (SRS 16.36)

        // 4. deposit received at desk → verified payment + ledger
        if (dto.depositReceived && dto.depositReceived > 0) {
          const seq = await nextSeq(em, p.id, 'receiptSeq');
          const pay = await em.save(em.create(Payment, { propertyId: p.id, stayId: stay.id, payerId: user.id, category: 'SECURITY_DEPOSIT', mode: dto.depositMode || 'CASH', claimedAmount: dto.depositReceived, verifiedAmount: dto.depositReceived, status: 'VERIFIED', receiptNo: `${p.receiptPrefix}-${new Date().getFullYear()}-${String(seq).padStart(5, '0')}`, verifiedById: actor.id, verifiedAt: new Date(), note: 'Collected at check-in' }));
          await em.save(em.create(LedgerEntry, { propertyId: p.id, stayId: stay.id, userId: user.id, kind: 'DEPOSIT_RECEIPT', bucket: 'SECURITY_DEPOSIT', amount: dto.depositReceived, reason: `Receipt ${pay.receiptNo}`, refId: pay.id, actorId: actor.id }));
        }
        await this.audit.log(actor, 'CHECK_IN', 'Stay', stay.id, { propertyId: p.id, summary: { bedId: bed.id, rent: dto.rent, deposit: dto.deposit }, em });
        await this.notify.to(user.id, 'Welcome!', `You're checked in at ${p.name}. Your bills and notices will appear here.`, '/', em);
        if (tempPassword) await this.mail.sendSetPassword(user, `${p.name} has set up your resident account. You can see your bills, pay, raise issues and read notices here.`, em);
        return stay;
      });
      return { stay, tempPassword };
    } catch (e: any) {
      if (e?.code === '23505' && /one_open_stay/.test(e?.constraint || e?.detail || e?.message)) throw new ConflictException({ code: 'ACTIVE_STAY_EXISTS', message: 'This resident already has an active stay.' });
      throw e;
    }
  }

  // ====================== Transfers ======================
  async requestTransfer(p: Property, dto: D.TransferDto, requester: User) {
    assertDate(dto.effectiveDate);
    if (dto.effectiveDate < today()) throw new BadRequestException({ code: 'PAST_DATE', message: 'Effective date cannot be in the past.' });
    const stay = await this.stays.findOne({ where: { id: dto.stayId, propertyId: p.id } });
    if (!stay || !OPEN_STAY.includes(stay.status)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No active stay found.' });
    if (requester.role === 'RESIDENT' && stay.residentId !== requester.id) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Not allowed.' });
    if (dto.toBedId === stay.bedId) throw new BadRequestException({ code: 'SAME_BED', message: 'Choose a different bed.' });
    const av = (await bedAvailability(this.ds.manager, p.id, dto.effectiveDate)).find((b) => b.id === dto.toBedId);
    if (!av || av.state !== 'AVAILABLE') throw new ConflictException({ code: 'BED_UNAVAILABLE', message: 'That bed is not available on the chosen date.' });
    const t = await this.transfers.save(this.transfers.create({ stayId: stay.id, propertyId: p.id, fromBedId: stay.bedId, toBedId: dto.toBedId, effectiveDate: dto.effectiveDate, reason: dto.reason, requestedById: requester.id }));
    if (requester.role === 'RESIDENT') await this.notify.to(p.ownerId, 'Transfer request', 'A resident asked to change beds.', '/residents');
    return t;
  }
  async decideTransfer(p: Property, id: string, dto: D.RequestDecisionDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const t = await em.findOne(TransferRequest, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
      if (t.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This request was already decided.' });
      const stay = await em.findOneOrFail(Stay, { where: { id: t.stayId }, lock: { mode: 'pessimistic_write' } });
      t.decidedById = actor.id; t.ownerNote = dto.note ?? null;
      if (dto.decision === 'REJECT') {
        t.status = 'REJECTED'; await em.save(t);
        await this.notify.to(stay.residentId, 'Transfer request', `Not approved. ${dto.note || ''}`, '/', em);
        await this.audit.log(actor, 'TRANSFER_REJECTED', 'TransferRequest', id, { propertyId: p.id, reason: dto.note, em });
        return t;
      }
      const toBedId = dto.toBedId || t.toBedId; const eff = dto.effectiveDate || t.effectiveDate;
      if (eff < today()) throw new BadRequestException({ code: 'PAST_DATE', message: 'Effective date cannot be in the past.' });
      await em.query(`SELECT id FROM bed WHERE id = ANY($1) FOR UPDATE`, [[stay.bedId, toBedId]]);
      const av = (await bedAvailability(em, p.id, eff)).find((b) => b.id === toBedId);
      if (!av || av.state !== 'AVAILABLE') throw new ConflictException({ code: 'BED_UNAVAILABLE', message: 'The target bed is not available on that date.' });
      const cur = await em.findOneOrFail(BedAllocation, { where: { stayId: stay.id, status: 'ACTIVE', bedId: stay.bedId } });
      const endOfStay = cur.endDate;
      cur.endDate = eff; await em.save(cur);                       // close previous allocation; history is kept
      await em.save(em.create(BedAllocation, { bedId: toBedId, kind: 'STAY', startDate: eff, endDate: endOfStay, stayId: stay.id, note: 'Transfer' }));
      t.status = 'APPROVED'; t.toBedId = toBedId; t.fromBedId = stay.bedId; t.effectiveDate = eff;
      await em.save(t);
      if (eff <= today()) await this.executeTransfer(em, t, stay);
      await this.audit.log(actor, 'TRANSFER_APPROVED', 'TransferRequest', id, { propertyId: p.id, reason: dto.note, summary: { toBedId, eff }, em });
      await this.notify.to(stay.residentId, 'Transfer approved', `Your move takes effect on ${eff}.`, '/', em);
      return t;
    });
  }
  /** Flip the physical bed state when the effective date arrives (also called by the daily sweep). */
  async executeTransfer(em: EntityManager, t: TransferRequest, stay?: Stay) {
    stay = stay || (await em.findOneOrFail(Stay, { where: { id: t.stayId } }));
    const oldBed = await em.findOneOrFail(Bed, { where: { id: stay.bedId } });
    const newBed = await em.findOneOrFail(Bed, { where: { id: t.toBedId } });
    oldBed.status = 'CLEANING_HOLD'; oldBed.availableOn = null; await em.save(oldBed);
    await em.save(em.create(HousekeepingTask, { propertyId: stay.propertyId, title: `Clean after transfer — bed ${oldBed.label}`, area: 'ROOM', roomId: oldBed.roomId, bedId: oldBed.id, priority: 'NORMAL', dueAt: new Date(Date.now() + 24 * 3600_000) }));
    newBed.status = 'OCCUPIED'; newBed.availableOn = stay.expectedCheckout; await em.save(newBed);
    stay.bedId = newBed.id; await em.save(stay);
    t.status = 'COMPLETED'; await em.save(t);
  }
  async runDueTransfers() {
    const due = await this.transfers.createQueryBuilder('t').where("t.status = 'APPROVED' AND t.effectiveDate <= CURRENT_DATE").getMany();
    for (const t of due) await this.ds.transaction((em) => this.executeTransfer(em, t));
    return due.length;
  }
  listTransfers(p: Property) { return this.transfers.find({ where: { propertyId: p.id }, order: { createdAt: 'DESC' }, take: 100 }); }

  // ====================== Move-out ======================
  async requestMoveOut(user: User, dto: { requestedDate: string; reason?: string }) {
    assertDate(dto.requestedDate, 'requestedDate');
    const stay = await this.stays.createQueryBuilder('s').where('s.residentId = :u AND s.status IN (:...st)', { u: user.id, st: ['CHECKED_IN', 'ACTIVE'] }).getOne();
    if (!stay) throw new BadRequestException({ code: 'NO_ACTIVE_STAY', message: 'No active stay found, or a move-out request is already open.' });
    const p = await this.ds.getRepository(Property).findOneOrFail({ where: { id: stay.propertyId } });
    if (dto.requestedDate < today()) throw new BadRequestException({ code: 'PAST_DATE', message: 'Move-out date cannot be in the past.' });
    const noticeShort = daysBetween(today(), dto.requestedDate) < p.noticeDays;
    return this.ds.transaction(async (em) => {
      const m = await em.save(em.create(MoveOutRequest, { stayId: stay.id, propertyId: p.id, requestedDate: dto.requestedDate, reason: dto.reason, noticeShort }));
      stay.status = 'MOVE_OUT_REQUESTED'; await em.save(stay);
      await this.notify.to(p.ownerId, 'Move-out request', `${user.name} plans to move out on ${dto.requestedDate}${noticeShort ? ` (shorter than the ${p.noticeDays}-day notice)` : ''}.`, '/checkout', em);
      return { ...m, noticeDays: p.noticeDays };
    });
  }
  async cancelMoveOut(user: User) {
    const stay = await this.stays.findOne({ where: { residentId: user.id, status: 'MOVE_OUT_REQUESTED' } });
    if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'No pending move-out.' });
    return this.ds.transaction(async (em) => {
      await em.update(MoveOutRequest, { stayId: stay.id, status: 'PENDING' }, { status: 'CANCELLED' });
      stay.status = 'ACTIVE'; await em.save(stay); return { ok: true };
    });
  }
  async listMoveOuts(p: Property, q: any) {
    const rows = await this.ds.query(`SELECT m.*, u.name, r.number AS "roomNumber", b.label AS "bedLabel", s.status AS "stayStatus" FROM move_out_request m JOIN stay s ON s.id = m."stayId" JOIN "user" u ON u.id = s."residentId" JOIN bed b ON b.id = s."bedId" JOIN room r ON r.id = b."roomId"
      WHERE m."propertyId" = $1 ${q.status ? 'AND m.status = $2' : ''} ORDER BY m."createdAt" DESC LIMIT 100`, q.status ? [p.id, q.status] : [p.id]);
    return rows;
  }
  async decideMoveOut(p: Property, id: string, dto: D.RequestDecisionDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const m = await em.findOne(MoveOutRequest, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!m) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
      if (m.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'Already decided.' });
      const stay = await em.findOneOrFail(Stay, { where: { id: m.stayId } });
      if (m.noticeShort && dto.decision === 'APPROVE' && !dto.note?.trim())
        throw new BadRequestException({ code: 'EXCEPTION_REASON_REQUIRED', message: `Notice is shorter than ${p.noticeDays} days. Add a reason to approve this exception.` });
      m.status = dto.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED'; m.ownerNote = dto.note ?? null; m.decidedById = actor.id;
      await em.save(m);
      if (dto.decision === 'APPROVE') {
        stay.expectedCheckout = m.requestedDate; await em.save(stay);
        await em.query(`UPDATE bed_allocation SET "endDate" = $2 WHERE id = (SELECT id FROM bed_allocation WHERE "stayId" = $1 AND status='ACTIVE' ORDER BY "startDate" DESC LIMIT 1) AND "startDate" < $2::date AND ("endDate" IS NULL OR "endDate" > $2::date)`, [stay.id, m.requestedDate]);
        await em.update(Bed, { id: stay.bedId }, { availableOn: m.requestedDate });
      } else { stay.status = 'ACTIVE'; await em.save(stay); }
      await this.audit.log(actor, 'MOVEOUT_' + dto.decision, 'MoveOutRequest', id, { propertyId: p.id, reason: dto.note, em });
      await this.notify.to(stay.residentId, 'Move-out request', dto.decision === 'APPROVE' ? `Approved for ${m.requestedDate}.` : `Not approved. ${dto.note || ''}`, '/', em);
      return m;
    });
  }

  // ====================== Checkout & settlement ======================
  /** Itemized final settlement; with settleOnly it is a preview and changes nothing. */
  async settlement(p: Property, stayId: string, dto: D.CheckoutDto) {
    const stay = await this.stays.findOne({ where: { id: stayId, propertyId: p.id } });
    if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident not found.' });
    return this.computeSettlement(this.ds.manager, p, stay, dto);
  }
  private async computeSettlement(em: EntityManager, p: Property, stay: Stay, dto: D.CheckoutDto) {
    const bills = await em.query(`SELECT id, number, total, paid FROM bill WHERE "stayId" = $1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND total > paid ORDER BY "dueDate"`, [stay.id]);
    const duesMinor = bills.reduce((a, b) => a + (toMinor(b.total) - toMinor(b.paid)), 0);
    const depositHeld = toMinor(await ledgerBalance(em, p.id, stay, 'SECURITY_DEPOSIT'));
    const advance = toMinor(await ledgerBalance(em, p.id, stay, 'BOOKING_ADVANCE'));
    const prepay = toMinor(await ledgerBalance(em, p.id, stay, 'PREPAYMENT'));
    const deductions = (dto.deductions || []).map((d) => ({ reason: d.reason, amount: d.amount }));
    const dedMinor = deductions.reduce((a, d) => a + toMinor(d.amount), 0);
    const creditPool = advance + prepay; // other credits are applied to dues first
    const dueAfterCredits = Math.max(0, duesMinor - creditPool);
    const applyDeposit = dto.applyDepositToDues ? Math.min(depositHeld, dueAfterCredits) : 0;
    const remainingDeposit = depositHeld - dedMinor - applyDeposit;
    return {
      stayId: stay.id,
      outstandingBills: bills.map((b) => ({ id: b.id, number: b.number, balance: fromMinor(toMinor(b.total) - toMinor(b.paid)) })),
      outstandingTotal: fromMinor(duesMinor), creditsHeld: { advance: fromMinor(advance), prepayment: fromMinor(prepay) },
      depositHeld: fromMinor(depositHeld), deductions, deductionsTotal: fromMinor(dedMinor), depositAppliedToDues: fromMinor(applyDeposit),
      unpaidAfterSettlement: fromMinor(Math.max(0, dueAfterCredits - applyDeposit)),
      refundDue: fromMinor(Math.max(0, remainingDeposit + Math.max(0, creditPool - duesMinor))), shortfall: remainingDeposit < 0 ? fromMinor(-remainingDeposit) : 0,
      _bills: bills, _depositHeld: depositHeld, _advance: advance, _prepay: prepay, _dedMinor: dedMinor, _applyDeposit: applyDeposit, _remainingDeposit: remainingDeposit,
    };
  }
  async previewSettlement(p: Property, stayId: string, dto: D.CheckoutDto) {
    const s = await this.settlement(p, stayId, dto);
    return Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('_')));
  }

  async checkOut(p: Property, stayId: string, dto: D.CheckoutDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const stay = await em.findOne(Stay, { where: { id: stayId, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!stay) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Resident not found.' });
      if (!OPEN_STAY.includes(stay.status)) throw new ConflictException({ code: 'ALREADY_CHECKED_OUT', message: 'This resident has already checked out.' });
      const s = await this.computeSettlement(em, p, stay, dto);
      if (s._remainingDeposit < 0) throw new BadRequestException({ code: 'DEDUCTIONS_EXCEED_DEPOSIT', message: `Deductions exceed the deposit held by ${p.currency} ${s.shortfall}.` });
      if (s.unpaidAfterSettlement > 0 && !dto.acknowledgeDues)
        throw new BadRequestException({ code: 'DUES_PENDING', message: `${p.currency} ${s.unpaidAfterSettlement} is still unpaid. Collect it, apply the deposit, or confirm that it stays on record as a receivable.` });
      const refund = dto.refundAmount ?? s.refundDue;
      if (toMinor(refund) > toMinor(s.refundDue)) throw new BadRequestException({ code: 'REFUND_TOO_HIGH', message: `Refund cannot exceed ${p.currency} ${s.refundDue}.` });
      const forfeit = toMinor(s.refundDue) - toMinor(refund);
      if (forfeit > 0 && !dto.forfeitReason?.trim()) throw new BadRequestException({ code: 'FORFEIT_REASON_REQUIRED', message: 'Explain why part of the balance is not refunded (no silent forfeiture).' });

      const L = (kind: string, bucket: string, amount: number, reason: string, refId?: string) => em.save(em.create(LedgerEntry, { propertyId: p.id, stayId: stay.id, userId: stay.residentId, kind, bucket, amount, reason, refId, actorId: actor.id }));
      // apply credits (advance/prepayment) to dues first, then deposit if requested — each as its own ledger entry
      let credit = { BOOKING_ADVANCE: s._advance, PREPAYMENT: s._prepay } as Record<string, number>;
      for (const b of s._bills) {
        let due = toMinor(b.total) - toMinor(b.paid);
        for (const bucket of ['BOOKING_ADVANCE', 'PREPAYMENT']) {
          const use = Math.min(due, credit[bucket]); if (use > 0) { await L('APPLIED_TO_BILL', bucket, -fromMinor(use), `Final settlement → ${b.number}`, b.id); credit[bucket] -= use; due -= use; }
        }
        if (dto.applyDepositToDues && due > 0) { const use = Math.min(due, s._depositHeld); if (use > 0) { await L('APPLIED_TO_BILL', 'SECURITY_DEPOSIT', -fromMinor(use), `Final settlement → ${b.number}`, b.id); s._depositHeld -= use; due -= use; } }
        await (await import('./billing.service')).recomputeBill(em, b.id);
      }
      for (const d of dto.deductions || []) await L('DEDUCTION', 'SECURITY_DEPOSIT', -d.amount, d.reason);
      // refund / forfeiture
      let toRefund = toMinor(refund);
      for (const bucket of ['SECURITY_DEPOSIT', 'BOOKING_ADVANCE', 'PREPAYMENT']) {
        const bal = toMinor(await ledgerBalance(em, p.id, stay, bucket));
        if (bal <= 0) continue;
        const r = Math.min(bal, toRefund);
        if (r > 0) { await L('REFUND', bucket, -fromMinor(r), 'Refund at checkout'); toRefund -= r; }
        const rest = bal - r;
        if (rest > 0) await L('ADJUSTMENT', bucket, -fromMinor(rest), `Retained at checkout: ${dto.forfeitReason}`);
      }
      // physical checkout
      stay.status = 'CHECKED_OUT'; stay.checkOutAt = new Date(); stay.keyReturned = !!dto.keyReturned; stay.checkoutNotes = dto.notes ?? null;
      await em.save(stay);
      await em.query(`UPDATE bed_allocation SET "endDate" = CASE WHEN "startDate" <= CURRENT_DATE THEN LEAST(COALESCE("endDate", CURRENT_DATE), CURRENT_DATE) ELSE "endDate" END, status = 'RELEASED' WHERE "stayId" = $1 AND status = 'ACTIVE'`, [stay.id]);
      await em.update(TransferRequest, { stayId: stay.id, status: In(['PENDING', 'APPROVED']) as any }, { status: 'CANCELLED' });
      // A bed is not vacant until cleaning is cleared (SRS 16.31)
      const bed = await em.findOneOrFail(Bed, { where: { id: stay.bedId } });
      bed.status = 'CLEANING_HOLD'; bed.availableOn = null; await em.save(bed);
      await em.save(em.create(HousekeepingTask, { propertyId: p.id, title: `Clean & inspect after checkout — bed ${bed.label}`, area: 'ROOM', roomId: bed.roomId, bedId: bed.id, priority: 'HIGH', dueAt: new Date(Date.now() + 24 * 3600_000), note: 'Auto-created at checkout. Completing this releases the bed.' }));
      await em.update(MoveOutRequest, { stayId: stay.id, status: In(['PENDING', 'APPROVED']) as any }, { status: 'COMPLETED', settlement: <any>{ ...Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('_'))), refund, forfeited: fromMinor(forfeit), forfeitReason: dto.forfeitReason } } as any);
      await em.update(User, { id: stay.residentId }, { role: 'PROSPECT' });
      await this.audit.log(actor, 'CHECK_OUT', 'Stay', stay.id, { propertyId: p.id, summary: { refund, deductions: dto.deductions, forfeited: fromMinor(forfeit) }, reason: dto.forfeitReason, em });
      await this.notify.to(stay.residentId, 'Checked out', `Thanks for staying with ${p.name}. Final refund: ${p.currency} ${refund}.`, '/', em);
      return { stay, settlement: Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('_'))), refund, forfeited: fromMinor(forfeit) };
    });
  }
}
import { In } from 'typeorm';
