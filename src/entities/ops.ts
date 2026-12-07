import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';

@Entity()
export class Issue {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column({ type: 'uuid', nullable: true }) stayId: string | null;
  @Column('uuid') raisedById: string;
  @Column() category: string;
  @Column() title: string;
  @Column({ type: 'text' }) description: string;
  @Column({ default: 'NORMAL' }) urgency: string; // LOW | NORMAL | HIGH | URGENT
  @Column({ default: 'RAISED' }) status: string; // RAISED | ASSIGNED | IN_PROGRESS | BLOCKED | RESOLVED | REOPENED | CLOSED
  @Column({ type: 'uuid', nullable: true }) assigneeId: string | null;
  @Column({ type: 'date', nullable: true }) targetDate: string | null;
  @Column({ type: 'text', nullable: true }) resolution: string;
  @Column({ type: 'timestamptz', nullable: true }) resolvedAt: Date | null;
  @Column({ type: 'uuid', nullable: true }) photoFileId: string | null;
  @Column({ type: 'jsonb', default: () => "'[]'" }) history: any[];
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity()
export class IssueComment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') issueId: string;
  @Column('uuid') authorId: string;
  @Column() authorName: string;
  @Column({ type: 'text' }) body: string;
  @Column({ default: false }) internal: boolean;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class HousekeepingTask {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column() title: string;
  @Column({ default: 'ROOM' }) area: string; // ROOM | BATHROOM | COMMON | FACILITY
  @Column({ type: 'uuid', nullable: true }) roomId: string | null;
  @Column({ type: 'uuid', nullable: true }) bedId: string | null; // cleaning-hold bed released when completed
  @Column({ default: 'NORMAL' }) priority: string;
  @Column({ default: 'PENDING' }) status: string; // PENDING | ASSIGNED | IN_PROGRESS | COMPLETED | CANCELLED
  @Column({ type: 'uuid', nullable: true }) assigneeId: string | null;
  @Column({ type: 'timestamptz' }) dueAt: Date;
  @Column({ type: 'varchar', nullable: true }) recurrence: string | null; // DAILY | WEEKLY
  @Column({ type: 'text', nullable: true }) note: string;
  @Column({ type: 'timestamptz', nullable: true }) completedAt: Date | null;
  @Column({ type: 'uuid', nullable: true }) evidenceFileId: string | null;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class Notice {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column({ type: 'uuid', nullable: true }) propertyId: string | null;
  @Column() title: string;
  @Column({ type: 'text' }) message: string;
  @Column({ default: 'RESIDENTS' }) audience: string; // RESIDENTS | STAFF | PROSPECTS | ALL
  @Column({ default: 'PUBLISHED' }) status: string; // DRAFT | SCHEDULED | PUBLISHED | EXPIRED | ARCHIVED
  @Column({ default: false }) critical: boolean;
  @Column({ type: 'timestamptz', default: () => 'now()' }) publishAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) expiresAt: Date | null;
  @Column({ type: 'uuid', nullable: true }) createdById: string;
  @CreateDateColumn() createdAt: Date;
}

@Entity()
@Unique(['noticeId', 'userId'])
export class NoticeRead {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') noticeId: string;
  @Column('uuid') userId: string;
  @Column({ default: false }) acknowledged: boolean;
  @CreateDateColumn() readAt: Date;
}

@Entity()
export class VisitorLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Column() visitorName: string;
  @Column() purpose: string;
  @Column({ type: 'uuid', nullable: true }) residentStayId: string;
  @Column({ type: 'timestamptz', default: () => 'now()' }) entryAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) exitAt: Date | null;
  @Column({ type: 'uuid', nullable: true }) recordedById: string;
}

/** One row per reminder sent, so a bill is never nagged twice for the same reason on the same day. */
@Entity()
@Index(['billId', 'kind', 'createdAt'])
export class ReminderLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') billId: string;
  @Column() kind: string; // DUE_SOON | OVERDUE
  @CreateDateColumn() createdAt: Date;
}

@Entity()
export class WaitlistEntry {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') propertyId: string;
  @Index() @Column('uuid') userId: string;
  @Column() phone: string;
  @Column({ type: 'int', nullable: true }) sharing: number | null;
  @Column({ type: 'text', nullable: true }) note: string | null;
  @Column({ default: 'ACTIVE' }) status: string; // ACTIVE | NOTIFIED | CANCELLED
  @Column({ type: 'timestamptz', nullable: true }) notifiedAt: Date | null;
  @CreateDateColumn() createdAt: Date;
}
