import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Permission } from './constants';

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const Roles = (...roles: string[]) => SetMetadata('roles', roles);
/** Staff need this permission; owners always pass. */
export const Perm = (p: Permission) => SetMetadata('perm', p);
/** Only the property owner (not staff). */
export const OwnerOnly = () => SetMetadata('ownerOnly', true);

export const CurrentUser = createParamDecorator((_d, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user);
export const CurrentProperty = createParamDecorator((_d, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().property);
