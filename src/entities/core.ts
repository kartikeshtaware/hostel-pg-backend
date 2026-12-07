import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Dec, Money } from './shared';

@Entity()
export class User {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() email: string;
  @Column({ nullable: true }) phone: string;
  @Column() name: string;
  @Column({ select: false }) passwordHash: string;
  @Column() role: string; // PLATFORM_ADMIN | OWNER | STAFF | RESIDENT | PROSPECT
  @Column({ default: 'PENDING' }) status: string; // PENDING | ACTIVE | REJECTED | SUSPENDED | DISABLED
  @Column({ type: 'varchar', nullable: true, select: false }) resetToken: string | null;
  @Column({ type: 'timestamptz', nullable: true, select: false }) resetExpires: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) lastLoginAt: Date | null;
  @Column({ default: true }) emailNotifications: boolean;
  @Column({ type: 'varchar', nullable: true, select: false }) totpSecret: string | null;
  @Column({ default: false }) totpEnabled: boolean;
  @Column({ default: 0, select: false }) failedLogins: number;
  @Column({ type: 'timestamptz', nullable: true, select: false }) lockedUntil: Date | null;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class OwnerApplication {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column('uuid') userId: string;
  @Column() businessName: string;
  @Column() address: string;
  @Column() city: string;
  @Column({ nullable: true }) idProofType: string;
  @Column({ nullable: true }) idProofNo: string;
  @Column({ type: 'text', nullable: true }) notes: string;
  @Column({ default: 'PENDING' }) status: string; // PENDING | UNDER_REVIEW | APPROVED | REJECTED | SUSPENDED
  @Column({ type: 'text', nullable: true }) reviewReason: string;
  @Column({ type: 'uuid', nullable: true }) reviewerId: string;
  @Column({ type: 'timestamptz', nullable: true }) reviewedAt: Date;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class Property {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') ownerId: string;
  @Column() name: string;
  @Column({ default: 'PG' }) type: string; // PG | HOSTEL
  @Column({ default: 'ANY' }) genderType: string; // MALE | FEMALE | ANY
  @Column() address: string;
  @Column() city: string;
  @Column({ type: 'float', nullable: true }) latitude: number;
  @Column({ type: 'float', nullable: true }) longitude: number;
  @Column({ nullable: true }) phone: string;
  @Column({ nullable: true }) whatsapp: string;
  @Column({ type: 'text', nullable: true }) description: string;
  @Column('text', { array: true, default: () => "'{}'" }) amenities: string[];
  @Column({ type: 'text', nullable: true }) rules: string;
  @Column({ default: 'ACTIVE' }) status: string; // DRAFT | ACTIVE | UNPUBLISHED | SUSPENDED | ARCHIVED
  @Column({ default: false }) listed: boolean;
  @Column({ type: 'uuid', nullable: true }) coverFileId: string;

  // Owner settings (SRS 8.5)
  @Column({ default: 'INR' }) currency: string;
  @Column({ default: 'Asia/Kolkata' }) timezone: string;
  @Column({ default: 'MONTHLY' }) rentFrequency: string;
  @Column({ default: 5 }) dueDay: number;
  @Column({ default: 3 }) graceDays: number;
  @Money() lateFee: number;
  @Dec(4, 2, { default: 1 }) depositMonths: number;
  @Money({ default: 2000 }) bookingAdvance: number;
  @Column({ default: 48 }) reservationHours: number;
  @Column({ type: 'text', default: 'Advance is refundable if cancelled at least 7 days before move-in.' }) cancellationRule: string;
  @Column({ default: 30 }) noticeDays: number;
  @Column({ default: 'EQUAL_PER_RESIDENT' }) utilityMethod: string;
  @Column({ type: 'date', nullable: true }) utilityEffective: string;
  @Column({ default: 'RCP' }) receiptPrefix: string;
  @Column({ default: 0 }) receiptSeq: number;
  @Column({ default: 0 }) billSeq: number;
  @Column({ type: 'text', nullable: true }) payInstructions: string;
  @Column({ default: false }) visitorLogEnabled: boolean;
  @Column({ default: false }) autoBillEnabled: boolean;
  @Column({ default: 1 }) autoBillDay: number;
  @Column({ type: 'varchar', nullable: true }) lastAutoBillMonth: string | null;
  @Column({ default: true }) reminderEnabled: boolean;
  @Column({ default: 3 }) reminderDaysBefore: number;
  @Column({ type: 'text', nullable: true }) agreementText: string | null;
  @Column({ default: false }) agreementRequired: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class PropertyPurchase {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') ownerId: string;
  @Index({ unique: true, where: '"propertyId" IS NOT NULL' }) @Column({ type: 'uuid', nullable: true }) propertyId: string | null;
  @Column() propertyLabel: string;
  @Column({ nullable: true }) quotationRef: string;
  @Money() amount: number;
  @Column({ default: 'UNPAID' }) paymentStatus: string; // UNPAID | PARTIAL | PAID
  @Column({ nullable: true }) invoiceRef: string;
  @Column({ default: 'PENDING_PAYMENT' }) entitlementStatus: string; // PENDING_PAYMENT | PAID | ASSIGNED | ACTIVE | SUSPENDED | CLOSED
  @Column({ type: 'date', nullable: true }) deliveryDate: string;
  @Column({ type: 'date', nullable: true }) acceptanceDate: string;
  @Column({ type: 'date', nullable: true }) warrantyStart: string;
  @Column({ type: 'date', nullable: true }) warrantyEnd: string;
  @Column({ type: 'text', nullable: true }) coveredScope: string;
  @Column({ type: 'text', nullable: true }) exclusions: string;
  @Column({ nullable: true }) supportContact: string;
  @Column({ type: 'text', nullable: true }) supportAgreement: string;
  @Column({ default: false }) isAdditional: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class AdditionalPropertyRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') ownerId: string;
  @Column() proposedName: string;
  @Column() address: string;
  @Column() city: string;
  @Column({ type: 'text', nullable: true }) notes: string;
  @Money({ nullable: true, default: undefined }) quoteAmount: number;
  @Column({ nullable: true }) paymentRef: string;
  @Column({ default: 'PENDING' }) status: string; // PENDING | APPROVED | REJECTED
  @Column({ type: 'text', nullable: true }) decisionNote: string;
  @Column({ type: 'uuid', nullable: true }) deciderId: string;
  @Column({ type: 'uuid', nullable: true }) purchaseId: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class FeatureRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid', nullable: true }) propertyId: string;
  @Column({ type: 'uuid', nullable: true }) requesterId: string;
  @Column() title: string;
  @Column({ type: 'text' }) description: string;
  @Column({ default: 'ENHANCEMENT' }) kind: string; // BUG | ENHANCEMENT
  @Column({ default: 'SUBMITTED' }) status: string;
  @Column({ type: 'int', nullable: true }) estimateDays: number;
  @Money({ nullable: true, default: undefined }) quoteAmount: number;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class SupportCase {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid', nullable: true }) propertyId: string;
  @Column() title: string;
  @Column({ type: 'text' }) description: string;
  @Column({ default: 'MEDIUM' }) priority: string;
  @Column({ default: 'OPEN' }) status: string; // OPEN | IN_PROGRESS | RESOLVED | CLOSED
  @Column({ type: 'uuid', nullable: true }) assigneeId: string;
  @Column({ type: 'text', nullable: true }) resolution: string;
  @Column({ type: 'jsonb', default: () => "'[]'" }) comments: any[];
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class SystemSetting {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() key: string;
  @Column({ type: 'jsonb' }) value: any;
}

@Entity()
export class StaffMembership {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') userId: string;
  @Index() @Column('uuid') propertyId: string;
  @Column({ default: 'RECEPTION' }) template: string;
  @Column('text', { array: true, default: () => "'{}'" }) permissions: string[];
  @Column({ default: 'ACTIVE' }) status: string; // INVITED | ACTIVE | SUSPENDED | REVOKED
  @Column({ type: 'uuid', nullable: true }) invitedById: string;
  @Column({ type: 'timestamptz', nullable: true }) revokedAt: Date;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class Notification {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') userId: string;
  @Column() title: string;
  @Column({ type: 'text' }) body: string;
  @Column({ type: 'varchar', nullable: true }) link: string | null;
  @Column({ default: false }) read: boolean;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class FileRecord {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column({ type: 'uuid', nullable: true }) propertyId: string | null;
  @Column('uuid') uploaderId: string;
  @Column() purpose: string; // PROPERTY_MEDIA | ISSUE_PHOTO | PAYMENT_PROOF | DOCUMENT | EXPENSE | EVIDENCE
  @Column() filename: string;
  @Column() mime: string;
  @Column() size: number;
  @Column() storageKey: string;
  @Column({ default: false }) isPublic: boolean; // only published property gallery images
  @Column({ default: 0 }) position: number;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class AuditLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid', nullable: true }) actorId: string;
  @Column({ type: 'varchar', nullable: true }) actorName: string;
  @Column({ type: 'varchar', nullable: true }) actorRole: string;
  @Column() action: string;
  @Column() entity: string;
  @Column({ type: 'varchar', nullable: true }) entityId: string;
  @Index() @Column({ type: 'uuid', nullable: true }) propertyId: string;
  @Column({ default: 'SUCCESS' }) outcome: string;
  @Column({ type: 'text', nullable: true }) reason: string;
  @Column({ type: 'jsonb', nullable: true }) summary: any;
  @Column({ type: 'varchar', nullable: true }) ip: string;
  @Index() @CreateDateColumn() createdAt: Date;
}

/** Transactional outbox: an email row is written in the same transaction as the event that caused it, then delivered with retries. */
@Entity()
@Index(['status', 'nextAttemptAt'])
export class EmailOutbox {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid', nullable: true }) userId: string | null;
  @Column() toEmail: string;
  @Column() subject: string;
  @Column({ type: 'text' }) textBody: string;
  @Column({ type: 'text' }) htmlBody: string;
  @Column({ default: 'NOTIFICATION' }) kind: string; // NOTIFICATION | PASSWORD_RESET | SET_PASSWORD | TEST
  @Column({ default: 'PENDING' }) status: string; // PENDING | SENDING | SENT | FAILED
  @Column({ default: 0 }) attempts: number;
  @Column({ type: 'timestamptz', default: () => 'now()' }) nextAttemptAt: Date;
  @Column({ type: 'text', nullable: true }) lastError: string | null;
  @Column({ type: 'timestamptz', nullable: true }) sentAt: Date | null;
  @CreateDateColumn() createdAt: Date;
}
