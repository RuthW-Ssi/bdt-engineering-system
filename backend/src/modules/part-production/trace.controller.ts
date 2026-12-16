import { Body, Controller, Get, Param, ParseIntPipe, Put, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { TraceService } from './trace.service'
import { KitGateService } from './kit-gate.service'
import { PutProjectSettingDto, TraceHeatQueryDto } from './dto/trace.dto'

// Part Production P2 (WP-A4) — heat ↔ assembly traceability, per-project settings (kit gate mode), WO gate preview.
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class TraceController {
  constructor(private readonly svc: TraceService, private readonly gate: KitGateService) {}

  @Get('trace/heat')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Forward trace: plates of a heat / production lot (+ remnants) → Cutting Orders → tags → kit issues → BU pieces → assemblies' })
  traceHeat(@Query() q: TraceHeatQueryDto) {
    return this.svc.byHeat(q)
  }

  @Get('trace/assembly/:assemblyId')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Reverse trace: assembly → kit issues → BU pieces → tags → Cutting Orders → plates up the remnant chain' })
  traceAssembly(@Param('assemblyId', ParseIntPipe) assemblyId: number) {
    return this.svc.byAssembly(assemblyId)
  }

  @Get('trace/assembly-piece/:id')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Reverse trace of one assembly piece (QR): its Kit-FIT issue + paired BU piece + that BU piece\'s Kit-BU issue → tags → Cutting Orders → plates' })
  traceAssemblyPiece(@Param('id', ParseIntPipe) id: number) {
    return this.svc.byAssemblyPiece(id)
  }

  @Get('settings/:projectId')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Part Production settings of a project (no row = kit gate OFF)' })
  getSetting(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.gate.getSetting(projectId)
  }

  @Put('settings/:projectId')
  @RequiresPermission('part-production', 'delete')
  @ApiOperation({ summary: 'Set the WO release kit gate mode (OFF / WARN / BLOCK); history PP_SETTING' })
  putSetting(@Param('projectId', ParseIntPipe) projectId: number, @Body() dto: PutProjectSettingDto, @CurrentUser() user: JwtPayload) {
    return this.gate.putSetting(projectId, dto.kit_gate_mode, user.sub)
  }

  @Get('gate/wo/:woId')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Preview of the WO release kit gate: per mark need / issued / released, result, can_override' })
  previewGate(@Param('woId', ParseIntPipe) woId: number, @CurrentUser() user: JwtPayload) {
    return this.gate.preview(woId, user)
  }
}
