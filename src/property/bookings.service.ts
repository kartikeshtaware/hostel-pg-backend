import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Bed, BedAllocation, BookingRequest, FileRecord, Payment, Property, Room, Stay, User } from '../entities';
import { AuditService, NotifyService } from '../common/services';
import { FilesService } from '../files/files.service';
import { addDays, assertDate, pageOf, paged, today } from '../common/util';
import { bedAvailability } from '../common/vacancy';
import * as D from './dto';

export async function releaseReservation(em: EntityManager, bookingId: string) {
  const allocs = await em.find(BedAllocation, { where: { bookingId, kind: 'RESERVATION', status: 'ACTIVE' } });
  for (const a of allocs) {
    a.status = 'RELEASED'; await em.save(a);
    const other = await em.count(BedAllocation, { where: { bedId: a.bedId, status: 'ACTIVE', kind: 'RESERVATION' } });
    const bed = await em.findOne(Bed, { where: { id: a.bedId } });
    if (bed && bed.status === 'RESERVED' && !other) { bed.status = 'VACANT'; await em.save(bed); }
  }
}

@Injectable()
export class BookingsService {
  constructor(
    private ds: DataSource, private audit: AuditService, private notify: NotifyService, private files: FilesService,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(BookingRequest) private bookings: Repository<BookingRequest>,
    @InjectRepository(Payment) private payments: Repository<Payment>,
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  // ============ Public discovery (no PII) ============
  async publicList(q: any) {
    const p = pageOf(q, 50);
    const date = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : today();
    const params: any[] = [date];
    const where: string[] = [`p.listed = true`, `p.status = 'ACTIVE'`];
    const add = (sql: string, v: any) => { params.push(v); where.push(sql.split('#').join('$' + params.length)); };
    if (q.q) add(`(p.name ILIKE # OR p.city ILIKE # OR p.address ILIKE #)`, `%${q.q}%`);
    if (q.city) add(`p.city ILIKE #`, `%${q.city}%`);
    if (q.gender && q.gender !== 'ANY') add(`p."genderType" IN ('ANY', #)`, q.gender);
    if (q.amenities) { const a = String(q.amenities).split(',').filter(Boolean); if (a.length) add(`p.amenities @> #::text[]`, a); }
    const sqlWhere = where.join(' AND ');
    const rent = [q.minRent ? Number(q.minRent) : null, q.maxRent ? Number(q.maxRent) : null];
    const sharing = q.sharing ? parseInt(q.sharing, 10) : null;
    params.push(rent[0], rent[1], sharing);
    const iMin = params.length - 2, iMax = params.length - 1, iSh = params.length;
    const rows = await this.ds.query(
      `WITH av AS (
         SELECT b."propertyId", r.rent, r.capacity, b.id FROM bed b JOIN room r ON r.id = b."roomId"
         WHERE b.archived = false AND r.archived = false AND b.status <> 'OUT_OF_SERVICE'
           AND NOT (b.status = 'CLEANING_HOLD' AND $1::date <= CURRENT_DATE)
           AND NOT EXISTS (SELECT 1 FROM bed_allocation a WHERE a."bedId" = b.id AND a.status='ACTIVE'
               AND daterange(a."startDate", COALESCE(a."endDate",'infinity'::date),'[)') && daterange($1::date,'infinity'::date,'[)'))
           AND ($${iMin}::numeric IS NULL OR r.rent >= $${iMin}) AND ($${iMax}::numeric IS NULL OR r.rent <= $${iMax})
           AND ($${iSh}::int IS NULL OR r.capacity = $${iSh})
       )
       SELECT p.id, p.name, p.city, p.address, p.type, p."genderType", p.amenities, p."coverFileId", p."bookingAdvance",
              COUNT(av.id)::int AS "availableBeds", MIN(av.rent) AS "rentFrom", MAX(av.rent) AS "rentTo",
              COUNT(*) OVER() AS total
       FROM property p LEFT JOIN av ON av."propertyId" = p.id
       WHERE ${sqlWhere} ${q.onlyAvailable === 'true' || rent[0] != null || rent[1] != null || sharing ? 'AND av.id IS NOT NULL' : ''}
       GROUP BY p.id ORDER BY COUNT(av.id) DESC, p.name LIMIT ${p.limit} OFFSET ${p.skip}`, params);
    const total = rows.length ? parseInt(rows[0].total, 10) : 0;
    const data = rows.map((r) => ({ id: r.id, name: r.name, city: r.city, address: r.address, type: r.type, genderType: r.genderType, amenities: r.amenities, availableBeds: r.availableBeds, rentFrom: r.rentFrom != null ? +r.rentFrom : null, rentTo: r.rentTo != null ? +r.rentTo : null, coverUrl: r.coverFileId ? this.files.publicUrl(r.coverFileId) : null }));
    return paged(data, total, p);
  }

  async publicDetail(id: string, date?: string) {
    const prop = await this.props.findOne({ where: { id, listed: true, status: 'ACTIVE' } });
    if (!prop) throw new NotFoundException({ code: 'NOT_FOUND', message: 'This property is not available.' });
    const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today();
    const [beds, media] = await Promise.all([bedAvailability(this.ds.manager, id, d), this.files.listPropertyMedia(id)]);
    const byRoom = new Map<string, any>();
    for (const b of beds) {
      if (!byRoom.has(b.roomId)) byRoom.set(b.roomId, { id: b.roomId, number: b.roomNumber, floor: b.floorName, type: b.roomType, capacity: b.capacity, rent: b.rent, amenities: b.amenities, beds: [] });
      byRoom.get(b.roomId).beds.push({ id: b.id, label: b.label, state: b.state, availableOn: b.availableOn });
    }
    const wa = (prop.whatsapp || '').replace(/\D/g, '');
    return {
      id: prop.id, name: prop.name, type: prop.type, genderType: prop.genderType, address: prop.address, city: prop.city, latitude: prop.latitude, longitude: prop.longitude,
      description: prop.description, amenities: prop.amenities, rules: prop.rules, phone: prop.phone, whatsappLink: wa ? `https://wa.me/${wa}` : null,
      gallery: media.filter((m) => m.isPublic).map((m) => ({ id: m.id, url: this.files.publicUrl(m.id) })),
      terms: { bookingAdvance: prop.bookingAdvance, depositMonths: prop.depositMonths, cancellationRule: prop.cancellationRule, noticeDays: prop.noticeDays, rentFrequency: prop.rentFrequency, currency: prop.currency, reservationHours: prop.reservationHours },
      availableBeds: beds.filter((b) => b.state === 'AVAILABLE').length,
      rooms: [...byRoom.values()],
    };
  }

  // ============ Prospect side ============
  async create(user: User, dto: { propertyId: string; moveInDate: string; sharing?: number; bedId?: string; contactPhone: string; message?: string }) {
    if (user.role !== 'PROSPECT') throw new ForbiddenException({ code: 'NOT_PROSPECT', message: 'Only prospective residents can submit booking requests.' });
    assertDate(dto.moveInDate, 'moveInDate');
    if (dto.moveInDate < today()) throw new BadRequestException({ code: 'PAST_DATE', message: 'Move-in date cannot be in the past.' });
    const prop = await this.props.findOne({ where: { id: dto.propertyId, listed: true, status: 'ACTIVE' } });
    if (!prop) throw new NotFoundException({ code: 'NOT_FOUND', message: 'This property is not available.' });
    const dupe = await this.bookings.createQueryBuilder('b').where("b.userId = :u AND b.propertyId = :p AND b.status IN ('PENDING','APPROVED','AWAITING_PAYMENT','CONFIRMED')", { u: user.id, p: prop.id }).getCount();
    if (dupe) throw new ConflictException({ code: 'BOOKING_EXISTS', message: 'You already have an open request for this property.' });
    if (dto.bedId) {
      const av = await bedAvailability(this.ds.manager, prop.id, dto.moveInDate);
      const bed = av.find((b) => b.id === dto.bedId);
      if (!bed || bed.state !== 'AVAILABLE') throw new ConflictException({ code: 'BED_UNAVAILABLE', message: 'That bed is not available for your move-in date. Pick another or leave it for the owner to assign.' });
    }
    const b = await this.bookings.save(this.bookings.create({ propertyId: prop.id, userId: user.id, moveInDate: dto.moveInDate, sharing: dto.sharing ?? null, preferredBedId: dto.bedId ?? null, contactPhone: dto.contactPhone, message: dto.message, status: 'PENDING' }));
    await this.notifyProperty(prop, 'New booking request', `${user.name} requested a bed from ${dto.moveInDate}.`, '/bookings');
    return b;
  }
  private async notifyProperty(prop: Property, title: string, body: string, link: string) {
    const staff = await this.ds.query(`SELECT "userId" FROM staff_membership WHERE "propertyId" = $1 AND status='ACTIVE' AND 'bookings' = ANY(permissions)`, [prop.id]);
    await this.notify.to([prop.ownerId, ...staff.map((s) => s.userId)], title, body, link);
  }

  async mine(user: User) {
    const rows = await this.bookings.find({ where: { userId: user.id }, order: { createdAt: 'DESC' } });
    const props = rows.length ? await this.props.findByIds([...new Set(rows.map((r) => r.propertyId))]) : [];
    const beds = rows.filter((r) => r.bedId).length ? await this.ds.query(`SELECT b.id, b.label, r.number FROM bed b JOIN room r ON r.id=b."roomId" WHERE b.id = ANY($1)`, [rows.filter((r) => r.bedId).map((r) => r.bedId)]) : [];
    const pays = rows.length ? await this.payments.createQueryBuilder('p').where('p.bookingId IN (:...ids)', { ids: rows.map((r) => r.id) }).getMany() : [];
    return rows.map((r) => {
      const p = props.find((x) => x.id === r.propertyId);
      const bed = beds.find((x) => x.id === r.bedId);
      const wa = (p?.whatsapp || '').replace(/\D/g, '');
      return { ...r, property: p && { id: p.id, name: p.name, city: p.city, phone: p.phone, whatsappLink: wa ? `https://wa.me/${wa}` : null, payInstructions: ['APPROVED', 'AWAITING_PAYMENT', 'CONFIRMED'].includes(r.status) ? p.payInstructions : undefined, cancellationRule: p.cancellationRule, currency: p.currency }, bedLabel: bed ? `Room ${bed.number} · Bed ${bed.label}` : null, payments: pays.filter((x) => x.bookingId === r.id).map((x) => ({ id: x.id, status: x.status, claimedAmount: x.claimedAmount, verifiedAmount: x.verifiedAmount, mode: x.mode, createdAt: x.createdAt, receiptNo: x.receiptNo })) };
    });
  }

  private async own(user: User, id: string) {
    const b = await this.bookings.findOne({ where: { id, userId: user.id } });
    if (!b) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' });
    return b;
  }

  async accept(user: User, id: string) {
    return this.ds.transaction(async (em) => {
      const b = await em.findOne(BookingRequest, { where: { id, userId: user.id }, lock: { mode: 'pessimistic_write' } });
      if (!b) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' });
      if (b.status !== 'APPROVED') throw new BadRequestException({ code: 'BAD_STATE', message: 'There is no offer to accept for this request.' });
      if (b.reservedUntil && b.reservedUntil < new Date()) throw new BadRequestException({ code: 'OFFER_EXPIRED', message: 'This offer has expired. Please submit a new request.' });
      const prop = await em.findOneOrFail(Property, { where: { id: b.propertyId } });
      if (b.advanceAmount > 0) { b.status = 'AWAITING_PAYMENT'; b.reservedUntil = new Date(Date.now() + prop.reservationHours * 3600_000); }
      else { b.status = 'CONFIRMED'; b.reservedUntil = new Date(new Date(addDays(b.moveInDate, 2) + 'T23:59:59Z')); }
      await em.save(b);
      await this.notifyProperty(prop, 'Offer accepted', `${user.name} accepted the offer.`, '/bookings');
      return b;
    });
  }

  async cancel(user: User, id: string) {
    return this.ds.transaction(async (em) => {
      const b = await em.findOne(BookingRequest, { where: { id, userId: user.id }, lock: { mode: 'pessimistic_write' } });
      if (!b) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' });
      if (!['PENDING', 'APPROVED', 'AWAITING_PAYMENT', 'CONFIRMED'].includes(b.status)) throw new BadRequestException({ code: 'BAD_STATE', message: 'This request can no longer be cancelled.' });
      b.status = 'CANCELLED'; await em.save(b);
      await releaseReservation(em, b.id);
      const prop = await em.findOneOrFail(Property, { where: { id: b.propertyId } });
      await this.notifyProperty(prop, 'Booking cancelled', `${user.name} cancelled their request.${b.advancePaid ? ' An advance was paid — review refund per your cancellation policy.' : ''}`, '/bookings');
      return { ...b, refundPolicy: b.advancePaid ? prop.cancellationRule : undefined };
    });
  }

  // ============ Owner / staff side ============
  async list(p: Property, q: any) {
    const pg = pageOf(q);
    const qb = this.bookings.createQueryBuilder('b').where('b.propertyId = :p', { p: p.id }).orderBy('b.createdAt', 'DESC').skip(pg.skip).take(pg.take);
    if (q.status) qb.andWhere('b.status = :s', { s: q.status });
    const [rows, total] = await qb.getManyAndCount();
    const us = rows.length ? await this.users.findByIds([...new Set(rows.map((r) => r.userId))]) : [];
    const beds = rows.filter((r) => r.bedId || r.preferredBedId).length ? await this.ds.query(`SELECT b.id, b.label, r.number FROM bed b JOIN room r ON r.id=b."roomId" WHERE b.id = ANY($1)`, [rows.flatMap((r) => [r.bedId, r.preferredBedId]).filter(Boolean)]) : [];
    const lbl = (id) => { const b = beds.find((x) => x.id === id); return b ? `Room ${b.number} · Bed ${b.label}` : null; };
    return paged(rows.map((r) => { const u = us.find((x) => x.id === r.userId); return { ...r, name: u?.name, email: u?.email, bedLabel: lbl(r.bedId), preferredBedLabel: lbl(r.preferredBedId) }; }), total, pg);
  }

  async decide(p: Property, id: string, dto: D.DecisionDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const b = await em.findOne(BookingRequest, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!b) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Booking not found.' });
      if (dto.decision === 'REJECT') {
        if (!['PENDING', 'APPROVED', 'AWAITING_PAYMENT'].includes(b.status)) throw new BadRequestException({ code: 'BAD_STATE', message: 'This request cannot be rejected now.' });
        if (!dto.note?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Please give the applicant a short reason.' });
        b.status = 'REJECTED'; b.ownerNote = dto.note; b.decidedById = actor.id;
        await em.save(b); await releaseReservation(em, b.id);
        await this.notify.to(b.userId, 'Booking update', `${p.name}: your request was not accepted. ${dto.note}`, '/my-bookings', em);
      } else {
        if (!['PENDING', 'APPROVED'].includes(b.status)) throw new BadRequestException({ code: 'BAD_STATE', message: 'This request cannot be approved now.' });
        if (!dto.bedId) throw new BadRequestException({ code: 'BED_REQUIRED', message: 'Choose a bed to offer.' });
        await releaseReservation(em, b.id); // re-offer replaces the previous hold
        await em.query(`SELECT id FROM bed WHERE id = $1 AND "propertyId" = $2 FOR UPDATE`, [dto.bedId, p.id]);
        const bed = await em.findOne(Bed, { where: { id: dto.bedId, propertyId: p.id } });
        if (!bed || bed.archived) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bed not found.' });
        const av = (await bedAvailability(em, p.id, b.moveInDate)).find((x) => x.id === bed.id);
        if (!av || av.state === 'UNAVAILABLE') throw new ConflictException({ code: 'BED_UNAVAILABLE', message: 'That bed is not available for the requested date.' });
        const room = await em.findOneOrFail(Room, { where: { id: bed.roomId } });
        b.bedId = bed.id; b.quotedRent = dto.quotedRent ?? room.rent; b.advanceAmount = dto.advanceAmount ?? p.bookingAdvance;
        b.status = 'APPROVED'; b.ownerNote = dto.note ?? null; b.decidedById = actor.id;
        b.reservedUntil = new Date(Date.now() + p.reservationHours * 3600_000);
        await em.save(b);
        await em.save(em.create(BedAllocation, { bedId: bed.id, kind: 'RESERVATION', startDate: b.moveInDate, endDate: null, bookingId: b.id, note: 'Booking hold' })); // DB exclusion constraint guards races
        if (bed.status === 'VACANT') { bed.status = 'RESERVED'; await em.save(bed); }
        await this.notify.to(b.userId, 'Booking offer', `${p.name}: Room ${room.number} bed ${bed.label} at ${p.currency} ${b.quotedRent}/month, advance ${b.advanceAmount}. Open My Bookings to accept.`, '/my-bookings', em);
      }
      await this.audit.log(actor, 'BOOKING_' + dto.decision, 'BookingRequest', id, { propertyId: p.id, reason: dto.note, summary: { bedId: dto.bedId, rent: dto.quotedRent, advance: dto.advanceAmount }, em });
      return b;
    });
  }

  /** Release expired holds (SRS 16.30). Called by the scheduler and lazily before availability-sensitive calls. */
  async expireReservations() {
    return this.ds.transaction(async (em) => {
      const due = await em.createQueryBuilder(BookingRequest, 'b').setLock('pessimistic_write').where("b.status IN ('APPROVED','AWAITING_PAYMENT','CONFIRMED') AND b.reservedUntil < now()").getMany();
      for (const b of due) {
        b.status = 'EXPIRED'; await em.save(b); await releaseReservation(em, b.id);
        await this.notify.to(b.userId, 'Booking expired', 'Your bed hold expired. You can submit a new request anytime.', '/my-bookings', em);
      }
      return due.length;
    });
  }

  async submitAdvance(user: User, id: string, dto: { mode: string; reference?: string; amount?: number; proofFileId?: string; idempotencyKey?: string; note?: string }, payments: any) {
    const b = await this.own(user, id);
    if (!['AWAITING_PAYMENT', 'APPROVED'].includes(b.status)) throw new BadRequestException({ code: 'BAD_STATE', message: 'No advance is due for this request.' });
    if (b.status === 'APPROVED') throw new BadRequestException({ code: 'ACCEPT_FIRST', message: 'Please accept the offer first.' });
    return payments.claim(user, { propertyId: b.propertyId, bookingId: b.id, category: 'BOOKING_ADVANCE', mode: dto.mode, amount: dto.amount ?? b.advanceAmount, reference: dto.reference, proofFileId: dto.proofFileId, idempotencyKey: dto.idempotencyKey, note: dto.note });
  }
}
