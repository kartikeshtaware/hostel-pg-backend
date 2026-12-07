import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminController } from './admin/admin.controller';
import { AdminService } from './admin/admin.service';
import { AuthModule } from './auth/auth.module';
import { AllExceptionsFilter } from './common/filters';
import { CommonModule } from './common/common.module';
import { JwtAuthGuard, RolesGuard } from './common/guards';
import { dataSourceOptions } from './database/data-source';
import { FilesModule } from './files/files.module';
import { MeController } from './me/me.controller';
import { BillingService } from './property/billing.service';
import { BookingsService } from './property/bookings.service';
import { ExtrasService } from './property/extras.service';
import { InventoryService } from './property/inventory.service';
import { OpsService } from './property/ops.service';
import { PropertyController } from './property/property.controller';
import { PublicController } from './property/public.controller';
import { ReportsService } from './property/reports.service';
import { StaysService } from './property/stays.service';
import { Scheduler } from './scheduler';

@Module({
  imports: [
    TypeOrmModule.forRoot({ ...dataSourceOptions, autoLoadEntities: false } as any),
    ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 300 }], skipIf: () => process.env.NODE_ENV === 'test' }),
    CommonModule, AuthModule, FilesModule,
  ],
  controllers: [AdminController, PropertyController, PublicController, MeController],
  providers: [
    AdminService, InventoryService, BookingsService, StaysService, BillingService, OpsService, ReportsService, ExtrasService, Scheduler,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
