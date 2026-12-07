import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { AuditLog, Notification, User } from '../entities';
import { MailService } from './mail.service';

@Injectable()
export class AuditService {
  constructor(@InjectRepository(AuditLog) private repo: Repository<AuditLog>) {}
  async log(
    actor: Pick<User, 'id' | 'name' | 'role'> | null,
    action: string, entity: string, entityId?: string,
    opts: { propertyId?: string; reason?: string; summary?: any; outcome?: string; em?: EntityManager } = {},
  ) {
    const repo = opts.em ? opts.em.getRepository(AuditLog) : this.repo;
    await repo.save(repo.create({
      actorId: actor?.id, actorName: actor?.name, actorRole: actor?.role, action, entity, entityId,
      propertyId: opts.propertyId, reason: opts.reason, summary: opts.summary, outcome: opts.outcome || 'SUCCESS',
    }));
  }
}

@Injectable()
export class NotifyService {
  constructor(@InjectRepository(Notification) private repo: Repository<Notification>, @InjectRepository(User) private users: Repository<User>, private mail: MailService) {}
  async to(userId: string | string[], title: string, body: string, link?: string, em?: EntityManager) {
    const ids = (Array.isArray(userId) ? userId : [userId]).filter(Boolean);
    if (!ids.length) return;
    const repo = em ? em.getRepository(Notification) : this.repo;
    await repo.save(ids.map((id) => repo.create({ userId: id, title, body, link: link ?? null })));
    await this.emailCopies(ids, title, body, em);
  }
  /** Every in-app notification is also emailed (unless the user opted out). Written to the outbox in the same transaction. */
  private async emailCopies(ids: string[], title: string, body: string, em?: EntityManager) {
    if (!this.mail.enabled) return;
    const urepo = em ? em.getRepository(User) : this.users;
    const us = await urepo.find({ where: { id: In(ids), status: 'ACTIVE', emailNotifications: true }, select: ['id', 'email', 'name'] });
    for (const u of us) {
      await this.mail.enqueue({ to: u.email, userId: u.id, subject: title, title, body: `Hi ${u.name.split(' ')[0]},\n\n${body}`, cta: { label: 'Open PG Manager', url: `${this.mail.appUrl()}/#/notifications` } }, em);
    }
  }
  async toRole(role: string, title: string, body: string, link?: string) {
    const us = await this.users.find({ where: { role, status: 'ACTIVE' }, select: ['id'] });
    await this.to(us.map((u) => u.id), title, body, link);
  }
  async toUsers(ids: string[], title: string, body: string, link?: string) { await this.to(ids, title, body, link); }
}
