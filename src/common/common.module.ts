import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ALL_ENTITIES } from '../entities';
import { JwtAuthGuard, PropertyGuard, RolesGuard } from './guards';
import { MailService } from './mail.service';
import { AuditService, NotifyService } from './services';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature(ALL_ENTITIES as any[]),
    JwtModule.register({ global: true, secret: process.env.JWT_SECRET || 'dev-secret', signOptions: { expiresIn: process.env.JWT_EXPIRES_IN || '12h' } }),
  ],
  providers: [JwtAuthGuard, RolesGuard, PropertyGuard, AuditService, NotifyService, MailService],
  exports: [TypeOrmModule, JwtAuthGuard, RolesGuard, PropertyGuard, AuditService, NotifyService, MailService, JwtModule],
})
export class CommonModule {}
