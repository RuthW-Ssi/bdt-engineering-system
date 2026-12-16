import { Controller, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { StockService } from './stock.service'

// Part Production P2 — locations, stock on hand, move ledger, transfers (WP-A3). Skeleton from WP-A1; routes added by WP-A3 (plan p2-dev-plan.md §4).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class StockController {
  constructor(private readonly svc: StockService) {}
}
