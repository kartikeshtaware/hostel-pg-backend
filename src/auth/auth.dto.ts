import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsEmail() email: string;
  @Matches(/^[0-9+\-\s]{8,15}$/, { message: 'Enter a valid phone number' }) phone: string;
  @IsString() @MinLength(8, { message: 'Password must be at least 8 characters' }) @MaxLength(72) password: string;
  /** Only OWNER or PROSPECT may self-register. PLATFORM_ADMIN / STAFF / RESIDENT are rejected. */
  @IsIn(['OWNER', 'PROSPECT']) role: 'OWNER' | 'PROSPECT';
  @IsOptional() @IsString() @MaxLength(120) businessName?: string;
  @IsOptional() @IsString() @MaxLength(200) address?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() idProofType?: string;
  @IsOptional() @IsString() idProofNo?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
export class LoginDto { @IsEmail() email: string; @IsString() @MinLength(1) password: string; @IsOptional() @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code' }) code?: string }
export class TwoFactorCodeDto { @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code' }) code: string }
export class TwoFactorOffDto { @IsString() password: string; @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code' }) code: string }
export class ForgotDto { @IsEmail() email: string }
export class ResetDto { @IsString() token: string; @IsString() @MinLength(8) password: string }
export class ChangePasswordDto { @IsString() current: string; @IsString() @MinLength(8) password: string }
export class UpdateProfileDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/) phone?: string;
  @IsOptional() @IsBoolean() emailNotifications?: boolean;
}
