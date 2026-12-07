import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentProperty, CurrentUser, OwnerOnly, Perm, Roles } from '../common/decorators';
import { PropertyGuard } from '../common/guards';
import { Property, User } from '../entities';
import { FilesService } from '../files/files.service';
import { BillingService } from './billing.service';
import { BookingsService } from './bookings.service';
import * as D from './dto';
import { ExtrasService, } from './extras.service';
import { InventoryService } from './inventory.service';
import { OpsService } from './ops.service';
import { ReportsService } from './reports.service';
import { StaysService } from './stays.service';

const U = ParseUUIDPipe;

/** All owner/staff operations. PropertyGuard scopes every call to the caller's own property. */
@ApiTags('Property operations') @ApiBearerAuth()
@Roles('OWNER', 'STAFF')
@UseGuards(PropertyGuard)
@Controller('p/:pid')
export class PropertyController {
  constructor(
    private inv: InventoryService, private bookings: BookingsService, private stays: StaysService,
    private billing: BillingService, private ops: OpsService, private reports: ReportsService, private files: FilesService, private extras: ExtrasService,
  ) {}

  // ---- profile / settings ----
  @Get() get(@CurrentProperty() p: Property, @Req() r) { return this.inv.getProperty(p, r.member.isOwner); }
  @Patch() @OwnerOnly() update(@CurrentProperty() p: Property, @Body() dto: D.UpdatePropertyDto, @CurrentUser() u: User) { return this.inv.updateProfile(p, dto, u); }
  @Patch('settings') @OwnerOnly() settings(@CurrentProperty() p: Property, @Body() dto: D.SettingsDto, @CurrentUser() u: User) { return this.inv.updateSettings(p, dto, u); }
  @Get('media') media(@CurrentProperty() p: Property) { return this.files.listPropertyMedia(p.id); }
  @Delete('media/:fid') @OwnerOnly() rmMedia(@CurrentProperty() p: Property, @Param('fid', U) fid: string) { return this.files.removeMedia(p.id, fid); }
  @Put('media/order') @OwnerOnly() reorder(@CurrentProperty() p: Property, @Body() b: { ids: string[] }) { return this.files.reorder(p.id, b.ids || []); }
  @Get('dashboard') dashboard(@CurrentProperty() p: Property) { return this.reports.dashboard(p); }

  // ---- inventory ----
  @Get('inventory') @Perm('inventory') tree(@CurrentProperty() p: Property) { return this.inv.tree(p); }
  @Get('availability') availability(@CurrentProperty() p: Property, @Query('date') d?: string) { return this.inv.availability(p, d); }
  @Post('floors') @Perm('inventory') mkFloor(@CurrentProperty() p: Property, @Body() dto: D.FloorDto) { return this.inv.createFloor(p, dto); }
  @Patch('floors/:id') @Perm('inventory') upFloor(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.FloorDto) { return this.inv.updateFloor(p, id, dto); }
  @Post('rooms') @Perm('inventory') mkRoom(@CurrentProperty() p: Property, @Body() dto: D.RoomDto, @CurrentUser() u: User) { return this.inv.createRoom(p, dto, u); }
  @Patch('rooms/:id') @Perm('inventory') upRoom(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.UpdateRoomDto, @CurrentUser() u: User) { return this.inv.updateRoom(p, id, dto, u); }
  @Post('beds') @Perm('inventory') mkBed(@CurrentProperty() p: Property, @Body() dto: D.BedDto, @CurrentUser() u: User) { return this.inv.createBed(p, dto, u); }
  @Patch('beds/:id') @Perm('inventory') upBed(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.UpdateBedDto, @CurrentUser() u: User) { return this.inv.updateBed(p, id, dto, u); }

  // ---- staff ----
  @Get('staff') @OwnerOnly() staff(@CurrentProperty() p: Property) { return this.inv.listStaff(p); }
  @Post('staff') @OwnerOnly() addStaff(@CurrentProperty() p: Property, @Body() dto: D.StaffDto, @CurrentUser() u: User) { return this.inv.addStaff(p, dto, u); }
  @Patch('staff/:id') @OwnerOnly() upStaff(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.UpdateStaffDto, @CurrentUser() u: User) { return this.inv.updateStaff(p, id, dto, u); }

  // ---- bookings ----
  @Get('bookings') @Perm('bookings') bookingList(@CurrentProperty() p: Property, @Query() q) { return this.bookings.list(p, q); }
  @Post('bookings/:id/decision') @Perm('bookings') decide(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.DecisionDto, @CurrentUser() u: User) { return this.bookings.decide(p, id, dto, u); }

  // ---- residents / stays ----
  @Get('residents') @Perm('residents') residents(@CurrentProperty() p: Property, @Query() q) { return this.stays.list(p, q); }
  @Get('residents/:id') @Perm('residents') resident(@CurrentProperty() p: Property, @Param('id', U) id: string) { return this.stays.detail(p, id); }
  @Patch('residents/:id') @Perm('residents') upResident(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.UpdateStayDto, @CurrentUser() u: User) { return this.stays.update(p, id, dto, u); }
  @Post('stays/check-in') @Perm('residents') checkIn(@CurrentProperty() p: Property, @Body() dto: D.CheckInDto, @CurrentUser() u: User) { return this.stays.checkIn(p, dto, u); }
  @Get('transfers') @Perm('residents') transfers(@CurrentProperty() p: Property) { return this.stays.listTransfers(p); }
  @Post('transfers') @Perm('residents') mkTransfer(@CurrentProperty() p: Property, @Body() dto: D.TransferDto, @CurrentUser() u: User) { return this.stays.requestTransfer(p, dto, u); }
  @Post('transfers/:id/decision') @Perm('residents') decideTransfer(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.RequestDecisionDto, @CurrentUser() u: User) { return this.stays.decideTransfer(p, id, dto, u); }
  @Get('move-outs') @Perm('residents') moveOuts(@CurrentProperty() p: Property, @Query() q) { return this.stays.listMoveOuts(p, q); }
  @Post('move-outs/:id/decision') @Perm('residents') decideMoveOut(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.RequestDecisionDto, @CurrentUser() u: User) { return this.stays.decideMoveOut(p, id, dto, u); }
  @Post('stays/:id/settlement-preview') @Perm('residents') preview(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.CheckoutDto) { return this.stays.previewSettlement(p, id, dto); }
  @Post('stays/:id/checkout') @Perm('residents') checkout(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.CheckoutDto, @CurrentUser() u: User) { return this.stays.checkOut(p, id, dto, u); }

  // ---- billing ----
  @Get('bills') @Perm('billing') bills(@CurrentProperty() p: Property, @Query() q) { return this.billing.list(p, q); }
  @Get('bills/:id') @Perm('billing') bill(@CurrentProperty() p: Property, @Param('id', U) id: string) { return this.billing.get(p, id); }
  @Post('bills/generate') @Perm('billing') gen(@CurrentProperty() p: Property, @Body() dto: D.GenerateBillsDto, @CurrentUser() u: User) { return this.billing.generate(p, dto, u); }
  @Post('bills') @Perm('billing') oneTime(@CurrentProperty() p: Property, @Body() dto: D.OneTimeBillDto, @CurrentUser() u: User) { return this.billing.oneTime(p, dto, u); }
  @Post('bills/:id/adjust') @Perm('billing') adjust(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.AdjustBillDto, @CurrentUser() u: User) { return this.billing.adjust(p, id, dto, u); }
  @Post('bills/:id/cancel') @Perm('billing') cancel(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.CancelBillDto, @CurrentUser() u: User) { return this.billing.cancel(p, id, dto, u); }
  @Post('bills/:id/apply-credit') @Perm('payments') credit(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.ApplyCreditDto, @CurrentUser() u: User) { return this.billing.applyCredit(p, id, dto, u); }

  // ---- payments & ledger ----
  @Get('payments') @Perm('payments') payments(@CurrentProperty() p: Property, @Query() q) { return this.billing.listPayments(p, q); }
  @Post('payments') @Perm('payments') record(@CurrentProperty() p: Property, @Body() dto: D.RecordPaymentDto, @CurrentUser() u: User) { return this.billing.record(p, dto, u); }
  @Post('payments/:id/verify') @Perm('payments') verify(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.VerifyPaymentDto, @CurrentUser() u: User) { return this.billing.verify(p, id, dto, u); }
  @Get('payments/:id/receipt') @Perm('payments') receipt(@CurrentProperty() p: Property, @Param('id', U) id: string) { return this.billing.receipt(p.id, id); }
  @Get('residents/:id/ledger') @Perm('payments') ledger(@CurrentProperty() p: Property, @Param('id', U) id: string) { return this.billing.stayLedger(p, id); }
  @Post('residents/:id/ledger') @Perm('payments') adjustLedger(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.LedgerAdjustDto, @CurrentUser() u: User) { return this.billing.adjustLedger(p, id, dto, u); }

  // ---- expenses ----
  @Get('expenses') @Perm('expenses') expenses(@CurrentProperty() p: Property, @Query() q) { return this.billing.listExpenses(p, q); }
  @Post('expenses') @Perm('expenses') mkExpense(@CurrentProperty() p: Property, @Body() dto: D.ExpenseDto, @CurrentUser() u: User) { return this.billing.createExpense(p, dto, u); }
  @Patch('expenses/:id') @Perm('expenses') upExpense(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.ExpenseDto, @CurrentUser() u: User) { return this.billing.updateExpense(p, id, dto, u); }
  @Delete('expenses/:id') @Perm('expenses') rmExpense(@CurrentProperty() p: Property, @Param('id', U) id: string, @CurrentUser() u: User) { return this.billing.deleteExpense(p, id, u); }

  // ---- issues ----
  @Get('issues') @Perm('issues') issues(@CurrentProperty() p: Property, @Query() q, @CurrentUser() u: User, @Req() r) { return this.ops.list(p, q, u, r.member); }
  @Post('issues') @Perm('issues') raise(@CurrentProperty() p: Property, @Body() dto: D.IssueDto, @CurrentUser() u: User) { return this.ops.raise(p, u, dto); }
  @Get('issues/:id') @Perm('issues') issue(@CurrentProperty() p: Property, @Param('id', U) id: string) { return this.ops.detail(p.id, id, { internal: true }); }
  @Patch('issues/:id') @Perm('issues') upIssue(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.UpdateIssueDto, @CurrentUser() u: User) { return this.ops.update(p, id, dto, u); }
  @Post('issues/:id/comments') @Perm('issues') comment(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.CommentDto, @CurrentUser() u: User) { return this.ops.comment(p.id, id, u, dto, {}); }

  // ---- housekeeping (staff may update tasks assigned to them; checked in service) ----
  @Get('housekeeping') tasks(@CurrentProperty() p: Property, @Query() q, @CurrentUser() u: User, @Req() r) { return this.ops.listTasks(p, q, u, r.member); }
  @Post('housekeeping') @Perm('housekeeping') mkTask(@CurrentProperty() p: Property, @Body() dto: D.TaskDto, @CurrentUser() u: User) { return this.ops.createTask(p, dto, u); }
  @Patch('housekeeping/:id') upTask(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: D.UpdateTaskDto, @CurrentUser() u: User, @Req() r) { return this.ops.updateTask(p, id, dto, u, r.member); }

  // ---- notices ----
  @Get('notices') @Perm('notices') notices(@CurrentProperty() p: Property, @Query() q) { return this.ops.listNotices(p, q); }
  @Post('notices') @Perm('notices') mkNotice(@CurrentProperty() p: Property, @Body() dto: D.NoticeDto, @CurrentUser() u: User) { return this.ops.publishNotice(p, dto, u); }
  @Patch('notices/:id') @Perm('notices') upNotice(@CurrentProperty() p: Property, @Param('id', U) id: string, @Body() dto: Partial<D.NoticeDto>, @CurrentUser() u: User) { return this.ops.updateNotice(p, id, dto, u); }
  @Get('staff-notices') staffNotices(@CurrentProperty() p: Property, @CurrentUser() u: User) { return this.ops.visibleNotices(p.id, u, ['STAFF']); }

  // ---- visitors ----
  @Get('visitors') @Perm('visitors') visitors(@CurrentProperty() p: Property, @Query() q) { return this.ops.listVisitors(p, q); }
  @Post('visitors') @Perm('visitors') addVisitor(@CurrentProperty() p: Property, @Body() dto: D.VisitorDto, @CurrentUser() u: User) { return this.ops.addVisitor(p, dto, u); }
  @Post('visitors/:id/exit') @Perm('visitors') exitVisitor(@CurrentProperty() p: Property, @Param('id', U) id: string) { return this.ops.exitVisitor(p, id); }

  // ---- waitlist & bulk import ----
  @Get('waitlist') @Perm('bookings') waitlist(@CurrentProperty() p: Property) { return this.extras.propertyWaitlist(p); }
  @Get('import/:kind/template') @Perm('inventory') @Header('Content-Type', 'text/csv') template(@Param('kind') k: string) { return k === 'residents' ? ExtrasService.RESIDENT_TEMPLATE : ExtrasService.ROOM_TEMPLATE; }
  @Post('import/rooms') @Perm('inventory') importRooms(@CurrentProperty() p: Property, @Body() b: D.ImportDto, @CurrentUser() u: User) { return this.extras.importRooms(p, b.csv, b.dryRun !== false, u); }
  @Post('import/residents') @Perm('residents') importResidents(@CurrentProperty() p: Property, @Body() b: D.ImportDto, @CurrentUser() u: User) { return this.extras.importResidents(p, b.csv, b.dryRun !== false, u); }

  // ---- reports & exports ----
  @Get('reports/:type') @Perm('reports') report(@CurrentProperty() p: Property, @Param('type') t: string, @Query() q) { return this.reports.build(p, t, q); }
  @Get('reports/:type/export') @Perm('reports') async exportReport(@CurrentProperty() p: Property, @Param('type') t: string, @Query() q, @CurrentUser() u: User, @Res() res) {
    const f = await this.reports.export(p, t, q, q.format === 'xlsx' ? 'xlsx' : 'csv', u);
    res.setHeader('Content-Type', f.mime); res.setHeader('Content-Disposition', `attachment; filename="${t}-${new Date().toISOString().slice(0, 10)}.${f.ext}"`); res.send(f.body);
  }
  @Get('export/full') @OwnerOnly() @Header('Content-Type', 'application/json') async full(@CurrentProperty() p: Property, @CurrentUser() u: User, @Res() res) {
    const data = await this.reports.fullExport(p, u);
    res.setHeader('Content-Disposition', `attachment; filename="property-export-${new Date().toISOString().slice(0, 10)}.json"`); res.send(JSON.stringify(data, null, 2));
  }
}
