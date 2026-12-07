import { DataSource } from 'typeorm';
import { NotifyService } from '../common/services';
import { AdditionalPropertyRequest } from '../entities';
import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Min } from 'class-validator';
import { CurrentUser, Public, Roles } from '../common/decorators';
import { User } from '../entities';
import { BillingService } from './billing.service';
import { BookingsService } from './bookings.service';
import { ExtrasService } from './extras.service';
import { AddlRequestDto } from './dto';
import { AmenityList } from './meta';

class BookingDto {
  @IsUUID() propertyId: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use the format YYYY-MM-DD' }) moveInDate: string;
  @IsOptional() @IsInt() @Min(1) sharing?: number;
  @IsOptional() @IsUUID() bedId?: string;
  @Matches(/^[0-9+\-\s]{8,15}$/, { message: 'Enter a valid phone number' }) contactPhone: string;
  @IsOptional() @IsString() message?: string;
}
class WaitlistDto {
  @IsUUID() propertyId: string;
  @Matches(/^[0-9+\-\s]{8,15}$/, { message: 'Enter a valid phone number' }) phone: string;
  @IsOptional() @IsInt() @Min(1) sharing?: number;
  @IsOptional() @IsString() note?: string;
}
class AdvanceDto {
  @IsString() mode: string; @IsOptional() @IsString() reference?: string; @IsOptional() @IsNumber() amount?: number;
  @IsOptional() @IsUUID() proofFileId?: string; @IsOptional() @IsString() idempotencyKey?: string; @IsOptional() @IsString() note?: string;
}

@ApiTags('Public & prospects')
@Controller()
export class PublicController {
  constructor(private bookings: BookingsService, private billing: BillingService, private ds: DataSource, private notify: NotifyService, private extras: ExtrasService) {}
  @Public() @Get('public/meta') meta() { return AmenityList; }
  @Public() @Get('public/properties') list(@Query() q) { return this.bookings.publicList(q); }
  @Public() @Get('public/properties/:id') detail(@Param('id', ParseUUIDPipe) id: string, @Query('date') d?: string) { return this.bookings.publicDetail(id, d); }

  @Roles('PROSPECT') @Post('bookings') create(@CurrentUser() u: User, @Body() dto: BookingDto) { return this.bookings.create(u, dto); }
  @Roles('PROSPECT') @Get('bookings/mine') mine(@CurrentUser() u: User) { return this.bookings.mine(u); }
  @Roles('PROSPECT') @Post('bookings/:id/accept') accept(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) { return this.bookings.accept(u, id); }
  @Roles('PROSPECT') @Post('bookings/:id/cancel') cancel(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) { return this.bookings.cancel(u, id); }
  @Roles('PROSPECT') @Post('bookings/:id/advance') advance(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdvanceDto) { return this.bookings.submitAdvance(u, id, dto, this.billing); }

  @Roles('PROSPECT') @Post('waitlist') joinWl(@CurrentUser() u: User, @Body() dto: WaitlistDto) { return this.extras.joinWaitlist(u, dto); }
  @Roles('PROSPECT') @Get('waitlist/mine') myWl(@CurrentUser() u: User) { return this.extras.myWaitlist(u); }
  @Roles('PROSPECT') @Post('waitlist/:id/cancel') leaveWl(@CurrentUser() u: User, @Param('id', ParseUUIDPipe) id: string) { return this.extras.leaveWaitlist(u, id); }

  @Roles('OWNER') @Post('owner/additional-property-requests') addl(@CurrentUser() u: User, @Body() dto: AddlRequestDto) { return this.ownerAddl(u, dto); }
  @Roles('OWNER') @Get('owner/additional-property-requests') addlList(@CurrentUser() u: User) { return this.listAddl(u); }

  private async ownerAddl(u: User, dto: AddlRequestDto) {
    const repo = this.ds.getRepository(AdditionalPropertyRequest);
    const saved = await repo.save(repo.create({ ...dto, ownerId: u.id }));
    await this.notify.toRole('PLATFORM_ADMIN', 'Additional property request', `${u.name} asked for "${dto.proposedName}".`, '/admin/additional');
    return saved;
  }
  private listAddl(u: User) { return this.ds.getRepository(AdditionalPropertyRequest).find({ where: { ownerId: u.id }, order: { createdAt: 'DESC' } }); }
}
