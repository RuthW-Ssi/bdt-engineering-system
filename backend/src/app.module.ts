import { Module } from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { ApiRateLimitGuard } from './common/guards/api-rate-limit.guard'
import { CustomerScopeInterceptor } from './common/customer-scope/customer-scope.interceptor'
import { ConfigModule } from '@nestjs/config'
import { validate } from './config/configuration'
import { PrismaModule } from './prisma/prisma.module'
import { HealthModule } from './health/health.module'
import { MasterDataModule } from './modules/master-data/master-data.module'
import { MailModule } from './modules/mail/mail.module'
import { MaterialsModule } from './modules/materials/materials.module'
// Sprint 2
import { MarkPrefixModule } from './modules/mark-prefix-master/mark-prefix.module'
import { ProjectsModule } from './modules/projects/projects.module'
import { ProjectZonesModule } from './modules/project-zones/project-zones.module'
import { ProductsModule } from './modules/products/products.module'
// Sprint 3
import { BomsModule } from './modules/boms/boms.module'
import { FileStorageModule } from './modules/file-storage/file-storage.module'
import { DrawingsModule } from './modules/drawings/drawings.module'
// Sprint 4
import { RoutingsModule } from './modules/routings/routings.module'
// Sprint 6
import { AuthModule } from './modules/auth/auth.module'
import { CustomersModule } from './modules/customers/customers.module'
import { SubZonesModule } from './modules/sub-zones/sub-zones.module'
// Sprint 7
import { BomUploadModule } from './modules/bom-upload/bom-upload.module'
// Sprint 10
import { ProductDerivationModule } from './modules/product-derivation/product-derivation.module'
// Sprint 11
import { ProductLibraryModule } from './modules/product-library/product-library.module'
// Sprint 12
import { ActivitiesModule } from './modules/activities/activities.module'
import { MachinesModule } from './modules/machines/machines.module'
import { ManufacturingOrdersModule } from './modules/manufacturing-orders/manufacturing-orders.module'
import { WorkOrdersModule } from './modules/work-orders/work-orders.module'
// Cutting Plan
import { CuttingPlanModule } from './modules/cutting-plan/cutting-plan.module'
import { CuttingPlanTestModule } from './modules/cutting-plan-test/cutting-plan-test.module'
import { CuttingPlanPlateTestModule } from './modules/cutting-plan-plate-test/cutting-plan-plate-test.module'
// Sprint 23
import { BimModule } from './modules/bim/bim.module'
// Sprint 27
import { UsersModule } from './modules/users/users.module'
import { DocumentsModule } from './modules/documents/documents.module'
import { CostsModule } from './modules/costs/costs.module'
import { PartProductionModule } from './modules/part-production/part-production.module'
import { MachineCapabilityModule } from './modules/machine-capability/machine-capability.module'
import { CapacityPlanningModule } from './modules/capacity-planning/capacity-planning.module'

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate }),
    PrismaModule,
    HealthModule,
    // Sprint 6: AuthModule first — registers JwtModule globally
    AuthModule,
    MasterDataModule,
    MailModule,
    MaterialsModule,
    // Sprint 2
    MarkPrefixModule,
    ProjectsModule,
    ProjectZonesModule,
    ProductsModule,
    // Sprint 3
    BomsModule,
    FileStorageModule,
    DrawingsModule,
    // Sprint 4
    RoutingsModule,
    // Sprint 6
    CustomersModule,
    SubZonesModule,
    // Sprint 7
    BomUploadModule,
    // Sprint 10
    ProductDerivationModule,
    // Sprint 11
    ProductLibraryModule,
    // Sprint 12
    ActivitiesModule,
    MachinesModule,
    // Sprint 13
    ManufacturingOrdersModule,
    // Sprint 14
    WorkOrdersModule,
    // Cutting Plan
    CuttingPlanModule,
    CuttingPlanTestModule,
    CuttingPlanPlateTestModule,
    // Sprint 23
    BimModule,
    // Sprint 27
    UsersModule,
    DocumentsModule,
    CostsModule,
    PartProductionModule,
    MachineCapabilityModule, // S30-CAP CNC capability check
    CapacityPlanningModule, // S31-CP Capacity Planning
  ],
  // Customer users: default-deny + project scoping + weight/date stripping
  providers: [
    { provide: APP_INTERCEPTOR, useClass: CustomerScopeInterceptor },
    { provide: APP_GUARD, useClass: ApiRateLimitGuard }, // every route, 2026-11-05
  ],
})
export class AppModule {}
