import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { randomBytes, createHash } from 'crypto';
import { Repository } from 'typeorm';
import { OwnerApplication, Property, StaffMembership, Stay, User } from '../entities';
import { AuditService, NotifyService } from '../common/services';
import { MailService, sha } from '../common/mail.service';
import { OPEN_STAY } from '../common/constants';
import { authenticator } from 'otplib';
import { ChangePasswordDto, ForgotDto, LoginDto, RegisterDto, ResetDto, TwoFactorCodeDto, TwoFactorOffDto, UpdateProfileDto } from './auth.dto';


@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(OwnerApplication) private apps: Repository<OwnerApplication>,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(StaffMembership) private members: Repository<StaffMembership>,
    @InjectRepository(Stay) private stays: Repository<Stay>,
    private jwt: JwtService, private audit: AuditService, private notify: NotifyService, private mail: MailService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase().trim();
    if (await this.users.findOne({ where: { email } }))
      throw new BadRequestException({ code: 'EMAIL_TAKEN', message: 'An account with this email already exists. Try signing in.' });
    if (dto.role === 'OWNER' && (!dto.businessName || !dto.address || !dto.city))
      throw new BadRequestException({ code: 'OWNER_DETAILS_REQUIRED', message: 'Business name, address and city are required for owners.' });
    const user = await this.users.save(this.users.create({
      email, name: dto.name.trim(), phone: dto.phone, role: dto.role,
      passwordHash: await bcrypt.hash(dto.password, 11),
      status: dto.role === 'OWNER' ? 'PENDING' : 'ACTIVE',
    }));
    if (dto.role === 'OWNER') {
      await this.apps.save(this.apps.create({ userId: user.id, businessName: dto.businessName, address: dto.address, city: dto.city, idProofType: dto.idProofType, idProofNo: dto.idProofNo, notes: dto.notes }));
      await this.notify.toRole('PLATFORM_ADMIN', 'New owner application', `${dto.businessName} (${user.name}) is waiting for review.`, '/admin/applications');
    }
    await this.audit.log(user, 'REGISTER', 'User', user.id, { summary: { role: dto.role } });
    await this.mail.enqueue(dto.role === 'OWNER'
      ? { to: user.email, userId: user.id, kind: 'WELCOME', subject: 'We received your owner application', title: 'Application received', body: `Hi ${user.name.split(' ')[0]},\n\nThanks for applying. Our team reviews every owner account before it goes live. We'll email you as soon as a decision is made.` }
      : { to: user.email, userId: user.id, kind: 'WELCOME', subject: 'Welcome to PG Manager', title: 'Welcome aboard', body: `Hi ${user.name.split(' ')[0]},\n\nYour account is ready. Search PGs, check real bed availability and send booking requests in a few taps.`, cta: { label: 'Find a PG', url: this.mail.appUrl() } });
    if (user.status === 'PENDING')
      return { pendingApproval: true, message: 'Application received. You can sign in once an administrator approves your account.' };
    return this.session(user);
  }

  async login(dto: LoginDto, ip?: string) {
    const email = dto.email.toLowerCase().trim();
    const user = await this.users.createQueryBuilder('u').addSelect(['u.passwordHash', 'u.failedLogins', 'u.lockedUntil', 'u.totpSecret']).where('u.email = :email', { email }).getOne();
    const bad = new UnauthorizedException({ code: 'BAD_CREDENTIALS', message: 'Email or password is incorrect.' });
    if (!user) throw bad;
    if (user.lockedUntil && user.lockedUntil > new Date())
      throw new ForbiddenException({ code: 'ACCOUNT_LOCKED', message: 'Too many failed attempts. Try again in a few minutes.' });
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) {
      user.failedLogins = (user.failedLogins || 0) + 1;
      if (user.failedLogins >= 5) { user.lockedUntil = new Date(Date.now() + 10 * 60000); user.failedLogins = 0; }
      await this.users.save(user);
      await this.audit.log(null, 'LOGIN_FAILED', 'User', user.id, { outcome: 'FAILURE' });
      throw bad;
    }
    if (user.status === 'PENDING') throw new ForbiddenException({ code: 'ACCOUNT_PENDING', message: 'Your account is waiting for administrator approval.' });
    if (user.status === 'REJECTED') throw new ForbiddenException({ code: 'ACCOUNT_REJECTED', message: 'Your application was not approved. Contact support for details.' });
    if (user.status !== 'ACTIVE') throw new ForbiddenException({ code: 'ACCOUNT_' + user.status, message: 'Your account is not active. Contact support.' });
    if (user.totpEnabled && user.totpSecret) {
      if (!dto.code) throw new UnauthorizedException({ code: 'TWO_FACTOR_REQUIRED', message: 'Enter the 6-digit code from your authenticator app.' });
      if (!authenticator.check(dto.code, user.totpSecret)) {
        user.failedLogins = (user.failedLogins || 0) + 1;
        if (user.failedLogins >= 5) { user.lockedUntil = new Date(Date.now() + 10 * 60000); user.failedLogins = 0; }
        await this.users.save(user);
        await this.audit.log(null, 'LOGIN_2FA_FAILED', 'User', user.id, { outcome: 'FAILURE' });
        throw new UnauthorizedException({ code: 'BAD_TWO_FACTOR', message: 'That code is not correct. Check the time on your phone and try again.' });
      }
    }
    user.failedLogins = 0; user.lockedUntil = null; user.lastLoginAt = new Date();
    await this.users.save(user);
    return this.session(user);
  }

  // ---- two-factor (TOTP, RFC 6238) ----
  async twoFactorSetup(user: User) {
    if (user.totpEnabled) throw new BadRequestException({ code: 'TWO_FACTOR_ON', message: 'Two-factor login is already on.' });
    const secret = authenticator.generateSecret();
    await this.users.update(user.id, { totpSecret: secret });
    return { secret, otpauthUrl: authenticator.keyuri(user.email, 'PG Manager', secret) };
  }
  async twoFactorEnable(user: User, dto: TwoFactorCodeDto) {
    const u = await this.users.createQueryBuilder('u').addSelect('u.totpSecret').where('u.id = :id', { id: user.id }).getOne();
    if (!u?.totpSecret) throw new BadRequestException({ code: 'NO_SETUP', message: 'Start the setup first.' });
    if (!authenticator.check(dto.code, u.totpSecret)) throw new BadRequestException({ code: 'BAD_TWO_FACTOR', message: 'That code is not correct. Check the time on your phone and try again.' });
    await this.users.update(user.id, { totpEnabled: true });
    await this.audit.log(user, 'TWO_FACTOR_ENABLED', 'User', user.id);
    await this.notify.to(user.id, 'Two-factor login turned on', 'You will now need a code from your authenticator app to sign in.', '/profile');
    return { totpEnabled: true };
  }
  async twoFactorDisable(user: User, dto: TwoFactorOffDto) {
    const u = await this.users.createQueryBuilder('u').addSelect(['u.passwordHash', 'u.totpSecret']).where('u.id = :id', { id: user.id }).getOne();
    if (!(await bcrypt.compare(dto.password, u.passwordHash))) throw new BadRequestException({ code: 'BAD_PASSWORD', message: 'Your password is incorrect.' });
    if (!u.totpEnabled || !authenticator.check(dto.code, u.totpSecret || '')) throw new BadRequestException({ code: 'BAD_TWO_FACTOR', message: 'That code is not correct.' });
    await this.users.update(user.id, { totpEnabled: false, totpSecret: null });
    await this.audit.log(user, 'TWO_FACTOR_DISABLED', 'User', user.id);
    return { totpEnabled: false };
  }

  private async session(user: User) {
    const token = await this.jwt.signAsync({ sub: user.id, role: user.role });
    return { token, user: await this.context(user) };
  }

  /** Everything the client needs to render the right shell for this user. */
  async context(user: User) {
    const base = { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role, status: user.status, emailNotifications: user.emailNotifications, totpEnabled: user.totpEnabled };
    if (user.role === 'OWNER') {
      const properties = await this.props.find({ where: { ownerId: user.id }, order: { createdAt: 'ASC' } });
      return { ...base, properties: properties.filter((p) => p.status !== 'ARCHIVED').map((p) => ({ id: p.id, name: p.name, city: p.city, status: p.status, currency: p.currency })), permissions: ['*'] };
    }
    if (user.role === 'STAFF') {
      const ms = await this.members.find({ where: { userId: user.id, status: 'ACTIVE' } });
      const properties = ms.length ? await this.props.findByIds(ms.map((m) => m.propertyId)) : [];
      return { ...base, properties: properties.map((p) => ({ id: p.id, name: p.name, city: p.city, status: p.status, currency: p.currency, permissions: ms.find((m) => m.propertyId === p.id)?.permissions || [] })), permissions: ms[0]?.permissions || [] };
    }
    if (user.role === 'RESIDENT') {
      const stay = await this.stays.createQueryBuilder('s').where('s.residentId = :id AND s.status IN (:...st)', { id: user.id, st: OPEN_STAY }).getOne();
      const p = stay ? await this.props.findOne({ where: { id: stay.propertyId } }) : null;
      return { ...base, stayId: stay?.id, property: p ? { id: p.id, name: p.name, currency: p.currency } : null };
    }
    return base;
  }

  me(user: User) { return this.context(user); }

  async updateProfile(user: User, dto: UpdateProfileDto) {
    Object.assign(user, dto);
    await this.users.save(user);
    return this.context(user);
  }

  async changePassword(user: User, dto: ChangePasswordDto) {
    const u = await this.users.createQueryBuilder('u').addSelect('u.passwordHash').where('u.id = :id', { id: user.id }).getOne();
    if (!(await bcrypt.compare(dto.current, u.passwordHash)))
      throw new BadRequestException({ code: 'BAD_CURRENT_PASSWORD', message: 'Current password is incorrect.' });
    u.passwordHash = await bcrypt.hash(dto.password, 11);
    await this.users.save(u);
    await this.audit.log(user, 'PASSWORD_CHANGED', 'User', user.id);
    await this.mail.enqueue({ to: user.email, userId: user.id, kind: 'SECURITY', subject: 'Your PG Manager password was changed', title: 'Password changed', body: `Hi ${user.name.split(' ')[0]},\n\nYour password was just changed. If this wasn't you, reset it straight away from the sign-in page.`, footer: 'This is a security email about your account.' });
    return { ok: true };
  }

  async forgot(dto: ForgotDto) {
    const user = await this.users.findOne({ where: { email: dto.email.toLowerCase().trim() } });
    const out: any = { ok: true, message: 'If that email exists, a reset link has been sent.' };
    if (user && ['ACTIVE', 'PENDING'].includes(user.status)) {
      const { token, sent } = await this.mail.sendReset(user);
      // Only when no mail server is configured AND we are not in production: hand the token back so local development still works.
      if (!sent && process.env.NODE_ENV !== 'production') { out.devResetToken = token; console.log(`[dev] password reset token for ${user.email}: ${token}`); }
    }
    return out;
  }

  async reset(dto: ResetDto) {
    const user = await this.users.createQueryBuilder('u').addSelect(['u.resetToken', 'u.resetExpires']).where('u.resetToken = :t', { t: sha(dto.token) }).getOne();
    if (!user || !user.resetExpires || user.resetExpires < new Date())
      throw new BadRequestException({ code: 'RESET_INVALID', message: 'This reset link is invalid or has expired.' });
    user.passwordHash = await bcrypt.hash(dto.password, 11);
    user.resetToken = null; user.resetExpires = null;
    await this.users.save(user);
    await this.audit.log(user, 'PASSWORD_RESET', 'User', user.id);
    await this.mail.enqueue({ to: user.email, userId: user.id, kind: 'SECURITY', subject: 'Your PG Manager password was changed', title: 'Password changed', body: `Hi ${user.name.split(' ')[0]},\n\nYour password was just changed. If this wasn't you, reset it again straight away and contact your property owner.`, footer: 'This is a security email about your account.' });
    return { ok: true };
  }
}
