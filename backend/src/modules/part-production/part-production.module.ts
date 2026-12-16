import { Module } from '@nestjs/common'
import { PlatesController } from './plates.controller'
import { PlatesService } from './plates.service'
import { CuttingOrdersController } from './cutting-orders.controller'
import { CuttingOrdersService } from './cutting-orders.service'
import { KitController } from './kit.controller'
import { KitService } from './kit.service'

// Part Production P1 (plan: part-production/p1-dev-plan.md): plate stock, Cutting Orders, part QR tags, kit status.
@Module({
  controllers: [PlatesController, CuttingOrdersController, KitController],
  providers: [PlatesService, CuttingOrdersService, KitService],
})
export class PartProductionModule {}
