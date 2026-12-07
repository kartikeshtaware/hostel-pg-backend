import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsNumber, IsOptional, IsString, IsUUID, Matches, Min } from 'class-validator';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { CurrentUser, Roles } from '../common/decorators';
import { OPEN_STAY } from '../common/constants';
import { round2 } from '../common/money';
import { Bed, Bill, Notification, Payment, Property, Room, Stay, User } from '../entities';
import { BillingService } from '../property/billing.service';
import * as D from '../property/dto';
import { ExtrasService } from '../property/extras.service';
import { OpsService } from '../property/ops.service';
import { StaysService } from '../property/stays.service';
import { pageOf, paged } from '../common/util';

class ClaimDto {
  @IsString() mode: string; @IsNumber() @Min(0.01) amount: number; @IsOptional() @IsString() reference?: string;
  @IsOptional() @IsUUID() billId?: string; @IsOptional() @IsUUID() proofFileId?: string; @IsOptional() @IsString() idempotencyKey?: string; @IsOptional() @IsString() note?: string;
  @IsOptional() @IsString() category?: string;
}
class MoveOutDto { @Matches(/^\d{4}-\d{2}-\d{2}$/) requestedDate: string; @IsOptional() @IsString() reason?: string }
class ReqTransferDto { @IsUUID() toBedId: string; @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveDate: string; @IsOptional() @IsString() reason?: string }
class DetailsDto {
  @IsOptional() @IsString() emergencyName?: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/) emergencyPhone?: string;
  @IsOptional() @IsString() idProofType?: string;
  @IsOptional() @IsString() idProofNo?: string;
  @IsOptional() @IsUUID() idFileId?: string;
}
class ReadDto { @IsOptional() @IsBoolean() acknowledge?: boolean }

@ApiTags('Me') @ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private ds: DataSource, private billing: BillingService, private ops: OpsService, private stays: StaysService, private extras: ExtrasService,
    @InjectRepository(Stay) private stayRepo: Repository<Stay>,
    @InjectRepository(Notification) private notes: Repository<Notification>,
    @InjectRepository(Bill) private bills: Repository<Bill>,
    @InjectRepository(Payment) private pays: Repository<Payment>,
  ) {}

  private async myStay(u: User): Promise<Stay> {
    const s = await this.stayRepo.createQueryBuilder('s').where('s.residentId = :u AND s.status IN (:...st)', { u: u.id, st: OPEN_STAY }).getOne();
    if (!s) throw new NotFoundException({ code: 'NO_ACTIVE_STAY', message: 'You do not have an active stay.' });
    return s;
  }

  // ---- notifications: every signed-in user ----
  @Get('notifications') async notifications(@CurrentUser() u: User) {
    const [rows, unread] = await Promise.all([this.notes.find({ where: { userId: u.id }, order: { createdAt: 'DESC' }, take: 40 }), this.notes.count({ where: { userId: u.id, read: false } })]);
    return { unread, data: rows };
  }
  @Post('notifications/read-all') async readAll(@CurrentUser() u: User) { await this.notes.update({ userId: u.id, read: false }, { read: true }); return { ok: true }; }
  @Post('notifications/:id/read') async readOne(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) { await this.notes.update({ id, userId: u.id }, { read: true }); return { ok: true }; }

  // ---- resident home ----
  @Roles('RESIDENT') @Get('stay') async stay(@CurrentUser() u: User) {
    const s = await this.myStay(u);
    const p = await this.ds.getRepository(Property).findOneOrFail({ where: { id: s.propertyId } });
    const [bed] = await this.ds.query(`SELECT b.label, r.number, r.type, r.capacity, f.name AS floor FROM bed b JOIN room r ON r.id=b."roomId" LEFT JOIN floor f ON f.id=r."floorId" WHERE b.id=$1`, [s.bedId]);
    const [due] = await this.ds.query(`SELECT COALESCE(SUM(total-paid),0) AS unpaid, MIN("dueDate") FILTER (WHERE total>paid) AS "nextDue" FROM bill WHERE "stayId"=$1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE')`, [s.id]);
    const [ov] = await this.ds.query(`SELECT COUNT(*)::int c FROM bill WHERE "stayId"=$1 AND status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND "dueDate" < CURRENT_DATE AND total > paid`, [s.id]);
    const openIssues = await this.ds.query(`SELECT id, title, status FROM issue WHERE "raisedById"=$1 AND "propertyId"=$2 AND status NOT IN ('RESOLVED','CLOSED') ORDER BY "createdAt" DESC LIMIT 3`, [u.id, p.id]);
    const notices = await this.ops.visibleNotices(p.id, u, ['RESIDENTS']);
    const ledger = await this.billing.ledgerFor(p.id, s);
    const pendingPays = await this.pays.count({ where: { payerId: u.id, stayId: s.id, status: 'PENDING_VERIFICATION' } });
    const mo = await this.ds.query(`SELECT * FROM move_out_request WHERE "stayId"=$1 ORDER BY "createdAt" DESC LIMIT 1`, [s.id]);
    return {
      stay: { id: s.id, status: s.status, checkInAt: s.checkInAt, expectedCheckout: s.expectedCheckout, rent: s.rent, deposit: s.deposit, billingFrequency: s.billingFrequency },
      property: { id: p.id, name: p.name, address: p.address, phone: p.phone, currency: p.currency, noticeDays: p.noticeDays, payInstructions: p.payInstructions, rules: p.rules },
      room: bed && { number: bed.number, bed: bed.label, floor: bed.floor, sharing: bed.capacity, type: bed.type },
      unpaid: round2(+due.unpaid), nextDue: due.nextDue, overdueBills: ov.c, openIssues, latestNotice: notices[0] || null, unreadNotices: notices.filter((n) => !n.read).length,
      balances: ledger.balances, pendingPayments: pendingPays, moveOut: mo[0] || null,
    };
  }
  @Roles('RESIDENT') @Get('agreement') agreement(@CurrentUser() u: User) { return this.extras.myAgreement(u); }
  @Roles('RESIDENT') @Post('agreement/accept') acceptAgreement(@CurrentUser() u: User) { return this.extras.acceptAgreement(u); }
  @Roles('RESIDENT') @Get('details') details(@CurrentUser() u: User) { return this.extras.myDetails(u); }
  @Roles('RESIDENT') @Patch('details') setDetails(@CurrentUser() u: User, @Body() dto: DetailsDto) { return this.extras.updateMyDetails(u, dto); }
  @Roles('OWNER') @Get('portfolio') portfolio(@CurrentUser() u: User) { return this.extras.portfolio(u); }
  @Roles('RESIDENT') @Get('bills') async myBills(@CurrentUser() u: User, @Query() q) {
    const s = await this.myStay(u); const pg = pageOf(q);
    const [rows, total] = await this.bills.createQueryBuilder('b').where("b.stayId = :s AND b.status <> 'CANCELLED'", { s: s.id }).orderBy('b.dueDate', 'DESC').skip(pg.skip).take(pg.take).getManyAndCount();
    return paged(rows.map((b) => ({ ...b, balance: round2(b.total - b.paid), snapshot: undefined })), total, pg);
  }
  @Roles('RESIDENT') @Get('bills/:id') async myBill(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) {
    const s = await this.myStay(u);
    const b = await this.bills.findOne({ where: { id, stayId: s.id } });
    if (!b || b.status === 'CANCELLED') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Bill not found.' });
    const d: any = await this.billing.billDetail(b);
    return { ...d, snapshot: d.snapshot && { method: d.snapshot.method, formula: d.snapshot.formula } }; // calculation basis is visible, internals are not
  }
  @Roles('RESIDENT') @Get('payments') async myPayments(@CurrentUser() u: User, @Query() q) {
    const pg = pageOf(q);
    const [rows, total] = await this.pays.findAndCount({ where: { payerId: u.id }, order: { createdAt: 'DESC' }, skip: pg.skip, take: pg.take });
    return paged(rows.map((r) => ({ ...r, idempotencyKey: undefined })), total, pg);
  }
  @Roles('RESIDENT') @Post('payments') async claim(@CurrentUser() u: User, @Body() dto: ClaimDto) {
    const s = await this.myStay(u);
    const category = ['RENT', 'PREPAYMENT'].includes(dto.category || '') ? dto.category : 'RENT'; // residents cannot self-post deposits
    return this.billing.claim(u, { ...dto, category, propertyId: s.propertyId });
  }
  @Roles('RESIDENT') @Get('payments/:id/receipt') async receipt(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) {
    const s = await this.myStay(u); return this.billing.receipt(s.propertyId, id, { userId: u.id });
  }
  @Roles('RESIDENT') @Get('ledger') async ledger(@CurrentUser() u: User) { const s = await this.myStay(u); return this.billing.ledgerFor(s.propertyId, s); }

  // ---- issues ----
  @Roles('RESIDENT') @Get('issues') async myIssues(@CurrentUser() u: User) {
    const s = await this.myStay(u);
    return this.ds.query(`SELECT id, category, title, urgency, status, "createdAt", "resolvedAt" FROM issue WHERE "raisedById"=$1 AND "propertyId"=$2 ORDER BY "createdAt" DESC`, [u.id, s.propertyId]);
  }
  @Roles('RESIDENT') @Post('issues') async raise(@CurrentUser() u: User, @Body() dto: D.IssueDto) {
    const s = await this.myStay(u); const p = await this.ds.getRepository(Property).findOneOrFail({ where: { id: s.propertyId } });
    return this.ops.raise(p, u, { ...dto, stayId: s.id });
  }
  @Roles('RESIDENT') @Get('issues/:id') async issue(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) {
    const s = await this.myStay(u); const d: any = await this.ops.detail(s.propertyId, id, { internal: false, residentId: u.id });
    const { assigneeId, ...rest } = d; return rest;
  }
  @Roles('RESIDENT') @Post('issues/:id/comments') async comment(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: D.CommentDto) {
    const s = await this.myStay(u); return this.ops.comment(s.propertyId, id, u, dto, { residentOnly: true });
  }
  @Roles('RESIDENT') @Post('issues/:id/reopen') async reopen(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) {
    const s = await this.myStay(u);
    const i = await this.ds.query(`UPDATE issue SET status='REOPENED', "resolvedAt"=NULL, history = history || jsonb_build_array(jsonb_build_object('at', now(), 'by', $3::text, 'status', 'REOPENED')) WHERE id=$1 AND "raisedById"=$2 AND status='RESOLVED' RETURNING id`, [id, u.id, u.name]);
    if (!i[1]) throw new BadRequestException({ code: 'BAD_STATE', message: 'Only resolved issues can be reopened.' });
    return { ok: true };
  }

  // ---- notices ----
  @Roles('RESIDENT') @Get('notices') async notices(@CurrentUser() u: User) { const s = await this.myStay(u); return this.ops.visibleNotices(s.propertyId, u, ['RESIDENTS']); }
  @Roles('RESIDENT') @Post('notices/:id/read') async read(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReadDto) { const s = await this.myStay(u); return this.ops.markRead(s.propertyId, id, u, !!dto.acknowledge); }

  // ---- move-out & transfer ----
  @Roles('RESIDENT') @Post('move-out') moveOut(@CurrentUser() u: User, @Body() dto: MoveOutDto) { return this.stays.requestMoveOut(u, dto); }
  @Roles('RESIDENT') @Post('move-out/cancel') cancelMoveOut(@CurrentUser() u: User) { return this.stays.cancelMoveOut(u); }
  @Roles('RESIDENT') @Get('available-beds') async beds(@CurrentUser() u: User, @Query('date') date?: string) {
    const s = await this.myStay(u); const { bedAvailability } = await import('../common/vacancy');
    const av = await bedAvailability(this.ds.manager, s.propertyId, date); // no occupant names are exposed
    return av.filter((b) => b.state === 'AVAILABLE').map((b) => ({ id: b.id, label: b.label, roomNumber: b.roomNumber, roomType: b.roomType, rent: b.rent, floorName: b.floorName }));
  }
  @Roles('RESIDENT') @Post('transfer-request') async transfer(@CurrentUser() u: User, @Body() dto: ReqTransferDto) {
    const s = await this.myStay(u); const p = await this.ds.getRepository(Property).findOneOrFail({ where: { id: s.propertyId } });
    return this.stays.requestTransfer(p, { ...dto, stayId: s.id }, u);
  }
}
