import { Controller, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { CuttingOrdersService } from './cutting-orders.service'

// Part Production P1 — Cutting Orders (WP3). Every route needs @RequiresPermission('part-production', <action>).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class CuttingOrdersController {
  constructor(private readonly svc: CuttingOrdersService) {}
}
