import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import { Dec, Money } from './shared';

@Entity()
@Unique(['propertyId', 'number'])
export class Bill {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') propertyId: string;
  @Index() @Column('uuid') stayId: string;
  @Column() number: string;
  @Column({ type: 'date' }) periodStart: string;
  @Column({ type: 'date' }) periodEnd: string;
  @Column({ type: 'date' }) dueDate: string;
  @Column({ default: 'ISSUED' }) status: string; // DRAFT | ISSUED | PARTIALLY_PAID | PAID | OVERDUE | CANCELLED
  @Money() total: number;
  @Money() paid: number;
  @Column({ type: 'jsonb', nullable: true }) snapshot: any; // calculation method & basis at issue time
  @Column({ type: 'text', nullable: true }) cancelReason: string;
  @Column({ type: 'uuid', nullable: true }) createdById: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class BillItem {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') billId: string;
  @Column() category: string; // RENT | ELECTRICITY | WATER | FOOD | LAUNDRY | MAINTENANCE | FINE | OTHER | ADJUSTMENT
  @Column() description: string;
  @Dec(12, 3, { default: 1 }) quantity: number;
  @Money() rate: number;
  @Money() amount: number;
}

@Entity()
@Unique(['propertyId', 'mode', 'reference'])
export class Payment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') propertyId: string;
  @Index() @Column({ type: 'uuid', nullable: true }) stayId: string | null;
  @Column({ type: 'uuid', nullable: true }) bookingId: string | null;
  @Column('uuid') payerId: string;
  @Column({ default: 'RENT' }) category: string; // RENT | SECURITY_DEPOSIT | BOOKING_ADVANCE | PREPAYMENT
  @Column() mode: string; // CASH | UPI | BANK
  @Money() claimedAmount: number;
  @Money() verifiedAmount: number;
  @Column({ type: 'varchar', nullable: true }) reference: string | null;
  @Column({ default: 'PENDING_VERIFICATION' }) status: string; // SUBMITTED | PENDING_VERIFICATION | VERIFIED | PARTIALLY_ACCEPTED | REJECTED | REFUNDED
  @Index({ unique: true, where: '"idempotencyKey" IS NOT NULL' }) @Column({ type: 'varchar', nullable: true }) idempotencyKey: string | null;
  @Index({ unique: true, where: '"receiptNo" IS NOT NULL' }) @Column({ type: 'varchar', nullable: true }) receiptNo: string | null;
  @Column({ type: 'uuid', nullable: true }) proofFileId: string | null;
  @Column({ type: 'text', nullable: true }) note: string;
  @Column({ type: 'text', nullable: true }) decisionNote: string;
  @Column({ type: 'uuid', nullable: true }) verifiedById: string;
  @Column({ type: 'timestamptz', nullable: true }) verifiedAt: Date;
  @Column({ type: 'uuid', nullable: true }) billId: string | null;
  @Index() @CreateDateColumn() createdAt: Date;
}

@Entity()
export class PaymentAllocation {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') paymentId: string;
  @Index() @Column('uuid') billId: string;
  @Money() amount: number;
}

/** Immutable deposit / advance ledger. Corrections are compensating entries, never edits. */
@Entity()
export class LedgerEntry {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') propertyId: string;
  @Index() @Column({ type: 'uuid', nullable: true }) stayId: string | null;
  @Column({ type: 'uuid', nullable: true }) userId: string | null;
  @Column() kind: string; // DEPOSIT_RECEIPT | ADVANCE_RECEIPT | PREPAYMENT_RECEIPT | APPLIED_TO_BILL | DEDUCTION | ADJUSTMENT | REFUND
  @Column() bucket: string; // SECURITY_DEPOSIT | BOOKING_ADVANCE | PREPAYMENT
  @Money() amount: number; // + held / - released
  @Column({ type: 'text', nullable: true }) reason: string;
  @Column({ type: 'varchar', nullable: true }) refId: string;
  @Column({ type: 'uuid', nullable: true }) actorId: string;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class Expense {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column() category: string;
  @Money() amount: number;
  @Column({ type: 'date' }) date: string;
  @Column({ type: 'varchar', nullable: true }) payee: string;
  @Column({ default: 'CASH' }) mode: string;
  @Column({ type: 'text', nullable: true }) notes: string;
  @Column({ type: 'uuid', nullable: true }) fileId: string;
  @Column({ type: 'uuid', nullable: true }) issueId: string;
  @Column({ type: 'uuid', nullable: true }) createdById: string;
  @CreateDateColumn() createdAt: Date;
}
