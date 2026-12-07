import { Body, Controller, Get, Patch, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public } from '../common/decorators';
import { User } from '../entities';
import { ChangePasswordDto, ForgotDto, LoginDto, RegisterDto, ResetDto, TwoFactorCodeDto, TwoFactorOffDto, UpdateProfileDto } from './auth.dto';
import { AuthService } from './auth.service';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService) {}
  @Public() @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('register') register(@Body() dto: RegisterDto) { return this.auth.register(dto); }
  @Public() @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('login') login(@Body() dto: LoginDto, @Req() req) { return this.auth.login(dto, req.ip); }
  @Public() @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('forgot-password') forgot(@Body() dto: ForgotDto) { return this.auth.forgot(dto); }
  @Public() @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('reset-password') reset(@Body() dto: ResetDto) { return this.auth.reset(dto); }
  @Get('me') me(@CurrentUser() u: User) { return this.auth.me(u); }
  @Patch('me') update(@CurrentUser() u: User, @Body() dto: UpdateProfileDto) { return this.auth.updateProfile(u, dto); }
  @Post('2fa/setup') twoFactorSetup(@CurrentUser() u: User) { return this.auth.twoFactorSetup(u); }
  @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('2fa/enable') twoFactorEnable(@CurrentUser() u: User, @Body() dto: TwoFactorCodeDto) { return this.auth.twoFactorEnable(u, dto); }
  @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('2fa/disable') twoFactorDisable(@CurrentUser() u: User, @Body() dto: TwoFactorOffDto) { return this.auth.twoFactorDisable(u, dto); }
  @Post('change-password') change(@CurrentUser() u: User, @Body() dto: ChangePasswordDto) { return this.auth.changePassword(u, dto); }
}
