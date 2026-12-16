import { Module } from '@nestjs/common'
import { FileStorageModule } from '../file-storage/file-storage.module'
import { CapabilityController } from './capability.controller'
import { CapabilityService } from './capability.service'

// CNC capability check (S30-CAP, plan part-production/p2-dev-plan.md track B). CapabilityService is exported for
// PartProductionModule (Cutting Order issue gate) — decide() also serves pipe/drill later without a gate.
@Module({
  imports: [FileStorageModule],
  controllers: [CapabilityController],
  providers: [CapabilityService],
  exports: [CapabilityService],
})
export class MachineCapabilityModule {}
