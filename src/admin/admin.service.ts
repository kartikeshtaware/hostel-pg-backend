import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { DataSource, ILike, Repository } from 'typeorm';
import {
  AdditionalPropertyRequest, AuditLog, Bed, FeatureRequest, OwnerApplication, Property, PropertyPurchase,
  Stay, SupportCase, SystemSetting, User,
} from '../entities';
import { AuditService, NotifyService } from '../common/services';
import { MailService } from '../common/mail.service';
import { ISSUE_CATEGORIES, OPEN_STAY } from '../common/constants';
import { addMonths, csv, pageOf, paged, today } from '../common/util';
import * as D from './admin.dto';

@Injectable()
export class AdminService {
  constructor(
    private ds: DataSource, private audit: AuditService, private notify: NotifyService, private mail: MailService,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(OwnerApplication) private apps: Repository<OwnerApplication>,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(PropertyPurchase) private purchases: Repository<PropertyPurchase>,
    @InjectRepository(AdditionalPropertyRequest) private addl: Repository<AdditionalPropertyRequest>,
    @InjectRepository(FeatureRequest) private features: Repository<FeatureRequest>,
    @InjectRepository(SupportCase) private cases: Repository<SupportCase>,
    @InjectRepository(AuditLog) private logs: Repository<AuditLog>,
    @InjectRepository(SystemSetting) private settings: Repository<SystemSetting>,
  ) {}

  async dashboard() {
    const [pendingApps, activeOwners, activeProps, addlPending, featuresOpen, supportOpen] = await Promise.all([
      this.apps.count({ where: [{ status: 'PENDING' }, { status: 'UNDER_REVIEW' }] }),
      this.users.count({ where: { role: 'OWNER', status: 'ACTIVE' } }),
      this.props.count({ where: { status: 'ACTIVE' } }),
      this.addl.count({ where: { status: 'PENDING' } }),
      this.features.createQueryBuilder('f').where("f.status NOT IN ('DELIVERED','REJECTED')").getCount(),
      this.cases.createQueryBuilder('c').where("c.status IN ('OPEN','IN_PROGRESS')").getCount(),
    ]);
    const warranties = await this.warranties();
    const purchaseStats = await this.purchases.createQueryBuilder('p').select('p.paymentStatus', 'status').addSelect('COUNT(*)', 'count').addSelect('COALESCE(SUM(p.amount),0)', 'amount').groupBy('p.paymentStatus').getRawMany();
    const recent = await this.logs.find({ order: { createdAt: 'DESC' }, take: 8 });
    return {
      pendingApps, activeOwners, activeProps, addlPending, featuresOpen, supportOpen,
      warrantiesExpiring: warranties.filter((w) => w.status === 'EXPIRING_SOON').length,
      warrantiesActive: warranties.filter((w) => w.status === 'ACTIVE' || w.status === 'EXPIRING_SOON').length,
      purchaseStats: purchaseStats.map((r) => ({ status: r.status, count: +r.count, amount: +r.amount })), recent,
    };
  }

  // ---- owner applications ----
  async listApplications(q: any) {
    const p = pageOf(q);
    const qb = this.apps.createQueryBuilder('a').innerJoinAndMapOne('a.user', User, 'u', 'u.id = a.userId').orderBy('a.createdAt', 'DESC').skip(p.skip).take(p.take);
    if (q.status) qb.andWhere('a.status = :s', { s: q.status });
    if (q.q) qb.andWhere('(a.businessName ILIKE :q OR u.name ILIKE :q OR u.email ILIKE :q)', { q: `%${q.q}%` });
    const [rows, total] = await qb.getManyAndCount();
    return paged(rows, total, p);
  }
  async decideApplication(id: string, dto: D.DecisionDto, admin: User) {
    const app = await this.apps.findOne({ where: { id } });
    if (!app) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Application not found.' });
    const user = await this.users.findOneOrFail({ where: { id: app.userId } });
    if (['REJECT', 'SUSPEND'].includes(dto.decision) && !dto.reason?.trim())
      throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Please provide a reason.' });
    const map: any = { APPROVE: ['APPROVED', 'ACTIVE'], REJECT: ['REJECTED', 'REJECTED'], REVIEW: ['UNDER_REVIEW', 'PENDING'], SUSPEND: ['SUSPENDED', 'SUSPENDED'], REACTIVATE: ['APPROVED', 'ACTIVE'] };
    const [appStatus, userStatus] = map[dto.decision];
    app.status = appStatus; app.reviewReason = dto.reason ?? null; app.reviewerId = admin.id; app.reviewedAt = new Date();
    user.status = userStatus;
    await this.ds.transaction(async (em) => { await em.save(app); await em.save(user); });
    await this.audit.log(admin, 'OWNER_' + dto.decision, 'OwnerApplication', id, { reason: dto.reason });
    await this.notify.to(user.id, 'Application update', dto.decision === 'APPROVE' ? 'Your owner account is approved. Sign in to get started.' : `Your application status: ${appStatus}${dto.reason ? ' — ' + dto.reason : ''}`);
    return app;
  }

  async listOwners(q: any) {
    const p = pageOf(q);
    const qb = this.users.createQueryBuilder('u').where("u.role = 'OWNER'").orderBy('u.createdAt', 'DESC').skip(p.skip).take(p.take);
    if (q.q) qb.andWhere('(u.name ILIKE :q OR u.email ILIKE :q)', { q: `%${q.q}%` });
    const [rows, total] = await qb.getManyAndCount();
    const counts = rows.length ? await this.props.createQueryBuilder('p').select('p."ownerId"', 'ownerId').addSelect('COUNT(*)', 'n').where('p."ownerId" IN (:...ids)', { ids: rows.map((r) => r.id) }).groupBy('p."ownerId"').getRawMany() : [];
    return paged(rows.map((r) => ({ ...r, propertyCount: +(counts.find((c) => c.ownerId === r.id)?.n || 0) })), total, p);
  }

  // ---- purchases / entitlements / warranty ----
  async listPurchases(q: any) {
    const p = pageOf(q);
    const qb = this.purchases.createQueryBuilder('p').orderBy('p.createdAt', 'DESC').skip(p.skip).take(p.take);
    if (q.ownerId) qb.andWhere('p.ownerId = :o', { o: q.ownerId });
    if (q.unassigned === 'true') qb.andWhere('p.propertyId IS NULL');
    const [rows, total] = await qb.getManyAndCount();
    const owners = rows.length ? await this.users.findByIds([...new Set(rows.map((r) => r.ownerId))]) : [];
    const props = rows.filter((r) => r.propertyId).length ? await this.props.findByIds(rows.filter((r) => r.propertyId).map((r) => r.propertyId)) : [];
    return paged(rows.map((r) => ({ ...r, ownerName: owners.find((o) => o.id === r.ownerId)?.name, propertyName: props.find((x) => x.id === r.propertyId)?.name, warrantyStatus: this.warrantyStatus(r) })), total, p);
  }
  async createPurchase(dto: D.CreatePurchaseDto, admin: User) {
    const owner = await this.users.findOne({ where: { id: dto.ownerId, role: 'OWNER' } });
    if (!owner) throw new NotFoundException({ code: 'OWNER_NOT_FOUND', message: 'Owner not found.' });
    const row = await this.purchases.save(this.purchases.create({ ...dto, entitlementStatus: dto.paymentStatus === 'PAID' ? 'PAID' : 'PENDING_PAYMENT' }));
    await this.audit.log(admin, 'PURCHASE_CREATED', 'PropertyPurchase', row.id, { summary: { amount: dto.amount } });
    return row;
  }
  async updatePurchase(id: string, dto: D.UpdatePurchaseDto, admin: User) {
    const row = await this.purchases.findOne({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Purchase not found.' });
    Object.assign(row, dto);
    if (dto.paymentStatus === 'PAID' && row.entitlementStatus === 'PENDING_PAYMENT') row.entitlementStatus = 'PAID';
    if (dto.acceptanceDate) { row.warrantyStart = dto.acceptanceDate; row.warrantyEnd = addMonths(dto.acceptanceDate, 12); } // 1 year free bug-fixing (SRS 2.3)
    await this.purchases.save(row);
    await this.audit.log(admin, 'PURCHASE_UPDATED', 'PropertyPurchase', id, { summary: dto });
    return row;
  }
  warrantyStatus(p: PropertyPurchase): string {
    if (!p.warrantyStart || !p.warrantyEnd) return 'NOT_STARTED';
    const t = today();
    if (t > p.warrantyEnd) return 'EXPIRED';
    const soon = new Date(p.warrantyEnd + 'T00:00:00Z').getTime() - Date.now() < 45 * 86400000;
    return soon ? 'EXPIRING_SOON' : 'ACTIVE';
  }
  async warranties() {
    const rows = await this.purchases.find({ order: { warrantyEnd: 'ASC' } });
    const props = rows.filter((r) => r.propertyId).length ? await this.props.findByIds(rows.filter((r) => r.propertyId).map((r) => r.propertyId)) : [];
    return rows.map((r) => ({ id: r.id, propertyLabel: r.propertyLabel, propertyName: props.find((p) => p.id === r.propertyId)?.name, acceptanceDate: r.acceptanceDate, warrantyStart: r.warrantyStart, warrantyEnd: r.warrantyEnd, coveredScope: r.coveredScope, exclusions: r.exclusions, supportContact: r.supportContact, status: this.warrantyStatus(r) }));
  }

  // ---- properties ----
  async listProperties(q: any) {
    const p = pageOf(q);
    const qb = this.props.createQueryBuilder('p').orderBy('p.createdAt', 'DESC').skip(p.skip).take(p.take);
    if (q.q) qb.andWhere('(p.name ILIKE :q OR p.city ILIKE :q)', { q: `%${q.q}%` });
    if (q.status) qb.andWhere('p.status = :s', { s: q.status });
    const [rows, total] = await qb.getManyAndCount();
    const owners = rows.length ? await this.users.findByIds([...new Set(rows.map((r) => r.ownerId))]) : [];
    return paged(rows.map((r) => ({ id: r.id, name: r.name, city: r.city, status: r.status, listed: r.listed, ownerId: r.ownerId, ownerName: owners.find((o) => o.id === r.ownerId)?.name, createdAt: r.createdAt })), total, p);
  }
  /** Operational summary only — no resident PII (SRS 7.11). Access is audit-logged. */
  async propertySummary(id: string, admin: User) {
    const prop = await this.props.findOne({ where: { id } });
    if (!prop) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Property not found.' });
    const owner = await this.users.findOne({ where: { id: prop.ownerId } });
    const beds = await this.ds.getRepository(Bed).createQueryBuilder('b').select('b.status', 'status').addSelect('COUNT(*)', 'n').where('b.propertyId = :id AND b.archived = false', { id }).groupBy('b.status').getRawMany();
    const activeStays = await this.ds.getRepository(Stay).createQueryBuilder('s').where('s.propertyId = :id AND s.status IN (:...st)', { id, st: OPEN_STAY }).getCount();
    const purchase = await this.purchases.findOne({ where: { propertyId: id } });
    await this.audit.log(admin, 'ADMIN_VIEW_PROPERTY', 'Property', id, { propertyId: id });
    return { property: { id: prop.id, name: prop.name, city: prop.city, address: prop.address, status: prop.status, listed: prop.listed }, owner: owner && { id: owner.id, name: owner.name, email: owner.email, phone: owner.phone }, beds: beds.map((b) => ({ status: b.status, count: +b.n })), activeStays, purchase };
  }
  async createProperty(dto: D.CreatePropertyDto, admin: User) {
    return this.ds.transaction(async (em) => {
      const owner = await em.findOne(User, { where: { id: dto.ownerId, role: 'OWNER' } });
      if (!owner) throw new NotFoundException({ code: 'OWNER_NOT_FOUND', message: 'Owner not found.' });
      if (owner.status !== 'ACTIVE') throw new BadRequestException({ code: 'OWNER_NOT_APPROVED', message: 'The owner must be approved before a property can be assigned.' });
      const purchase = await em.findOne(PropertyPurchase, { where: { id: dto.purchaseId }, lock: { mode: 'pessimistic_write' } });
      if (!purchase || purchase.ownerId !== dto.ownerId) throw new NotFoundException({ code: 'PURCHASE_NOT_FOUND', message: 'Purchase record not found for this owner.' });
      if (purchase.propertyId) throw new ConflictException({ code: 'ENTITLEMENT_USED', message: 'This purchase already has a property assigned.' });
      if (purchase.paymentStatus !== 'PAID') throw new BadRequestException({ code: 'PAYMENT_REQUIRED', message: 'Mark the purchase as paid before creating the property.' });
      const prop = await em.save(em.create(Property, { ownerId: dto.ownerId, name: dto.name, address: dto.address, city: dto.city, type: dto.type || 'PG', phone: dto.phone || owner.phone, status: 'ACTIVE', listed: false }));
      purchase.propertyId = prop.id; purchase.entitlementStatus = 'ACTIVE';
      await em.save(purchase);
      await this.audit.log(admin, 'PROPERTY_CREATED_ASSIGNED', 'Property', prop.id, { propertyId: prop.id, summary: { ownerId: dto.ownerId, purchaseId: purchase.id }, em });
      await this.notify.to(owner.id, 'Your property is ready', `${prop.name} has been set up. Start by adding floors, rooms and beds.`, '/inventory', em);
      return prop;
    });
  }
  async setPropertyStatus(id: string, dto: D.PropertyStatusDto, admin: User) {
    const prop = await this.props.findOne({ where: { id } });
    if (!prop) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Property not found.' });
    prop.status = dto.status; if (dto.status !== 'ACTIVE') prop.listed = false;
    await this.props.save(prop);
    await this.audit.log(admin, 'PROPERTY_STATUS_' + dto.status, 'Property', id, { propertyId: id, reason: dto.reason });
    return prop;
  }

  // ---- additional property requests ----
  async listAddl(q: any) {
    const rows = await this.addl.find({ where: q.status ? { status: q.status } : {}, order: { createdAt: 'DESC' }, take: 100 });
    const owners = rows.length ? await this.users.findByIds([...new Set(rows.map((r) => r.ownerId))]) : [];
    return rows.map((r) => ({ ...r, ownerName: owners.find((o) => o.id === r.ownerId)?.name }));
  }
  async decideAddl(id: string, dto: D.AddlDecisionDto, admin: User) {
    const r = await this.addl.findOne({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
    if (r.status !== 'PENDING') throw new ConflictException({ code: 'ALREADY_DECIDED', message: 'This request was already decided.' });
    if (dto.decision === 'QUOTE') { r.quoteAmount = dto.quoteAmount; r.decisionNote = dto.note; }
    if (dto.decision === 'REJECT') { r.status = 'REJECTED'; r.decisionNote = dto.note; r.deciderId = admin.id; }
    if (dto.decision === 'APPROVE') {
      if (r.quoteAmount == null && dto.quoteAmount == null) throw new BadRequestException({ code: 'QUOTE_REQUIRED', message: 'Record a quote before approving.' });
      if (!dto.paymentRef) throw new BadRequestException({ code: 'PAYMENT_REF_REQUIRED', message: 'Record the payment reference before approving (no property is created without it).' });
      r.quoteAmount = dto.quoteAmount ?? r.quoteAmount; r.paymentRef = dto.paymentRef; r.status = 'APPROVED'; r.deciderId = admin.id; r.decisionNote = dto.note;
      const pur = await this.purchases.save(this.purchases.create({ ownerId: r.ownerId, propertyLabel: r.proposedName, amount: r.quoteAmount, paymentStatus: 'PAID', invoiceRef: dto.paymentRef, entitlementStatus: 'PAID', isAdditional: true }));
      r.purchaseId = pur.id;
    }
    await this.addl.save(r);
    await this.audit.log(admin, 'ADDL_PROPERTY_' + dto.decision, 'AdditionalPropertyRequest', id, { summary: dto });
    await this.notify.to(r.ownerId, 'Additional property request', `Your request for "${r.proposedName}" is ${r.status}.`);
    return r;
  }

  // ---- feature requests & support ----
  listFeatures() { return this.features.find({ order: { createdAt: 'DESC' }, take: 200 }); }
  async createFeature(dto: D.FeatureDto, u: User) { return this.features.save(this.features.create({ ...dto, requesterId: u.id } as any)); }
  async updateFeature(id: string, dto: D.FeatureDto, admin: User) {
    const f = await this.features.findOne({ where: { id } });
    if (!f) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Feature request not found.' });
    Object.assign(f, dto); await this.features.save(f);
    await this.audit.log(admin, 'FEATURE_UPDATED', 'FeatureRequest', id, { summary: dto });
    return f;
  }
  listCases() { return this.cases.find({ order: { createdAt: 'DESC' }, take: 200 }); }
  createCase(dto: D.SupportDto) { return this.cases.save(this.cases.create(dto as any)); }
  async updateCase(id: string, dto: D.SupportDto, admin: User) {
    const c = await this.cases.findOne({ where: { id } });
    if (!c) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Case not found.' });
    const { comment, ...rest } = dto;
    Object.assign(c, rest);
    if (comment) c.comments = [...(c.comments || []), { by: admin.name, at: new Date().toISOString(), text: comment }];
    await this.cases.save(c); return c;
  }

  // ---- audit, admins, settings ----
  private auditQb(q: any) {
    const qb = this.logs.createQueryBuilder('l').orderBy('l.createdAt', 'DESC');
    if (q.actor) qb.andWhere('l.actorName ILIKE :a', { a: `%${q.actor}%` });
    if (q.action) qb.andWhere('l.action ILIKE :ac', { ac: `%${q.action}%` });
    if (q.entity) qb.andWhere('l.entity = :e', { e: q.entity });
    if (q.outcome) qb.andWhere('l.outcome = :o', { o: q.outcome });
    if (q.from) qb.andWhere('l.createdAt >= :f', { f: q.from });
    if (q.to) qb.andWhere('l.createdAt < :t', { t: q.to });
    return qb;
  }
  async auditLogs(q: any) { const p = pageOf(q); const [rows, total] = await this.auditQb(q).skip(p.skip).take(p.take).getManyAndCount(); return paged(rows, total, p); }
  async auditCsv(q: any, admin: User) {
    const rows = await this.auditQb(q).take(5000).getMany();
    await this.audit.log(admin, 'EXPORT_AUDIT_LOG', 'AuditLog', undefined, { summary: { filters: q, rows: rows.length } });
    return csv(rows.map((r) => ({ time: r.createdAt, actor: r.actorName, role: r.actorRole, action: r.action, entity: r.entity, entityId: r.entityId, outcome: r.outcome, reason: r.reason })));
  }
  listAdmins() { return this.users.find({ where: { role: 'PLATFORM_ADMIN' }, order: { createdAt: 'ASC' } }); }
  async inviteAdmin(dto: D.InviteAdminDto, admin: User) {
    const email = dto.email.toLowerCase();
    if (await this.users.findOne({ where: { email } })) throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'That email is already registered.' });
    const u = await this.users.save(this.users.create({ email, name: dto.name, role: 'PLATFORM_ADMIN', status: 'ACTIVE', passwordHash: await bcrypt.hash(dto.tempPassword, 11) }));
    await this.audit.log(admin, 'ADMIN_INVITED', 'User', u.id);
    await this.mail.sendSetPassword(u, `${admin.name} invited you as a platform administrator.`);
    return { id: u.id, email: u.email, name: u.name };
  }
  async getSettings() {
    const s = await this.settings.findOne({ where: { key: 'issueCategories' } });
    return { issueCategories: s?.value || ISSUE_CATEGORIES };
  }
  async saveSettings(dto: D.SettingsDto, admin: User) {
    let s = await this.settings.findOne({ where: { key: 'issueCategories' } });
    s = s || this.settings.create({ key: 'issueCategories' });
    s.value = dto.issueCategories.map((x) => x.trim()).filter(Boolean);
    await this.settings.save(s);
    await this.audit.log(admin, 'SETTINGS_UPDATED', 'SystemSetting', s.id);
    return this.getSettings();
  }

  // ---- user lockouts / two-factor reset ----
  async listUsers(q: any) {
    const qb = this.users.createQueryBuilder('u').addSelect(['u.lockedUntil', 'u.failedLogins']).orderBy('u.createdAt', 'DESC').take(50);
    if (q.q) qb.andWhere('(u.email ILIKE :q OR u.name ILIKE :q)', { q: `%${q.q}%` });
    if (q.locked === 'true') qb.andWhere('u.lockedUntil > now()');
    if (q.role) qb.andWhere('u.role = :r', { r: q.role });
    const rows = await qb.getMany();
    return rows.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, lastLoginAt: u.lastLoginAt, totpEnabled: u.totpEnabled, failedLogins: u.failedLogins, lockedUntil: u.lockedUntil && u.lockedUntil > new Date() ? u.lockedUntil : null }));
  }
  async unlockUser(id: string, actor: User) {
    const u = await this.users.findOne({ where: { id } });
    if (!u) throw new NotFoundException({ code: 'NOT_FOUND', message: 'User not found.' });
    await this.users.update(id, { lockedUntil: null, failedLogins: 0 });
    await this.audit.log(actor, 'USER_UNLOCKED', 'User', id, { summary: { email: u.email } });
    return { ok: true };
  }
  async resetTwoFactor(id: string, actor: User) {
    const u = await this.users.findOne({ where: { id } });
    if (!u) throw new NotFoundException({ code: 'NOT_FOUND', message: 'User not found.' });
    await this.users.update(id, { totpEnabled: false, totpSecret: null });
    await this.audit.log(actor, 'TWO_FACTOR_RESET', 'User', id, { summary: { email: u.email } });
    await this.notify.to(id, 'Two-factor login was reset', 'An administrator turned off two-factor login on your account. You can turn it on again from your profile.', '/profile');
    return { ok: true };
  }
}
