import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

const D = /^\d{4}-\d{2}-\d{2}$/;
const date = { message: 'Use the format YYYY-MM-DD' };

export class UpdatePropertyDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsIn(['PG', 'HOSTEL']) type?: string;
  @IsOptional() @IsIn(['MALE', 'FEMALE', 'ANY']) genderType?: string;
  @IsOptional() @IsString() @MaxLength(250) address?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsNumber() latitude?: number;
  @IsOptional() @IsNumber() longitude?: number;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/, { message: 'Enter a valid phone' }) phone?: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/, { message: 'Enter a valid WhatsApp number' }) whatsapp?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) amenities?: string[];
  @IsOptional() @IsString() @MaxLength(2000) rules?: string;
  @IsOptional() @IsBoolean() listed?: boolean;
  @IsOptional() @IsUUID() coverFileId?: string;
}
export class SettingsDto {
  @IsOptional() @IsIn(['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM']) rentFrequency?: string;
  @IsOptional() @IsInt() @Min(1) @Max(28) dueDay?: number;
  @IsOptional() @IsInt() @Min(0) @Max(30) graceDays?: number;
  @IsOptional() @IsNumber() @Min(0) lateFee?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(12) depositMonths?: number;
  @IsOptional() @IsNumber() @Min(0) bookingAdvance?: number;
  @IsOptional() @IsInt() @Min(1) @Max(720) reservationHours?: number;
  @IsOptional() @IsString() @MaxLength(1000) cancellationRule?: string;
  @IsOptional() @IsInt() @Min(0) @Max(180) noticeDays?: number;
  @IsOptional() @IsIn(['EQUAL_PER_RESIDENT', 'PER_OCCUPIED_BED', 'OCCUPANT_DAYS', 'SUB_METER', 'MANUAL']) utilityMethod?: string;
  @IsOptional() @Matches(D, date) utilityEffective?: string;
  @IsOptional() @IsString() @MaxLength(12) receiptPrefix?: string;
  @IsOptional() @IsString() @MaxLength(1000) payInstructions?: string;
  @IsOptional() @IsString() currency?: string;
  @IsOptional() @IsString() timezone?: string;
  @IsOptional() @IsBoolean() visitorLogEnabled?: boolean;
  @IsOptional() @IsBoolean() autoBillEnabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(28) autoBillDay?: number;
  @IsOptional() @IsBoolean() reminderEnabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(15) reminderDaysBefore?: number;
  @IsOptional() @IsString() @MaxLength(8000) agreementText?: string;
  @IsOptional() @IsBoolean() agreementRequired?: boolean;
}
export class FloorDto { @IsString() @MinLength(1) @MaxLength(40) name: string; @IsOptional() @IsInt() position?: number; @IsOptional() @IsBoolean() archived?: boolean }
export class RoomDto {
  @IsOptional() @IsUUID() floorId?: string;
  @IsString() @MinLength(1) @MaxLength(20) number: string;
  @IsOptional() @IsIn(['SINGLE', 'SHARED', 'DORM']) type?: string;
  @IsInt() @Min(1) @Max(30) capacity: number; // number of beds auto-created
  @IsNumber() @Min(0) rent: number;
  @IsOptional() @IsArray() @IsString({ each: true }) amenities?: string[];
}
export class UpdateRoomDto {
  @IsOptional() @IsUUID() floorId?: string;
  @IsOptional() @IsString() @MaxLength(20) number?: string;
  @IsOptional() @IsIn(['SINGLE', 'SHARED', 'DORM']) type?: string;
  @IsOptional() @IsNumber() @Min(0) rent?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) amenities?: string[];
  @IsOptional() @IsBoolean() archived?: boolean;
}
export class BedDto { @IsUUID() roomId: string; @IsString() @MinLength(1) @MaxLength(20) label: string }
export class UpdateBedDto {
  @IsOptional() @IsIn(['VACANT', 'OUT_OF_SERVICE', 'CLEANING_HOLD']) status?: string;
  @IsOptional() @IsString() @MaxLength(20) label?: string;
  @IsOptional() @IsBoolean() archived?: boolean;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class DecisionDto {
  @IsIn(['APPROVE', 'REJECT']) decision: string;
  @IsOptional() @IsUUID() bedId?: string;
  @IsOptional() @IsNumber() @Min(0) quotedRent?: number;
  @IsOptional() @IsNumber() @Min(0) advanceAmount?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CheckInDto {
  @IsOptional() @IsUUID() bookingId?: string;
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/) phone?: string;
  @IsOptional() @IsString() @MinLength(8) tempPassword?: string;
  @IsUUID() bedId: string;
  @IsNumber() @Min(0) rent: number;
  @IsNumber() @Min(0) deposit: number;
  @IsOptional() @IsNumber() @Min(0) depositReceived?: number;
  @IsOptional() @IsIn(['CASH', 'UPI', 'BANK']) depositMode?: string;
  @IsOptional() @IsIn(['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM']) billingFrequency?: string;
  @IsOptional() @Matches(D, date) checkInDate?: string;
  @IsOptional() @Matches(D, date) expectedCheckout?: string;
  @IsOptional() @IsString() emergencyName?: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/) emergencyPhone?: string;
  @IsOptional() @IsString() idProofType?: string;
  @IsOptional() @IsString() idProofNo?: string;
  @IsOptional() @IsUUID() idFileId?: string;
}
export class UpdateStayDto {
  @IsOptional() @IsNumber() @Min(0) rent?: number;
  @IsOptional() @Matches(D, date) expectedCheckout?: string;
  @IsOptional() @IsString() emergencyName?: string;
  @IsOptional() @IsString() emergencyPhone?: string;
  @IsOptional() @IsString() idProofType?: string;
  @IsOptional() @IsString() idProofNo?: string;
  @IsOptional() @IsUUID() idFileId?: string;
}
export class TransferDto {
  @IsUUID() stayId: string;
  @IsUUID() toBedId: string;
  @Matches(D, date) effectiveDate: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
export class RequestDecisionDto {
  @IsIn(['APPROVE', 'REJECT']) decision: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsUUID() toBedId?: string;
  @IsOptional() @Matches(D, date) effectiveDate?: string;
}
class DeductionDto { @IsString() @MinLength(2) reason: string; @IsNumber() @Min(0.01) amount: number }
export class CheckoutDto {
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DeductionDto) deductions?: DeductionDto[];
  @IsOptional() @IsNumber() @Min(0) refundAmount?: number;
  @IsOptional() @IsString() forfeitReason?: string;
  @IsOptional() @IsBoolean() keyReturned?: boolean;
  @IsOptional() @IsBoolean() acknowledgeDues?: boolean;
  @IsOptional() @IsBoolean() applyDepositToDues?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsOptional() @IsBoolean() settleOnly?: boolean; // preview
}

class BillItemDto {
  @IsIn(['RENT', 'ELECTRICITY', 'WATER', 'FOOD', 'LAUNDRY', 'MAINTENANCE', 'FINE', 'OTHER']) category: string;
  @IsString() @MinLength(2) @MaxLength(120) description: string;
  @IsOptional() @IsNumber() @Min(0.001) quantity?: number;
  @IsNumber() rate: number;
}
class UtilityDto {
  @IsOptional() @IsIn(['EQUAL_PER_RESIDENT', 'PER_OCCUPIED_BED', 'OCCUPANT_DAYS', 'SUB_METER', 'MANUAL']) method?: string;
  @IsOptional() @IsNumber() @Min(0) totalAmount?: number;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsNumber() @Min(0) ratePerUnit?: number;
  @IsOptional() readings?: Record<string, number>;
  @IsOptional() manual?: Record<string, number>;
}
export class GenerateBillsDto {
  @Matches(D, date) periodStart: string;
  @Matches(D, date) periodEnd: string;
  @Matches(D, date) dueDate: string;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) stayIds?: string[];
  @IsOptional() @IsBoolean() includeRent?: boolean;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => BillItemDto) extraItems?: BillItemDto[];
  @IsOptional() @ValidateNested() @Type(() => UtilityDto) utility?: UtilityDto;
  @IsOptional() @IsBoolean() preview?: boolean;
}
export class OneTimeBillDto {
  @IsUUID() stayId: string;
  @Matches(D, date) dueDate: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => BillItemDto) items: BillItemDto[];
}
export class AdjustBillDto { @IsString() @MinLength(2) description: string; @IsNumber() amount: number; @IsString() @MinLength(3, { message: 'A reason is required' }) reason: string }
export class CancelBillDto { @IsString() @MinLength(3, { message: 'A reason is required' }) reason: string }
export class ApplyCreditDto { @IsIn(['SECURITY_DEPOSIT', 'BOOKING_ADVANCE', 'PREPAYMENT']) bucket: string; @IsNumber() @Min(0.01) amount: number }

export class RecordPaymentDto {
  @IsOptional() @IsUUID() stayId?: string;
  @IsOptional() @IsUUID() bookingId?: string;
  @IsIn(['CASH', 'UPI', 'BANK']) mode: string;
  @IsNumber() @Min(0.01) amount: number;
  @IsOptional() @IsIn(['RENT', 'SECURITY_DEPOSIT', 'BOOKING_ADVANCE', 'PREPAYMENT']) category?: string;
  @IsOptional() @IsString() @MaxLength(80) reference?: string;
  @IsOptional() @IsUUID() billId?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsString() @MaxLength(80) idempotencyKey?: string;
}
export class VerifyPaymentDto {
  @IsIn(['ACCEPT', 'PARTIAL', 'REJECT']) decision: string;
  @IsOptional() @IsNumber() @Min(0.01) amount?: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}
export class LedgerAdjustDto {
  @IsIn(['DEDUCTION', 'ADJUSTMENT', 'REFUND']) kind: string;
  @IsIn(['SECURITY_DEPOSIT', 'BOOKING_ADVANCE', 'PREPAYMENT']) bucket: string;
  @IsNumber() amount: number; // positive; direction derived from kind (ADJUSTMENT may be negative = debit)
  @IsString() @MinLength(3, { message: 'A reason is required' }) reason: string;
}
export class ExpenseDto {
  @IsString() category: string;
  @IsNumber() @Min(0.01) amount: number;
  @Matches(D, date) date: string;
  @IsOptional() @IsString() @MaxLength(120) payee?: string;
  @IsOptional() @IsIn(['CASH', 'UPI', 'BANK', 'CARD', 'OTHER']) mode?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsUUID() fileId?: string;
}

export class IssueDto {
  @IsString() category: string;
  @IsString() @MinLength(3) @MaxLength(120) title: string;
  @IsString() @MinLength(5) @MaxLength(2000) description: string;
  @IsOptional() @IsIn(['LOW', 'NORMAL', 'HIGH', 'URGENT']) urgency?: string;
  @IsOptional() @IsUUID() stayId?: string;
  @IsOptional() @IsUUID() photoFileId?: string;
}
export class UpdateIssueDto {
  @IsOptional() @IsIn(['RAISED', 'ASSIGNED', 'IN_PROGRESS', 'BLOCKED', 'RESOLVED', 'REOPENED', 'CLOSED']) status?: string;
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @Matches(D, date) targetDate?: string;
  @IsOptional() @IsString() @MaxLength(1000) resolution?: string;
  @IsOptional() @IsNumber() @Min(0) expenseAmount?: number;
  @IsOptional() @IsIn(['LOW', 'NORMAL', 'HIGH', 'URGENT']) urgency?: string;
}
export class CommentDto { @IsString() @MinLength(1) @MaxLength(1000) body: string; @IsOptional() @IsBoolean() internal?: boolean }

export class TaskDto {
  @IsString() @MinLength(2) @MaxLength(120) title: string;
  @IsOptional() @IsIn(['ROOM', 'BATHROOM', 'COMMON', 'FACILITY']) area?: string;
  @IsOptional() @IsUUID() roomId?: string;
  @IsOptional() @IsUUID() bedId?: string;
  @IsOptional() @IsIn(['LOW', 'NORMAL', 'HIGH']) priority?: string;
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsString() dueAt: string;
  @IsOptional() @IsIn(['DAILY', 'WEEKLY']) recurrence?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class UpdateTaskDto {
  @IsOptional() @IsIn(['PENDING', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) status?: string;
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @IsString() dueAt?: string;
  @IsOptional() @IsString() note?: string;
  @IsOptional() @IsUUID() evidenceFileId?: string;
}
export class NoticeDto {
  @IsString() @MinLength(3) @MaxLength(120) title: string;
  @IsString() @MinLength(3) @MaxLength(3000) message: string;
  @IsOptional() @IsIn(['RESIDENTS', 'STAFF', 'PROSPECTS', 'ALL']) audience?: string;
  @IsOptional() @IsBoolean() critical?: boolean;
  @IsOptional() @IsString() publishAt?: string;
  @IsOptional() @IsString() expiresAt?: string;
  @IsOptional() @IsIn(['DRAFT', 'PUBLISHED', 'ARCHIVED']) status?: string;
}
export class VisitorDto { @IsString() @MinLength(2) visitorName: string; @IsString() purpose: string; @IsOptional() @IsUUID() residentStayId?: string }

export class StaffDto {
  @IsString() @MinLength(2) name: string;
  @IsEmail() email: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/) phone?: string;
  @IsOptional() @IsString() @MinLength(8) tempPassword?: string;
  @IsIn(['MANAGER', 'RECEPTION', 'ACCOUNTS', 'MAINTENANCE', 'HOUSEKEEPING', 'CUSTOM']) template: string;
  @IsOptional() @IsArray() @IsString({ each: true }) permissions?: string[];
}
export class UpdateStaffDto {
  @IsOptional() @IsIn(['MANAGER', 'RECEPTION', 'ACCOUNTS', 'MAINTENANCE', 'HOUSEKEEPING', 'CUSTOM']) template?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) permissions?: string[];
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'REVOKED']) status?: string;
}
export class AddlRequestDto {
  @IsString() @MinLength(2) proposedName: string;
  @IsString() @MinLength(3) address: string;
  @IsString() @MinLength(2) city: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ImportDto { @IsString() @MaxLength(400000) csv: string; @IsOptional() @IsBoolean() dryRun?: boolean }
