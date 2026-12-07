import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Property, StaffMembership, User } from '../entities';
import { IS_PUBLIC } from './decorators';

/** Global guard: verifies the JWT and re-loads the user so suspended/disabled accounts lose access immediately. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private jwt: JwtService, @InjectRepository(User) private users: Repository<User>) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    const header: string = req.headers['authorization'] || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' });
    }
    try {
      const payload = await this.jwt.verifyAsync(token);
      const user = await this.users.findOne({ where: { id: payload.sub } });
      if (!user) throw new Error('no user');
      if (user.status !== 'ACTIVE') {
        if (isPublic) return true;
        throw new ForbiddenException({ code: 'ACCOUNT_' + user.status, message: 'Your account is not active.' });
      }
      req.user = user;
      return true;
    } catch (e) {
      if (e instanceof ForbiddenException) throw e;
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Your session has expired. Please sign in again.' });
    }
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}
  canActivate(ctx: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<string[]>('roles', [ctx.getHandler(), ctx.getClass()]);
    if (!roles?.length) return true;
    const user = ctx.switchToHttp().getRequest().user;
    if (!user || !roles.includes(user.role))
      throw new ForbiddenException({ code: 'FORBIDDEN_ROLE', message: "You don't have access to this area." });
    return true;
  }
}

/**
 * Property-scope guard for /p/:pid/** routes (SRS 16.28, 20: IDOR protection).
 * Owner => must own the property. Staff => active membership + required permission.
 * The client-supplied id is never trusted on its own.
 */
@Injectable()
export class PropertyGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    @InjectRepository(Property) private props: Repository<Property>,
    @InjectRepository(StaffMembership) private members: Repository<StaffMembership>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const user: User = req.user;
    const pid = req.params.pid;
    if (!user) throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' });
    if (!/^[0-9a-f-]{36}$/i.test(pid || '')) throw new ForbiddenException({ code: 'FORBIDDEN_PROPERTY', message: 'Property not available.' });
    const deny = () => new ForbiddenException({ code: 'FORBIDDEN_PROPERTY', message: "You don't have access to this property." });
    const property = await this.props.findOne({ where: { id: pid } });
    if (!property || property.status === 'ARCHIVED') throw deny();

    const need = this.reflector.getAllAndOverride<string>('perm', [ctx.getHandler(), ctx.getClass()]);
    const ownerOnly = this.reflector.getAllAndOverride<boolean>('ownerOnly', [ctx.getHandler(), ctx.getClass()]);
    if (user.role === 'OWNER') {
      if (property.ownerId !== user.id) throw deny();
      req.member = { isOwner: true, permissions: ['*'] };
    } else if (user.role === 'STAFF') {
      const m = await this.members.findOne({ where: { userId: user.id, propertyId: pid, status: 'ACTIVE' } });
      if (!m || ownerOnly) throw deny();
      if (need && !m.permissions.includes(need))
        throw new ForbiddenException({ code: 'FORBIDDEN_PERMISSION', message: "You don't have permission for this action." });
      req.member = { isOwner: false, permissions: m.permissions, membership: m };
    } else throw deny();
    if (property.status === 'SUSPENDED' && req.method !== 'GET')
      throw new ForbiddenException({ code: 'PROPERTY_SUSPENDED', message: 'This property is suspended. Contact support.' });
    req.property = property;
    return true;
  }
}
