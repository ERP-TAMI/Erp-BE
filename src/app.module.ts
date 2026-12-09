import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { typeOrmConfig } from './database/typeorm.config';
import { AuthModule } from './features/auth/auth.module';
import { MasterDataModule } from './features/master-data/master-data.module';
import { MaterialGroupsModule } from './features/master-data/material-groups/material-groups.module';
import { StagesModule } from './features/master-data/stages/stages.module';
import { StageGroupsModule } from './features/master-data/stage-groups/stage-groups.module';
import { MaterialsModule } from './features/master-data/materials/materials.module';
import { UnitsModule } from './features/master-data/units/units.module';
import { WorkshopsModule } from './features/master-data/workshops/workshops.module';
import { SizeChartsModule } from './features/master-data/size-charts/size-charts.module';
import { DocumentsModule } from './features/documents/documents.module';
import { StylesModule } from './features/styles/styles.module';
import { DraftBomsModule } from './features/draft-boms/draft-boms.module';
import { PurchaseOrdersModule } from './features/purchase-orders/purchase-orders.module';
import { BomsModule } from './features/boms/boms.module';
import { ProductionModule } from './features/production/production.module';
import { NotificationsModule } from './features/notifications/notifications.module';
import { AuditModule } from './features/audit/audit.module';
import { PlatformModule } from './features/platform/platform.module';
import { StorageModule } from './features/storage/storage.module';
import { AppLoggerModule } from './common/logger/logger.module';
import { ManagementDashboardModule } from './features/management-dashboard/management-dashboard.module';
import { UserManagementModule } from './features/user-management/user-management.module';
import { ScheduleModule } from '@nestjs/schedule';
import { validateEnvironment } from './config/environment.validation';

const imports = [
  ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
  AppLoggerModule,
  ScheduleModule.forRoot(),
  TypeOrmModule.forRootAsync({ useFactory: typeOrmConfig }),
  AuthModule,
  MasterDataModule,
  MaterialGroupsModule,
  StagesModule,
  StageGroupsModule,
  MaterialsModule,
  UnitsModule,
  WorkshopsModule,
  SizeChartsModule,
  DocumentsModule,
  StylesModule,
  StorageModule,
  DraftBomsModule,
  PurchaseOrdersModule,
  BomsModule,
  ProductionModule,
  NotificationsModule,
  AuditModule,
  PlatformModule,
  ManagementDashboardModule,
  UserManagementModule,
];

@Module({
  imports,
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
