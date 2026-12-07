import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { Bed, BedAllocation, Floor, Property, Room, StaffMembership, User } from '../entities';
import { STAFF_TEMPLATES, PERMISSIONS } from '../common/constants';
import { AuditService, NotifyService } from '../common/services';
import { MailService } from '../common/mail.service';
import { bedAvailability } from '../common/vacancy';
import { today } from '../common/util';
import * as D from './dto';

@Injectable()
export class InventoryService {
  constructor(
    private ds: DataSource, private audit: AuditService, private mail: MailService, private notify: NotifyService,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(Floor) private floors: Repository<Floor>,
    @InjectRepository(Room) private rooms: Repository<Room>,
    @InjectRepository(Bed) private beds: Repository<Bed>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(StaffMembership) private members: Repository<StaffMembership>,
  ) {}

  // ---- profile & settings ----
  async getProperty(p: Property, isOwner: boolean) {
    const { receiptSeq, billSeq, ...rest } = p as any;
    if (!isOwner) { delete rest.payInstructions; }
    return rest;
  }
  async updateProfile(p: Property, dto: D.UpdatePropertyDto, actor: User) {
    if (dto.listed === true) {
      const bedCount = await this.beds.count({ where: { propertyId: p.id, archived: false } });
      if (p.status !== 'ACTIVE') throw new BadRequestException({ code: 'NOT_PUBLISHABLE', message: 'Only active properties can be published.' });
      if (!bedCount) throw new BadRequestException({ code: 'NOT_PUBLISHABLE', message: 'Add at least one room and bed before publishing.' });
    }
    Object.assign(p, dto);
    await this.props.save(p);
    await this.audit.log(actor, 'PROPERTY_PROFILE_UPDATED', 'Property', p.id, { propertyId: p.id, summary: dto });
    return this.getProperty(p, true);
  }
  async updateSettings(p: Property, dto: D.SettingsDto, actor: User) {
    // Settings only influence future bills: issued bills keep their snapshot (SRS 8.5, 16.32).
    Object.assign(p, dto);
    await this.props.save(p);
    await this.audit.log(actor, 'PROPERTY_SETTINGS_UPDATED', 'Property', p.id, { propertyId: p.id, summary: dto });
    return this.getProperty(p, true);
  }

  // ---- inventory ----
  async tree(p: Property) {
    const [floors, rooms, beds] = await Promise.all([
      this.floors.find({ where: { propertyId: p.id }, order: { position: 'ASC', name: 'ASC' } }),
      this.rooms.find({ where: { propertyId: p.id }, order: { number: 'ASC' } }),
      this.beds.find({ where: { propertyId: p.id }, order: { label: 'ASC' } }),
    ]);
    const avail = await bedAvailability(this.ds.manager, p.id, today());
    // current occupant (staff-facing only)
    const occ = await this.ds.query(
      `SELECT s."bedId", s.id AS "stayId", u.name, s.status FROM stay s JOIN "user" u ON u.id = s."residentId"
       WHERE s."propertyId" = $1 AND s.status IN ('CHECKED_IN','ACTIVE','MOVE_OUT_REQUESTED')`, [p.id]);
    const bedView = (b: Bed) => {
      const a = avail.find((x) => x.id === b.id);
      const o = occ.find((x) => x.bedId === b.id);
      return { id: b.id, label: b.label, status: b.status, archived: b.archived, state: a?.state, availableOn: a?.availableOn, resident: o ? { stayId: o.stayId, name: o.name } : null };
    };
    return {
      floors,
      rooms: rooms.map((r) => ({ ...r, beds: beds.filter((b) => b.roomId === r.id).map(bedView) })),
    };
  }
  availability(p: Property, date?: string) { return bedAvailability(this.ds.manager, p.id, date || today()); }

  createFloor(p: Property, dto: D.FloorDto) { return this.floors.save(this.floors.create({ ...dto, propertyId: p.id })); }
  async updateFloor(p: Property, id: string, dto: D.FloorDto) {
    const f = await this.floors.findOne({ where: { id, propertyId: p.id } });
    if (!f) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Floor not found.' });
    return this.floors.save(Object.assign(f, dto));
  }

  async createRoom(p: Property, dto: D.RoomDto, actor: User) {
    return this.ds.transaction(async (em) => {
      if (dto.floorId && !(await em.findOne(Floor, { where: { id: dto.floorId, propertyId: p.id } })))
        throw new BadRequestException({ code: 'BAD_FLOOR', message: 'Floor not found in this property.' });
      if (await em.findOne(Room, { where: { propertyId: p.id, number: dto.number } }))
        throw new ConflictException({ code: 'ROOM_EXISTS', message: `Room ${dto.number} already exists.` });
      const room = await em.save(em.create(Room, { propertyId: p.id, floorId: dto.floorId ?? null, number: dto.number, type: dto.type || (dto.capacity === 1 ? 'SINGLE' : 'SHARED'), capacity: dto.capacity, rent: dto.rent, amenities: dto.amenities || [] }));
      const beds = Array.from({ length: dto.capacity }, (_, i) => em.create(Bed, { propertyId: p.id, roomId: room.id, label: String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '') }));
      await em.save(beds);
      await this.audit.log(actor, 'ROOM_CREATED', 'Room', room.id, { propertyId: p.id, em });
      return { ...room, beds };
    });
  }
  async updateRoom(p: Property, id: string, dto: D.UpdateRoomDto, actor: User) {
    const r = await this.rooms.findOne({ where: { id, propertyId: p.id } });
    if (!r) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    if (dto.archived === true) await this.assertNoDependencies(p.id, { roomId: id });
    Object.assign(r, dto);
    if (dto.archived === true) await this.beds.update({ roomId: id }, { archived: true });
    await this.rooms.save(r);
    await this.audit.log(actor, 'ROOM_UPDATED', 'Room', id, { propertyId: p.id, summary: dto });
    return r;
  }
  async createBed(p: Property, dto: D.BedDto, actor: User) {
    const room = await this.rooms.findOne({ where: { id: dto.roomId, propertyId: p.id } });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    if (await this.beds.findOne({ where: { roomId: room.id, label: dto.label } })) throw new ConflictException({ code: 'BED_EXISTS', message: 'A bed with this label already exists in the room.' });
    const bed = await this.beds.save(this.beds.create({ propertyId: p.id, roomId: room.id, label: dto.label }));
    room.capacity = (await this.beds.count({ where: { roomId: room.id, archived: false } }));
    await this.rooms.save(room);
    await this.audit.log(actor, 'BED_CREATED', 'Bed', bed.id, { propertyId: p.id });
    return bed;
  }
  async updateBed(p: Property, id: string, dto: D.UpdateBedDto, actor: User) {
    const bed = await this.beds.findOne({ where: { id, propertyId: p.id } });
    if (!bed) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bed not found.' });
    if (dto.archived === true) await this.assertNoDependencies(p.id, { bedId: id });
    if (dto.status) {
      if (['OCCUPIED', 'RESERVED'].includes(bed.status)) throw new BadRequestException({ code: 'BED_IN_USE', message: 'This bed has a resident or reservation. Check them out or cancel the reservation first.' });
      if (dto.status === 'VACANT') {
        const pendingClean = await this.ds.query(`SELECT 1 FROM housekeeping_task WHERE "bedId" = $1 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS') LIMIT 1`, [id]);
        if (pendingClean.length && !dto.reason) throw new BadRequestException({ code: 'CLEANING_PENDING', message: 'A cleaning task is still open for this bed. Complete it, or give a reason to release the hold.' });
        await this.ds.query(`UPDATE housekeeping_task SET status='CANCELLED' WHERE "bedId" = $1 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS')`, [id]);
      }
      bed.status = dto.status;
    }
    if (dto.label) bed.label = dto.label;
    if (dto.archived !== undefined) bed.archived = dto.archived;
    await this.beds.save(bed);
    await this.audit.log(actor, 'BED_UPDATED', 'Bed', id, { propertyId: p.id, reason: dto.reason, summary: dto });
    return bed;
  }
  /** Rooms/beds with history are archived, not deleted; but cannot be archived while occupied/reserved. */
  private async assertNoDependencies(propertyId: string, by: { roomId?: string; bedId?: string }) {
    const rows = await this.ds.query(
      `SELECT 1 FROM bed_allocation a JOIN bed b ON b.id = a."bedId"
       WHERE b."propertyId" = $1 AND a.status = 'ACTIVE' AND ($2::uuid IS NULL OR b."roomId" = $2) AND ($3::uuid IS NULL OR b.id = $3)
         AND COALESCE(a."endDate",'infinity'::date) > CURRENT_DATE LIMIT 1`, [propertyId, by.roomId ?? null, by.bedId ?? null]);
    if (rows.length) throw new BadRequestException({ code: 'HAS_ACTIVE_ALLOCATION', message: 'Cannot archive: a resident or reservation is still linked.' });
  }

  // ---- staff ----
  async listStaff(p: Property) {
    const ms = await this.members.find({ where: { propertyId: p.id }, order: { createdAt: 'ASC' } });
    const us = ms.length ? await this.users.findByIds(ms.map((m) => m.userId)) : [];
    return ms.map((m) => { const u = us.find((x) => x.id === m.userId); return { id: m.id, userId: m.userId, name: u?.name, email: u?.email, phone: u?.phone, template: m.template, permissions: m.permissions, status: m.status, createdAt: m.createdAt }; });
  }
  async addStaff(p: Property, dto: D.StaffDto, owner: User) {
    const perms = this.resolvePerms(dto.template, dto.permissions);
    const email = dto.email.toLowerCase();
    let user = await this.users.findOne({ where: { email } });
    let tempPassword: string | undefined;
    if (user) {
      if (user.role !== 'STAFF') throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'This email already belongs to a non-staff account.' });
    } else {
      tempPassword = dto.tempPassword || randomBytes(5).toString('hex');
      user = await this.users.save(this.users.create({ email, name: dto.name, phone: dto.phone, role: 'STAFF', status: 'ACTIVE', passwordHash: await bcrypt.hash(tempPassword, 11) }));
    }
    if (await this.members.findOne({ where: { userId: user.id, propertyId: p.id } })) throw new ConflictException({ code: 'ALREADY_STAFF', message: 'This person is already on your staff list.' });
    const m = await this.members.save(this.members.create({ userId: user.id, propertyId: p.id, template: dto.template, permissions: perms, invitedById: owner.id }));
    await this.audit.log(owner, 'STAFF_ADDED', 'StaffMembership', m.id, { propertyId: p.id, summary: { template: dto.template, perms } });
    const role = dto.template.charAt(0) + dto.template.slice(1).toLowerCase();
    if (tempPassword) await this.mail.sendSetPassword(user, `${owner.name} added you to the team at ${p.name} (${role}).`);
    else await this.notify.to(user.id, 'You were added to a property', `${owner.name} added you to the team at ${p.name} (${role}).`, '/');
    return { id: m.id, userId: user.id, email, tempPassword };
  }
  private resolvePerms(template: string, custom?: string[]) {
    if (template === 'CUSTOM') {
      const bad = (custom || []).filter((x) => !(PERMISSIONS as readonly string[]).includes(x));
      if (bad.length) throw new BadRequestException({ code: 'BAD_PERMISSION', message: `Unknown permission: ${bad.join(', ')}` });
      return custom || [];
    }
    return STAFF_TEMPLATES[template] || [];
  }
  async updateStaff(p: Property, id: string, dto: D.UpdateStaffDto, owner: User) {
    const m = await this.members.findOne({ where: { id, propertyId: p.id } });
    if (!m) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Staff member not found.' });
    if (dto.template) { m.template = dto.template; m.permissions = this.resolvePerms(dto.template, dto.permissions); }
    else if (dto.permissions) { m.template = 'CUSTOM'; m.permissions = this.resolvePerms('CUSTOM', dto.permissions); }
    if (dto.status) { m.status = dto.status; if (dto.status === 'REVOKED') m.revokedAt = new Date(); }
    await this.members.save(m);
    await this.audit.log(owner, 'STAFF_UPDATED', 'StaffMembership', id, { propertyId: p.id, summary: dto });
    return m;
  }
}
