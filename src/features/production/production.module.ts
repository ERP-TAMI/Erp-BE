import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PRODUCTION_ENTITIES } from './entities';
import { Style } from '../styles/entities/Style.entity';
import { StyleDocument } from '../styles/entities/StyleDocument.entity';
import { Document } from '../documents/entities/Document.entity';
import { Bom } from '../boms/entities/Bom.entity';
import { BomLine } from '../boms/entities/BomLine.entity';
import { PurchaseOrder } from '../purchase-orders/entities/PurchaseOrder.entity';
import { PurchaseOrderProduct } from '../purchase-orders/entities/PurchaseOrderProduct.entity';
import { PurchaseOrderProductColor } from '../purchase-orders/entities/PurchaseOrderProductColor.entity';
import { PurchaseOrderProductColorSize } from '../purchase-orders/entities/PurchaseOrderProductColorSize.entity';
import { Workshop } from '../master-data/entities/Workshop.entity';
import { User } from '../auth/entities/User.entity';
import { UserRole } from '../auth/entities/UserRole.entity';
import { Role } from '../auth/entities/Role.entity';
import { StorageModule } from '../storage/storage.module';
import { AuditModule } from '../audit/audit.module';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';
import { StyleProductionDocsController } from './style-production-docs.controller';
import { StyleProductionDocsService } from './style-production-docs.service';
import { ProductionPlansController } from './plans/production-plans.controller';
import { ProductionPlansService } from './plans/production-plans.service';
import { ProductionPlansPolicy } from './plans/production-plans.policy';
import { ProductionPlanMetricsService } from './plans/production-plan-metrics.service';
import { ProductionPlanAssignmentsService } from './plans/production-plan-assignments.service';
import { DynamicTargetEngineService } from './plans/dynamic-target-engine.service';
import { ProductionPlanTransferService } from './plans/production-plan-transfer.service';
import { ProductionPlanExcelService } from './plans/production-plan-excel.service';
import { ProductionPlansSseService } from './plans/production-plans-sse.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ...PRODUCTION_ENTITIES,
      Style,
      StyleDocument,
      Document,
      Bom,
      BomLine,
      PurchaseOrder,
      PurchaseOrderProduct,
      PurchaseOrderProductColor,
      PurchaseOrderProductColorSize,
      Workshop,
      User,
      UserRole,
      Role,
    ]),
    StorageModule,
    AuditModule,
  ],
  controllers: [
    ProductionController,
    StyleProductionDocsController,
    ProductionPlansController,
  ],
  providers: [
    ProductionService,
    StyleProductionDocsService,
    ProductionPlansPolicy,
    ProductionPlanMetricsService,
    ProductionPlansSseService,
    ProductionPlanAssignmentsService,
    ProductionPlansService,
    DynamicTargetEngineService,
    ProductionPlanTransferService,
    ProductionPlanExcelService,
  ],
  exports: [
    ProductionService,
    StyleProductionDocsService,
    ProductionPlansService,
    ProductionPlansPolicy,
    ProductionPlanMetricsService,
  ],
})
export class ProductionModule {}
