import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { CapabilityService } from './capability.service'
import {
  CheckQueryDto, ConsumableChangedDto, CreateCriterionDto, CreateTestDto, FormQueryDto, MachineConfigDto, PhotoUploadDto, QcTestDto,
  QueryCriteriaDto, QueryTestsDto, VoidTestDto,
} from './dto/capability.dto'

// CNC capability check (plan §4). Permission key machine-capability: create = record a test / consumable change,
// update = config, criteria, QC re-measure, delete = void a test and override a BLOCK at Cutting Order issue.
@ApiTags('machine-capability')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('machine-capability')
export class CapabilityController {
  constructor(private readonly svc: CapabilityService) {}

  @Get('board')
  @RequiresPermission('machine-capability', 'view')
  @ApiOperation({ summary: 'Every machine with its config and, per technology, the PLAN decision and due dates' })
  board() {
    return this.svc.board()
  }

  @Get('machines/:id/config')
  @RequiresPermission('machine-capability', 'view')
  getConfig(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getConfig(id)
  }

  @Put('machines/:id/config')
  @RequiresPermission('machine-capability', 'update')
  putConfig(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: MachineConfigDto) {
    return this.svc.putConfig(user.sub, id, dto)
  }

  @Get('machines/:id/profile')
  @RequiresPermission('machine-capability', 'view')
  @ApiOperation({ summary: 'Computed profile per technology × thickness band: kerf mean/sd, error per metre, status, valid-until, flags' })
  profile(@Param('id', ParseIntPipe) id: number) {
    return this.svc.profile(id)
  }

  @Post('machines/:id/consumable-changed')
  @HttpCode(200)
  @RequiresPermission('machine-capability', 'create')
  @ApiOperation({ summary: "Consumable changed: today's quick check stops counting; writes a maintenance_log row" })
  consumableChanged(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: ConsumableChangedDto) {
    return this.svc.consumableChanged(user.sub, id, dto.note)
  }

  @Get('criteria')
  @RequiresPermission('machine-capability', 'view')
  listCriteria(@Query() q: QueryCriteriaDto) {
    return this.svc.listCriteria(q)
  }

  @Post('criteria')
  @RequiresPermission('machine-capability', 'update')
  @ApiOperation({ summary: 'New criterion or new version (replaces_id) — the old version is deactivated, never edited' })
  createCriterion(@CurrentUser() user: JwtPayload, @Body() dto: CreateCriterionDto) {
    return this.svc.createCriterion(user.sub, dto)
  }

  @Get('form')
  @RequiresPermission('machine-capability', 'view')
  @ApiOperation({ summary: 'Inputs the test form needs (criteria with limits at the thickness); there is no verdict input' })
  form(@Query() q: FormQueryDto) {
    return this.svc.form(q)
  }

  @Post('photos/presigned-upload')
  @HttpCode(200)
  @RequiresPermission('machine-capability', 'create')
  @ApiOperation({ summary: 'Upload URL for a test photo; the key is generated under capability/' })
  photoUpload(@Body() dto: PhotoUploadDto) {
    return this.svc.photoUpload(dto.content_type)
  }

  @Post('tests')
  @RequiresPermission('machine-capability', 'create')
  @ApiOperation({ summary: 'Record a test: readings + photo; the server computes every verdict and the result' })
  createTest(@CurrentUser() user: JwtPayload, @Body() dto: CreateTestDto) {
    return this.svc.createTest(user.sub, dto)
  }

  @Get('tests')
  @RequiresPermission('machine-capability', 'view')
  listTests(@Query() q: QueryTestsDto) {
    return this.svc.listTests(q)
  }

  @Get('tests/:id')
  @RequiresPermission('machine-capability', 'view')
  getTest(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getTest(id)
  }

  @Post('tests/:id/qc')
  @HttpCode(200)
  @RequiresPermission('machine-capability', 'update')
  @ApiOperation({ summary: 'QC re-measure: all |Δ| ≤ 0.3 → CONFIRMED, else MISMATCH (QC values then count)' })
  qc(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: QcTestDto) {
    return this.svc.qc(user.sub, id, dto)
  }

  @Post('tests/:id/void')
  @HttpCode(200)
  @RequiresPermission('machine-capability', 'delete')
  voidTest(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: VoidTestDto) {
    return this.svc.voidTest(user.sub, id, dto.reason)
  }

  @Get('check')
  @RequiresPermission('machine-capability', 'view')
  @ApiOperation({ summary: 'Decision for a machine and job; context PLAN (default) never blocks' })
  check(@Query() q: CheckQueryDto) {
    return this.svc.check(q)
  }
}
