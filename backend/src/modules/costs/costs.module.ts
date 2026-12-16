import { Module } from '@nestjs/common'
import { ProjectsModule } from '../projects/projects.module'
import { CostsController } from './costs.controller'
import { CostsService } from './costs.service'
import { CostDashboardsController, CostPurchasesController } from './cost-dashboards.controller'
import { CostDashboardsService } from './cost-dashboards.service'

@Module({
  imports: [ProjectsModule],
  controllers: [CostsController, CostDashboardsController, CostPurchasesController],
  providers: [CostsService, CostDashboardsService],
})
export class CostsModule {}
