import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CostDashboardsService } from './cost-dashboards.service'
import { DashboardMonthQueryDto, PlantQueryDto } from './dto/dashboards.dto'

// Cost dashboards D8 / D5 / D1 — read-only, costs:view.
@ApiTags('costs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('costs/dashboards')
export class CostDashboardsController {
  constructor(private readonly svc: CostDashboardsService) {}

  @Get('completeness')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'D8 data completeness: per project × data source for a month, rates, import warnings' })
  completeness(@Query() q: DashboardMonthQueryDto) {
    return this.svc.completeness(q.month)
  }

  @Get('production')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'D5 production: kg per process, conversion cost and THB/kg per project and plant, plate yield' })
  production(@Query() q: DashboardMonthQueryDto) {
    return this.svc.production(q.month)
  }

  @Get('plant')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'D9 Bangpakong plant (cost center): budget vs PR + PO + GL by month / account / activity, output kg, THB/kg, absorption' })
  plant(@Query() q: PlantQueryDto) {
    return this.svc.plant(q.cost_center ?? '811', q.month)
  }

  @Get('portfolio')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'D1 portfolio: budget margin, used vs work %, output, yield, data score, alerts' })
  portfolio(@Query() q: DashboardMonthQueryDto) {
    return this.svc.portfolio(q.month)
  }
}

// D4 purchase follow-up lives under the project route; a separate class keeps CostsController untouched.
@ApiTags('costs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('costs/projects')
export class CostPurchasesController {
  constructor(private readonly svc: CostDashboardsService) {}

  @Get(':code/purchases')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'D4 purchase items of the counting Material Progress batch: delivery status, lead times (404 unknown project)' })
  purchases(@Param('code') code: string) {
    return this.svc.purchases(code)
  }
}
