import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';

const D = /^\d{4}-\d{2}-\d{2}$/;
export class DecisionDto {
  @IsIn(['APPROVE', 'REJECT', 'REVIEW', 'SUSPEND', 'REACTIVATE']) decision: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class CreatePurchaseDto {
  @IsUUID() ownerId: string;
  @IsString() @MinLength(2) propertyLabel: string;
  @IsNumber() @Min(0) amount: number;
  @IsOptional() @IsString() quotationRef?: string;
  @IsOptional() @IsString() invoiceRef?: string;
  @IsOptional() @IsIn(['UNPAID', 'PARTIAL', 'PAID']) paymentStatus?: string;
  @IsOptional() @IsString() supportContact?: string;
  @IsOptional() @IsString() coveredScope?: string;
  @IsOptional() @IsString() exclusions?: string;
}
export class UpdatePurchaseDto {
  @IsOptional() @IsNumber() @Min(0) amount?: number;
  @IsOptional() @IsString() quotationRef?: string;
  @IsOptional() @IsString() invoiceRef?: string;
  @IsOptional() @IsIn(['UNPAID', 'PARTIAL', 'PAID']) paymentStatus?: string;
  @IsOptional() @IsIn(['PENDING_PAYMENT', 'PAID', 'ASSIGNED', 'ACTIVE', 'SUSPENDED', 'CLOSED']) entitlementStatus?: string;
  @IsOptional() @Matches(D) deliveryDate?: string;
  @IsOptional() @Matches(D) acceptanceDate?: string;
  @IsOptional() @IsString() coveredScope?: string;
  @IsOptional() @IsString() exclusions?: string;
  @IsOptional() @IsString() supportContact?: string;
  @IsOptional() @IsString() supportAgreement?: string;
}
export class CreatePropertyDto {
  @IsUUID() ownerId: string;
  @IsUUID() purchaseId: string;
  @IsString() @MinLength(2) name: string;
  @IsString() @MinLength(3) address: string;
  @IsString() @MinLength(2) city: string;
  @IsOptional() @IsIn(['PG', 'HOSTEL']) type?: string;
  @IsOptional() @IsString() phone?: string;
}
export class PropertyStatusDto { @IsIn(['ACTIVE', 'UNPUBLISHED', 'SUSPENDED', 'ARCHIVED']) status: string; @IsOptional() @IsString() reason?: string }
export class AddlDecisionDto {
  @IsIn(['QUOTE', 'APPROVE', 'REJECT']) decision: string;
  @IsOptional() @IsNumber() @Min(0) quoteAmount?: number;
  @IsOptional() @IsString() paymentRef?: string;
  @IsOptional() @IsString() note?: string;
}
export class FeatureDto {
  @IsOptional() @IsString() @MinLength(3) title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsIn(['BUG', 'ENHANCEMENT']) kind?: string;
  @IsOptional() @IsIn(['SUBMITTED', 'UNDER_REVIEW', 'QUOTED', 'AWAITING_APPROVAL', 'APPROVED', 'IN_PROGRESS', 'DELIVERED', 'REJECTED']) status?: string;
  @IsOptional() @IsInt() @Min(0) estimateDays?: number;
  @IsOptional() @IsNumber() @Min(0) quoteAmount?: number;
  @IsOptional() @IsUUID() propertyId?: string;
}
export class SupportDto {
  @IsOptional() @IsString() @MinLength(3) title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT']) priority?: string;
  @IsOptional() @IsIn(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']) status?: string;
  @IsOptional() @IsString() resolution?: string;
  @IsOptional() @IsString() comment?: string;
  @IsOptional() @IsUUID() propertyId?: string;
}
export class InviteAdminDto {
  @IsString() @MinLength(2) name: string;
  @IsEmail() email: string;
  @IsString() @MinLength(10, { message: 'Temporary password must be at least 10 characters' }) tempPassword: string;
}
export class SettingsDto { @IsArray() @IsString({ each: true }) issueCategories: string[] }
