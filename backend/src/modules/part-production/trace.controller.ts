import { Controller, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { TraceService } from './trace.service'

// Part Production P2 — heat ↔ assembly traceability and gate settings (WP-A4). Skeleton from WP-A1; routes added by WP-A4 (plan p2-dev-plan.md §4).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class TraceController {
  constructor(private readonly svc: TraceService) {}
}
