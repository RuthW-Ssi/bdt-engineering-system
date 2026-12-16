import { Module } from '@nestjs/common'
import { PlatesController } from './plates.controller'
import { PlatesService } from './plates.service'
import { CuttingOrdersController } from './cutting-orders.controller'
import { CuttingOrdersService } from './cutting-orders.service'
import { KitController } from './kit.controller'
import { KitService } from './kit.service'
import { StockController } from './stock.controller'
import { StockService } from './stock.service'
import { BuildupController } from './buildup.controller'
import { BuildupService } from './buildup.service'
import { TraceController } from './trace.controller'
import { TraceService } from './trace.service'
import { RolesService } from './roles.service'
import { KitIssueService } from './kit-issue.service'
import { KitGateService } from './kit-gate.service'
import { MachineCapabilityModule } from '../machine-capability/machine-capability.module'

// Part Production P1 (plan: part-production/p1-dev-plan.md): plate stock, Cutting Orders, part QR tags, kit status.
// P2 (plan: part-production/p2-dev-plan.md): locations + stock moves (A3), roles / kit issue / BU pieces (A2),
// WO release kit gate + traceability (A4). KitGateService is exported for WorkOrdersModule.
// CNC capability check (S30-CAP): CapabilityService gates Cutting Order issue.
@Module({
  imports: [MachineCapabilityModule],
  controllers: [PlatesController, CuttingOrdersController, KitController, StockController, BuildupController, TraceController],
  providers: [PlatesService, CuttingOrdersService, KitService, StockService, BuildupService, TraceService, RolesService, KitIssueService, KitGateService],
  exports: [KitGateService],
})
export class PartProductionModule {}
