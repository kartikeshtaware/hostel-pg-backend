import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../common/decorators';
import { User } from '../entities';
import { BadRequestException } from '@nestjs/common';
import { IsEmail } from 'class-validator';
import { MailService } from '../common/mail.service';
import { AdminService } from './admin.service';
import * as D from './admin.dto';

class TestMailDto { @IsEmail() to: string; }

@ApiTags('Admin') @ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminController {
  constructor(private s: AdminService, private mail: MailService) {}
  @Get('email') emailStatus() { return this.mail.status(); }
  @Post('email/test') async emailTest(@Body() dto: TestMailDto) { try { await this.mail.sendTest(dto.to); return { ok: true }; } catch (e: any) { throw new BadRequestException({ code: 'SMTP_ERROR', message: `Could not send: ${e?.message || e}` }); } }
  @Post('email/retry-failed') emailRetry() { return this.mail.retryFailed(); }
  @Get('dashboard') dashboard() { return this.s.dashboard(); }

  @Get('owner-applications') apps(@Query() q) { return this.s.listApplications(q); }
  @Post('owner-applications/:id/decision') decide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.DecisionDto, @CurrentUser() u: User) { return this.s.decideApplication(id, dto, u); }
  @Get('users') users(@Query() q) { return this.s.listUsers(q); }
  @Post('users/:id/unlock') unlock(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: User) { return this.s.unlockUser(id, u); }
  @Post('users/:id/reset-2fa') reset2fa(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: User) { return this.s.resetTwoFactor(id, u); }
  @Get('owners') owners(@Query() q) { return this.s.listOwners(q); }

  @Get('purchases') purchases(@Query() q) { return this.s.listPurchases(q); }
  @Post('purchases') createPurchase(@Body() dto: D.CreatePurchaseDto, @CurrentUser() u: User) { return this.s.createPurchase(dto, u); }
  @Patch('purchases/:id') updatePurchase(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.UpdatePurchaseDto, @CurrentUser() u: User) { return this.s.updatePurchase(id, dto, u); }
  @Get('warranties') warranties() { return this.s.warranties(); }

  @Get('properties') properties(@Query() q) { return this.s.listProperties(q); }
  @Get('properties/:id') property(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: User) { return this.s.propertySummary(id, u); }
  @Post('properties') createProperty(@Body() dto: D.CreatePropertyDto, @CurrentUser() u: User) { return this.s.createProperty(dto, u); }
  @Patch('properties/:id/status') propStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.PropertyStatusDto, @CurrentUser() u: User) { return this.s.setPropertyStatus(id, dto, u); }

  @Get('additional-property-requests') addl(@Query() q) { return this.s.listAddl(q); }
  @Post('additional-property-requests/:id/decision') addlDecide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.AddlDecisionDto, @CurrentUser() u: User) { return this.s.decideAddl(id, dto, u); }

  @Get('feature-requests') features() { return this.s.listFeatures(); }
  @Post('feature-requests') createFeature(@Body() dto: D.FeatureDto, @CurrentUser() u: User) { return this.s.createFeature(dto, u); }
  @Patch('feature-requests/:id') updFeature(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.FeatureDto, @CurrentUser() u: User) { return this.s.updateFeature(id, dto, u); }
  @Get('support-cases') cases() { return this.s.listCases(); }
  @Post('support-cases') createCase(@Body() dto: D.SupportDto) { return this.s.createCase(dto); }
  @Patch('support-cases/:id') updCase(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.SupportDto, @CurrentUser() u: User) { return this.s.updateCase(id, dto, u); }

  @Get('audit-logs') audit(@Query() q) { return this.s.auditLogs(q); }
  @Get('audit-logs/export') @Header('Content-Type', 'text/csv') @Header('Content-Disposition', 'attachment; filename="audit-log.csv"') auditExport(@Query() q, @CurrentUser() u: User) { return this.s.auditCsv(q, u); }
  @Get('admins') admins() { return this.s.listAdmins(); }
  @Post('admins') invite(@Body() dto: D.InviteAdminDto, @CurrentUser() u: User) { return this.s.inviteAdmin(dto, u); }
  @Get('settings') settings() { return this.s.getSettings(); }
  @Put('settings') saveSettings(@Body() dto: D.SettingsDto, @CurrentUser() u: User) { return this.s.saveSettings(dto, u); }
}
