import { Controller, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { PlatesService } from './plates.service'

// Part Production P1 — plate stock and import (WP2). Every route needs @RequiresPermission('part-production', <action>).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class PlatesController {
  constructor(private readonly svc: PlatesService) {}
}
