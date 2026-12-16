import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { KitService } from './kit.service'
import { KitListQueryDto, ShortageQueryDto, SortTagDto } from './dto/kit.dto'
import { RolesService } from './roles.service'
import { KitIssueService } from './kit-issue.service'
import { PutRolesDto, RolesQueryDto } from './dto/role.dto'
import { IssueKitDto } from './dto/kit-issue.dto'

// Part Production P1 — kits, part tags and shortage (WP4). P2 (WP-A2): web/flange roles, Kit-BU / Kit-FIT issue.
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class KitController {
  constructor(private readonly svc: KitService, private readonly roles: RolesService, private readonly issues: KitIssueService) {}

  @Get('roles')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Web / flange roles of a zone: stored roles + suggestions (confidence high only for 1 web + 2 flange pieces)' })
  listRoles(@Query() q: RolesQueryDto) {
    return this.roles.list(q.project_id, q.zone_id)
  }

  @Put('roles')
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Confirm roles (items, and/or accept every high-confidence suggestion of the zone); 409 once a Kit-BU is issued' })
  putRoles(@Body() dto: PutRolesDto, @CurrentUser() user: JwtPayload) {
    return this.roles.put(dto, user.sub)
  }

  @Post('kits/issue')
  @HttpCode(201)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Issue whole sets of Kit-BU or Kit-FIT (exact qty per mark, tags scanned or FIFO); BU creates one BU piece per set' })
  issue(@Body() dto: IssueKitDto, @CurrentUser() user: JwtPayload) {
    return this.issues.issue(dto, user.sub)
  }

  @Get('kits')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Kit status per assembly (plate parts), allocated project-wide in erection order; zone/status filter after allocation' })
  list(@Query() q: KitListQueryDto) {
    return this.svc.listKits(q)
  }

  @Get('kits/:assemblyId')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'One assembly kit: lines with where the missing pieces stand and the tags of each mark' })
  get(@Param('assemblyId', ParseIntPipe) assemblyId: number) {
    return this.svc.getKit(assemblyId)
  }

  @Get('tags/:id')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Part tag (QR scan page): Cutting Order, plate, and the kits the mark goes to' })
  tag(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getTag(id)
  }

  @Post('tags/:id/sort')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Set pieces sorted (absolute qty_issued..qty) and optionally the KIT location; only when the Cutting Order is CUT' })
  sort(@Param('id', ParseIntPipe) id: number, @Body() dto: SortTagDto, @CurrentUser() user: JwtPayload) {
    return this.svc.sortTag(id, dto.qty_sorted, user.sub, dto.location_code)
  }

  @Get('shortage')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'DRAFT Cutting Orders by grade / thickness / size, with AVAILABLE plates that fit' })
  shortage(@Query() q: ShortageQueryDto) {
    return this.svc.shortage(q.project_id)
  }

  @Get('cutting-orders/:id/tags/labels')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Printable part tag labels of a Cutting Order, QR as PNG data URL', deprecated: true, description: 'Deprecated: parts carry no QR any more (chalk marks); print assembly piece labels via GET assembly-pieces/labels' })
  labels(@Param('id', ParseIntPipe) id: number) {
    return this.svc.labels(id)
  }
}
