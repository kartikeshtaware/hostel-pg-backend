import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import { Money } from './shared';

@Entity()
export class Floor {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column() name: string;
  @Column({ default: 0 }) position: number;
  @Column({ default: false }) archived: boolean;
}

@Entity()
@Unique(['propertyId', 'number'])
export class Room {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column({ type: 'uuid', nullable: true }) floorId: string | null;
  @Column() number: string;
  @Column({ default: 'SHARED' }) type: string; // SINGLE | SHARED | DORM
  @Column({ default: 1 }) capacity: number;
  @Money() rent: number; // monthly rent per bed
  @Column('text', { array: true, default: () => "'{}'" }) amenities: string[];
  @Column({ default: false }) archived: boolean;
}

@Entity()
@Unique(['roomId', 'label'])
export class Bed {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column('uuid') roomId: string;
  @Column() label: string;
  @Column({ default: 'VACANT' }) status: string; // VACANT | RESERVED | OCCUPIED | OUT_OF_SERVICE | CLEANING_HOLD
  @Column({ type: 'date', nullable: true }) availableOn: string | null; // drives "Vacant Soon"
  @Column({ default: false }) archived: boolean;
}

/** Date-range allocation of a bed. DB exclusion constraint forbids overlapping ACTIVE rows. */
@Entity()
export class BedAllocation {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') bedId: string;
  @Column() kind: string; // RESERVATION | STAY
  @Column({ default: 'ACTIVE' }) status: string; // ACTIVE | RELEASED
  @Column({ type: 'date' }) startDate: string;
  @Column({ type: 'date', nullable: true }) endDate: string | null;
  @Index() @Column({ type: 'uuid', nullable: true }) stayId: string | null;
  @Index() @Column({ type: 'uuid', nullable: true }) bookingId: string | null;
  @Column({ type: 'text', nullable: true }) note: string;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class BookingRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') propertyId: string;
  @Index() @Column('uuid') userId: string;
  @Column({ type: 'int', nullable: true }) sharing: number | null;
  @Column({ type: 'uuid', nullable: true }) preferredBedId: string | null;
  @Column({ type: 'uuid', nullable: true }) bedId: string | null;
  @Column({ type: 'date' }) moveInDate: string;
  @Column() contactPhone: string;
  @Column({ type: 'text', nullable: true }) message: string;
  @Column({ default: 'PENDING' }) status: string; // PENDING | APPROVED | REJECTED | AWAITING_PAYMENT | CONFIRMED | CANCELLED | EXPIRED
  @Money({ nullable: true, default: undefined }) quotedRent: number;
  @Money({ nullable: true, default: undefined }) advanceAmount: number;
  @Column({ default: false }) advancePaid: boolean;
  @Column({ type: 'text', nullable: true }) ownerNote: string;
  @Column({ type: 'timestamptz', nullable: true }) reservedUntil: Date | null;
  @Column({ type: 'uuid', nullable: true }) decidedById: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class Stay {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Index() @Column('uuid') residentId: string;
  @Column({ type: 'uuid', nullable: true }) bookingId: string | null;
  @Column('uuid') bedId: string;
  @Column({ default: 'ACTIVE' }) status: string; // CHECKED_IN | ACTIVE | MOVE_OUT_REQUESTED | CHECKED_OUT | CANCELLED
  @Column({ type: 'timestamptz' }) checkInAt: Date;
  @Column({ type: 'date', nullable: true }) expectedCheckout: string | null;
  @Column({ type: 'timestamptz', nullable: true }) checkOutAt: Date | null;
  @Money() rent: number;
  @Column({ default: 'MONTHLY' }) billingFrequency: string;
  @Money() deposit: number;
  @Column({ nullable: true }) emergencyName: string;
  @Column({ nullable: true }) emergencyPhone: string;
  @Column({ nullable: true }) idProofType: string;
  @Column({ nullable: true }) idProofNo: string;
  @Column({ type: 'uuid', nullable: true }) idFileId: string | null;
  @Column({ type: 'timestamptz', nullable: true }) agreementAcceptedAt: Date | null;
  @Column({ type: 'varchar', nullable: true }) agreementHash: string | null;
  @Column({ type: 'uuid', nullable: true }) checkedInById: string;
  @Column({ type: 'text', nullable: true }) checkoutNotes: string;
  @Column({ default: false }) keyReturned: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class MoveOutRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') stayId: string;
  @Index() @Column('uuid') propertyId: string;
  @Column({ type: 'date' }) requestedDate: string;
  @Column({ type: 'text', nullable: true }) reason: string;
  @Column({ default: 'PENDING' }) status: string; // PENDING | APPROVED | REJECTED | CANCELLED | COMPLETED
  @Column({ default: false }) noticeShort: boolean;
  @Column({ type: 'text', nullable: true }) ownerNote: string;
  @Column({ type: 'uuid', nullable: true }) decidedById: string;
  @Column({ type: 'jsonb', nullable: true }) settlement: any;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class TransferRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') stayId: string;
  @Index() @Column('uuid') propertyId: string;
  @Column({ type: 'uuid', nullable: true }) fromBedId: string | null;
  @Column({ type: 'uuid', nullable: true }) toBedId: string | null;
  @Column({ type: 'date' }) effectiveDate: string;
  @Column({ type: 'text', nullable: true }) reason: string;
  @Column({ default: 'PENDING' }) status: string;
  @Column({ type: 'uuid', nullable: true }) requestedById: string;
  @Column({ type: 'uuid', nullable: true }) decidedById: string;
  @Column({ type: 'text', nullable: true }) ownerNote: string;
  @CreateDateColumn() createdAt: Date;
}
