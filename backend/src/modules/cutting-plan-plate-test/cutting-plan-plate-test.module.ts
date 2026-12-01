import { Module } from '@nestjs/common'
import { CuttingPlanPlateTestController } from './cutting-plan-plate-test.controller'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): kept apart from the real Plate tab and from CP-Shape-Test on purpose; no DB yet.
@Module({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService] })
export class CuttingPlanPlateTestModule {}
