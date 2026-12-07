import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Bed, Expense, HousekeepingTask, Issue, IssueComment, Notice, NoticeRead, Property, StaffMembership, Stay, User, VisitorLog } from '../entities';
import { AuditService, NotifyService } from '../common/services';
import { OPEN_STAY } from '../common/constants';
import { addDays, pageOf, paged, today } from '../common/util';
import * as D from './dto';

const NEXT: Record<string, string[]> = {
  RAISED: ['ASSIGNED', 'IN_PROGRESS', 'BLOCKED', 'RESOLVED'],
  ASSIGNED: ['IN_PROGRESS', 'BLOCKED', 'RESOLVED', 'RAISED'],
  IN_PROGRESS: ['BLOCKED', 'RESOLVED', 'ASSIGNED'],
  BLOCKED: ['IN_PROGRESS', 'ASSIGNED', 'RESOLVED'],
  RESOLVED: ['REOPENED', 'CLOSED'],
  REOPENED: ['ASSIGNED', 'IN_PROGRESS', 'BLOCKED', 'RESOLVED'],
  CLOSED: [],
};

@Injectable()
export class OpsService {
  constructor(
    private ds: DataSource, private audit: AuditService, private notify: NotifyService,
    @InjectRepository(Issue) private issues: Repository<Issue>,
    @InjectRepository(IssueComment) private comments: Repository<IssueComment>,
    @InjectRepository(HousekeepingTask) private tasks: Repository<HousekeepingTask>,
    @InjectRepository(Notice) private notices: Repository<Notice>,
    @InjectRepository(NoticeRead) private reads: Repository<NoticeRead>,
    @InjectRepository(VisitorLog) private visitors: Repository<VisitorLog>,
    @InjectRepository(Stay) private stays: Repository<Stay>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(StaffMembership) private members: Repository<StaffMembership>,
  ) {}

  // ====================== Issues ======================
  async raise(p: Property, user: User, dto: D.IssueDto) {
    let stayId: string | null = null;
    if (user.role === 'RESIDENT') {
      const st = await this.stays.createQueryBuilder('s').where('s.residentId = :u AND s.propertyId = :p AND s.status IN (:...st)', { u: user.id, p: p.id, st: OPEN_STAY }).getOne();
      if (!st) throw new ForbiddenException({ code: 'NO_ACTIVE_STAY', message: 'You need an active stay to raise an issue.' });
      stayId = st.id;
    } else stayId = dto.stayId ?? null;
    const issue = await this.issues.save(this.issues.create({ propertyId: p.id, stayId, raisedById: user.id, category: dto.category, title: dto.title, description: dto.description, urgency: dto.urgency || 'NORMAL', photoFileId: dto.photoFileId ?? null, history: [{ at: new Date().toISOString(), by: user.name, status: 'RAISED' }] }));
    const staff = await this.members.createQueryBuilder('m').where("m.propertyId = :p AND m.status = 'ACTIVE' AND 'issues' = ANY(m.permissions)", { p: p.id }).getMany();
    await this.notify.to([p.ownerId, ...staff.map((s) => s.userId)].filter((id) => id !== user.id), `New issue: ${dto.title}`, `${dto.category} · ${issue.urgency}`, '/issues');
    return issue;
  }
  async list(p: Property, q: any, user: User, member?: any) {
    const pg = pageOf(q);
    const qb = this.issues.createQueryBuilder('i').where('i.propertyId = :p', { p: p.id }).orderBy("CASE i.urgency WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END").addOrderBy('i.createdAt', 'DESC').skip(pg.skip).take(pg.take);
    if (q.status === 'OPEN') qb.andWhere("i.status NOT IN ('RESOLVED','CLOSED')"); else if (q.status) qb.andWhere('i.status = :s', { s: q.status });
    if (q.mine === 'true') qb.andWhere('i.assigneeId = :me', { me: user.id });
    if (q.category) qb.andWhere('i.category = :c', { c: q.category });
    if (q.q) qb.andWhere('(i.title ILIKE :q OR i.description ILIKE :q)', { q: `%${q.q}%` });
    const [rows, total] = await qb.getManyAndCount();
    const ids = [...new Set(rows.flatMap((r) => [r.raisedById, r.assigneeId]).filter(Boolean))];
    const us = ids.length ? await this.users.findByIds(ids) : [];
    return paged(rows.map((r) => ({ ...r, raisedBy: us.find((u) => u.id === r.raisedById)?.name, assignee: us.find((u) => u.id === r.assigneeId)?.name })), total, pg);
  }
  async detail(propertyId: string, id: string, opts: { internal: boolean; residentId?: string }) {
    const i = await this.issues.findOne({ where: { id, propertyId } });
    if (!i || (opts.residentId && i.raisedById !== opts.residentId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Issue not found.' });
    const comments = await this.comments.find({ where: { issueId: id }, order: { createdAt: 'ASC' } });
    const names = await this.users.findByIds([i.raisedById, i.assigneeId].filter(Boolean));
    return {
      ...i, raisedBy: names.find((u) => u.id === i.raisedById)?.name, assignee: names.find((u) => u.id === i.assigneeId)?.name,
      history: i.history, comments: comments.filter((c) => opts.internal || !c.internal),
    };
  }
  async update(p: Property, id: string, dto: D.UpdateIssueDto, actor: User) {
    return this.ds.transaction(async (em) => {
      const i = await em.findOne(Issue, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!i) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Issue not found.' });
      if (dto.assigneeId) {
        const ok = dto.assigneeId === p.ownerId || (await em.findOne(StaffMembership, { where: { userId: dto.assigneeId, propertyId: p.id, status: 'ACTIVE' } }));
        if (!ok) throw new BadRequestException({ code: 'BAD_ASSIGNEE', message: 'Assignee must be the owner or active staff of this property.' });
        i.assigneeId = dto.assigneeId;
        if (!dto.status && i.status === 'RAISED') dto.status = 'ASSIGNED';
        await this.notify.to(dto.assigneeId, 'Issue assigned to you', i.title, '/issues', em);
      }
      if (dto.targetDate) i.targetDate = dto.targetDate;
      if (dto.urgency) i.urgency = dto.urgency;
      if (dto.status && dto.status !== i.status) {
        if (!NEXT[i.status].includes(dto.status)) throw new BadRequestException({ code: 'BAD_TRANSITION', message: `An issue that is ${i.status.replace('_', ' ').toLowerCase()} cannot move to ${dto.status.replace('_', ' ').toLowerCase()}.` });
        if (dto.status === 'RESOLVED') {
          if (!dto.resolution?.trim()) throw new BadRequestException({ code: 'RESOLUTION_REQUIRED', message: 'Describe how the issue was resolved.' });
          i.resolution = dto.resolution; i.resolvedAt = new Date();
          if (dto.expenseAmount && dto.expenseAmount > 0) await em.save(em.create(Expense, { propertyId: p.id, category: 'Repairs', amount: dto.expenseAmount, date: today(), notes: `Issue: ${i.title}`, issueId: i.id, createdById: actor.id }));
        }
        if (dto.status === 'REOPENED') { i.resolvedAt = null; }
        i.status = dto.status;
        i.history = [...i.history, { at: new Date().toISOString(), by: actor.name, status: dto.status }];
        await this.notify.to(i.raisedById, 'Issue update', `"${i.title}" is now ${dto.status.replace('_', ' ').toLowerCase()}.`, '/issues', em);
      }
      await em.save(i);
      await this.audit.log(actor, 'ISSUE_UPDATED', 'Issue', id, { propertyId: p.id, summary: dto, em });
      return i;
    });
  }
  async comment(propertyId: string, issueId: string, user: User, dto: D.CommentDto, opts: { residentOnly?: boolean }) {
    const i = await this.issues.findOne({ where: { id: issueId, propertyId } });
    if (!i || (opts.residentOnly && i.raisedById !== user.id)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Issue not found.' });
    const internal = opts.residentOnly ? false : !!dto.internal; // residents can never post internal notes
    const c = await this.comments.save(this.comments.create({ issueId, authorId: user.id, authorName: user.name, body: dto.body, internal }));
    if (!internal) {
      if (user.id === i.raisedById) await this.notify.to([i.assigneeId].filter(Boolean), 'New comment', `${i.title}: ${dto.body.slice(0, 80)}`, '/issues');
      else await this.notify.to(i.raisedById, 'New update on your issue', dto.body.slice(0, 100), '/issues');
    }
    return c;
  }

  // ====================== Housekeeping ======================
  async listTasks(p: Property, q: any, user: User, member: any) {
    const pg = pageOf(q);
    const qb = this.tasks.createQueryBuilder('t').where('t.propertyId = :p', { p: p.id }).orderBy('t.dueAt', 'ASC').skip(pg.skip).take(pg.take);
    if (q.status === 'OPEN') qb.andWhere("t.status IN ('PENDING','ASSIGNED','IN_PROGRESS')");
    else if (q.status === 'OVERDUE') qb.andWhere("t.status IN ('PENDING','ASSIGNED','IN_PROGRESS') AND t.dueAt < now()");
    else if (q.status) qb.andWhere('t.status = :s', { s: q.status });
    if (q.mine === 'true') qb.andWhere('t.assigneeId = :me', { me: user.id });
    const [rows, total] = await qb.getManyAndCount();
    const us = rows.length ? await this.users.findByIds([...new Set(rows.map((r) => r.assigneeId).filter(Boolean))]) : [];
    const rooms = rows.some((r) => r.roomId) ? await this.ds.query(`SELECT id, number FROM room WHERE id = ANY($1)`, [rows.map((r) => r.roomId).filter(Boolean)]) : [];
    return paged(rows.map((r) => ({ ...r, assignee: us.find((u) => u.id === r.assigneeId)?.name, room: rooms.find((x) => x.id === r.roomId)?.number, overdue: ['PENDING', 'ASSIGNED', 'IN_PROGRESS'].includes(r.status) && r.dueAt < new Date() })), total, pg);
  }
  async createTask(p: Property, dto: D.TaskDto, actor: User) {
    const due = new Date(dto.dueAt);
    if (isNaN(due.getTime())) throw new BadRequestException({ code: 'BAD_DATE', message: 'Invalid due date.' });
    if (dto.assigneeId) await this.assertAssignee(p, dto.assigneeId);
    const t = await this.tasks.save(this.tasks.create({ ...dto, propertyId: p.id, dueAt: due, status: dto.assigneeId ? 'ASSIGNED' : 'PENDING' } as any));
    if (dto.assigneeId) await this.notify.to(dto.assigneeId, 'New housekeeping task', dto.title, '/housekeeping');
    await this.audit.log(actor, 'TASK_CREATED', 'HousekeepingTask', (t as any).id, { propertyId: p.id });
    return t;
  }
  private async assertAssignee(p: Property, id: string) {
    const ok = id === p.ownerId || (await this.members.findOne({ where: { userId: id, propertyId: p.id, status: 'ACTIVE' } }));
    if (!ok) throw new BadRequestException({ code: 'BAD_ASSIGNEE', message: 'Assignee must be the owner or active staff.' });
  }
  async updateTask(p: Property, id: string, dto: D.UpdateTaskDto, actor: User, member: any) {
    return this.ds.transaction(async (em) => {
      const t = await em.findOne(HousekeepingTask, { where: { id, propertyId: p.id }, lock: { mode: 'pessimistic_write' } });
      if (!t) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Task not found.' });
      if (!member.isOwner && !member.permissions.includes('housekeeping') && t.assigneeId !== actor.id) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You can only update tasks assigned to you.' });
      if (dto.assigneeId) { await this.assertAssignee(p, dto.assigneeId); t.assigneeId = dto.assigneeId; if (t.status === 'PENDING') t.status = 'ASSIGNED'; await this.notify.to(dto.assigneeId, 'Housekeeping task assigned', t.title, '/housekeeping', em); }
      if (dto.dueAt) t.dueAt = new Date(dto.dueAt);
      if (dto.note !== undefined) t.note = dto.note;
      if (dto.evidenceFileId) t.evidenceFileId = dto.evidenceFileId;
      if (dto.status && dto.status !== t.status) {
        if (['COMPLETED', 'CANCELLED'].includes(t.status)) throw new BadRequestException({ code: 'BAD_STATE', message: 'This task is already closed.' });
        t.status = dto.status;
        if (dto.status === 'COMPLETED') {
          t.completedAt = new Date();
          if (t.bedId) {
            // release the hold only when no other open cleaning task remains for the bed
            const open = await em.query(`SELECT 1 FROM housekeeping_task WHERE "bedId" = $1 AND id <> $2 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS') LIMIT 1`, [t.bedId, t.id]);
            const bed = await em.findOne(Bed, { where: { id: t.bedId } });
            if (bed && bed.status === 'CLEANING_HOLD' && !open.length) {
              const hasRes = await em.query(`SELECT 1 FROM bed_allocation WHERE "bedId" = $1 AND status='ACTIVE' AND kind='RESERVATION' LIMIT 1`, [bed.id]);
              bed.status = hasRes.length ? 'RESERVED' : 'VACANT'; await em.save(bed);
            }
          }
          if (t.recurrence) {
            const next = new Date(t.dueAt.getTime() + (t.recurrence === 'DAILY' ? 1 : 7) * 86400000);
            await em.save(em.create(HousekeepingTask, { propertyId: p.id, title: t.title, area: t.area, roomId: t.roomId, priority: t.priority, assigneeId: t.assigneeId, status: t.assigneeId ? 'ASSIGNED' : 'PENDING', dueAt: next, recurrence: t.recurrence }));
          }
        }
      }
      await em.save(t);
      await this.audit.log(actor, 'TASK_UPDATED', 'HousekeepingTask', id, { propertyId: p.id, summary: dto, em });
      return t;
    });
  }

  // ====================== Notices ======================
  async publishNotice(p: Property, dto: D.NoticeDto, actor: User) {
    const publishAt = dto.publishAt ? new Date(dto.publishAt) : new Date();
    const status = dto.status || (publishAt > new Date() ? 'SCHEDULED' : 'PUBLISHED');
    const n = await this.notices.save(this.notices.create({ propertyId: p.id, title: dto.title, message: dto.message, audience: dto.audience || 'RESIDENTS', critical: !!dto.critical, publishAt, expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null, status, createdById: actor.id }));
    if (status === 'PUBLISHED') await this.fanOut(p, n);
    await this.audit.log(actor, 'NOTICE_PUBLISHED', 'Notice', n.id, { propertyId: p.id, summary: { audience: n.audience, critical: n.critical } });
    return n;
  }
  private async fanOut(p: Property, n: Notice) {
    const ids: string[] = [];
    if (['RESIDENTS', 'ALL'].includes(n.audience)) ids.push(...(await this.stays.createQueryBuilder('s').select('s.residentId', 'id').where('s.propertyId = :p AND s.status IN (:...st)', { p: p.id, st: OPEN_STAY }).getRawMany()).map((r) => r.id));
    if (['STAFF', 'ALL'].includes(n.audience)) ids.push(...(await this.members.find({ where: { propertyId: p.id, status: 'ACTIVE' } })).map((m) => m.userId));
    await this.notify.to([...new Set(ids)], n.critical ? `Important: ${n.title}` : n.title, n.message.slice(0, 140), '/notices');
  }
  async listNotices(p: Property, q: any) {
    const rows = await this.notices.find({ where: { propertyId: p.id }, order: { createdAt: 'DESC' }, take: 100 });
    const counts = rows.length ? await this.ds.query(`SELECT "noticeId", COUNT(*)::int reads, COUNT(*) FILTER (WHERE acknowledged)::int acks FROM notice_read WHERE "noticeId" = ANY($1) GROUP BY "noticeId"`, [rows.map((r) => r.id)]) : [];
    return rows.map((r) => ({ ...r, reads: counts.find((c) => c.noticeId === r.id)?.reads || 0, acknowledgements: counts.find((c) => c.noticeId === r.id)?.acks || 0 }));
  }
  async updateNotice(p: Property, id: string, dto: Partial<D.NoticeDto>, actor: User) {
    const n = await this.notices.findOne({ where: { id, propertyId: p.id } });
    if (!n) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Notice not found.' });
    Object.assign(n, { ...dto, publishAt: dto.publishAt ? new Date(dto.publishAt) : n.publishAt, expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : n.expiresAt });
    await this.notices.save(n);
    await this.audit.log(actor, 'NOTICE_UPDATED', 'Notice', id, { propertyId: p.id, summary: dto });
    return n;
  }
  /** Notices a user may see, with read/acknowledged state (SRS 14.3). */
  async visibleNotices(propertyId: string, user: User, audiences: string[]) {
    const rows = await this.notices.createQueryBuilder('n').where("n.propertyId = :p AND n.status IN ('PUBLISHED','SCHEDULED') AND n.publishAt <= now() AND (n.expiresAt IS NULL OR n.expiresAt > now()) AND (n.audience IN (:...a) OR n.audience = 'ALL')", { p: propertyId, a: audiences }).orderBy('n.publishAt', 'DESC').take(50).getMany();
    const reads = rows.length ? await this.reads.createQueryBuilder('r').where('r.userId = :u AND r.noticeId IN (:...ids)', { u: user.id, ids: rows.map((r) => r.id) }).getMany() : [];
    return rows.map((n) => { const r = reads.find((x) => x.noticeId === n.id); return { id: n.id, title: n.title, message: n.message, critical: n.critical, publishAt: n.publishAt, read: !!r, acknowledged: !!r?.acknowledged }; });
  }
  async markRead(propertyId: string, noticeId: string, user: User, acknowledge: boolean) {
    const n = await this.notices.findOne({ where: { id: noticeId, propertyId } });
    if (!n) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Notice not found.' });
    let r = await this.reads.findOne({ where: { noticeId, userId: user.id } });
    r = r || this.reads.create({ noticeId, userId: user.id });
    if (acknowledge) r.acknowledged = true;
    await this.reads.save(r);
    return { ok: true };
  }
  async publishScheduled() {
    const due = await this.notices.createQueryBuilder('n').where("n.status = 'SCHEDULED' AND n.publishAt <= now()").getMany();
    for (const n of due) { n.status = 'PUBLISHED'; await this.notices.save(n); const p = await this.ds.getRepository(Property).findOne({ where: { id: n.propertyId } }); if (p) await this.fanOut(p, n); }
    await this.notices.createQueryBuilder().update().set({ status: 'EXPIRED' }).where("status = 'PUBLISHED' AND \"expiresAt\" < now()").execute();
  }

  // ====================== Visitors (optional module) ======================
  private ensureVisitors(p: Property) { if (!p.visitorLogEnabled) throw new BadRequestException({ code: 'MODULE_DISABLED', message: 'The visitor log is not enabled for this property. Turn it on in Settings.' }); }
  async listVisitors(p: Property, q: any) { this.ensureVisitors(p); return this.visitors.find({ where: { propertyId: p.id }, order: { entryAt: 'DESC' }, take: 100 }); }
  async addVisitor(p: Property, dto: D.VisitorDto, actor: User) { this.ensureVisitors(p); return this.visitors.save(this.visitors.create({ ...dto, propertyId: p.id, recordedById: actor.id })); }
  async exitVisitor(p: Property, id: string) {
    this.ensureVisitors(p);
    const v = await this.visitors.findOne({ where: { id, propertyId: p.id } });
    if (!v) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Entry not found.' });
    v.exitAt = new Date(); return this.visitors.save(v);
  }
}
