import { Controller, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { BuildupService } from './buildup.service'

// Part Production P2 — kit issue / void, BU pieces, build-up board (WP-A2). Skeleton from WP-A1; routes added by WP-A2 (plan p2-dev-plan.md §4).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class BuildupController {
  constructor(private readonly svc: BuildupService) {}
}
