import { Controller, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { KitService } from './kit.service'

// Part Production P1 — kits, part tags and shortage (WP4). Every route needs @RequiresPermission('part-production', <action>).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class KitController {
  constructor(private readonly svc: KitService) {}
}
