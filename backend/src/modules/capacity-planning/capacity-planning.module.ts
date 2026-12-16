import { Module } from '@nestjs/common'
import { CapacityPlanningController } from './capacity-planning.controller'
import { CapacityPlanningService } from './capacity-planning.service'

// Capacity Planning R1 (S31-CP, plan capacity-planning/dev-plan-v1.md): rough-cut tons per stage per month, scenarios,
// make-or-buy. Reads cost_rate (CAP-*) only; never touches MO / WO / prod_schedule.
@Module({
  controllers: [CapacityPlanningController],
  providers: [CapacityPlanningService],
})
export class CapacityPlanningModule {}
