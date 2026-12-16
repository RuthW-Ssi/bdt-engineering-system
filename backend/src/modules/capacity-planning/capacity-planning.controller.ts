import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger'
import { memoryStorage } from 'multer'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { CapacityPlanningService } from './capacity-planning.service'
import {
  AutoSuggestDto, CompareQueryDto, CopyScenarioDto, CreateDemandLineDto, CreateScenarioDto, CreateVendorDto, DecisionsQueryDto,
  DryRunQueryDto, ImportDto, LoadQueryDto, OutsourceQueryDto, ParamsQueryDto, PutCapacityDto, PutDecisionsDto, ScenarioQueryDto,
  UpdateDemandLineDto, UpdateScenarioDto, UpdateVendorDto,
} from './dto/capacity-planning.dto'

export const CAP = 'capacity-planning'
const MAX_SIZE = 10 * 1024 * 1024
type Upload = { originalname: string; buffer: Buffer }

// Capacity Planning R1 (plan capacity-planning/dev-plan-v1.md §5). Permission key capacity-planning: view = read;
// create = new scenario / copy / import / add line; update = edit lines, capacity, decisions, auto-suggest, vendors;
// delete = delete a DRAFT scenario or line, approve / archive (strongest action sits on delete, as machine-capability).
// Money fields (MB, GP%, THB/t) only for callers who also hold costs:view — every response goes through svc.out().
@ApiTags('capacity-planning')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('capacity')
export class CapacityPlanningController {
  constructor(private readonly svc: CapacityPlanningService) {}

  @Get('stages')
  @RequiresPermission(CAP, 'view')
  stages() {
    return this.svc.stages()
  }

  @Get('params')
  @RequiresPermission(CAP, 'view')
  @ApiOperation({ summary: 'Approved CAP-* rates effective on as_of + the list of missing ones' })
  async params(@CurrentUser() u: JwtPayload, @Query() q: ParamsQueryDto) {
    return this.svc.out(u, await this.svc.params(q.as_of))
  }

  @Get('vendors')
  @RequiresPermission(CAP, 'view')
  async vendors(@CurrentUser() u: JwtPayload) {
    return this.svc.out(u, await this.svc.vendors())
  }

  @Post('vendors')
  @RequiresPermission(CAP, 'update')
  async createVendor(@CurrentUser() u: JwtPayload, @Body() dto: CreateVendorDto) {
    return this.svc.out(u, await this.svc.createVendor(dto))
  }

  @Put('vendors/:id')
  @RequiresPermission(CAP, 'update')
  async updateVendor(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateVendorDto) {
    return this.svc.out(u, await this.svc.updateVendor(id, dto))
  }

  @Get('scenarios')
  @RequiresPermission(CAP, 'view')
  @ApiOperation({ summary: 'Scenarios with status and headline totals (APPROVED = master plan of the plant-year)' })
  async list(@CurrentUser() u: JwtPayload, @Query() q: ScenarioQueryDto) {
    return this.svc.out(u, await this.svc.listScenarios(q.plant, q.year))
  }

  @Post('scenarios')
  @RequiresPermission(CAP, 'create')
  @ApiOperation({ summary: 'New DRAFT (next version of the plant-year); prefill_capacity builds 1-shift capacity rows from approved rates' })
  async create(@CurrentUser() u: JwtPayload, @Body() dto: CreateScenarioDto) {
    return this.svc.out(u, await this.svc.createScenario(dto, u.sub))
  }

  @Post('scenarios/:id/copy')
  @RequiresPermission(CAP, 'create')
  @ApiOperation({ summary: 'Deep copy (lines, capacity, decisions) → next version, DRAFT' })
  async copy(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: CopyScenarioDto) {
    return this.svc.out(u, await this.svc.copyScenario(id, u.sub, dto.name))
  }

  @Get('scenarios/:id')
  @RequiresPermission(CAP, 'view')
  @ApiOperation({ summary: 'Header, totals, flags, missing rates, approve check' })
  async get(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.out(u, await this.svc.getScenario(id))
  }

  @Put('scenarios/:id')
  @RequiresPermission(CAP, 'update')
  async update(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateScenarioDto) {
    return this.svc.out(u, await this.svc.updateScenario(id, dto, u.sub))
  }

  @Delete('scenarios/:id')
  @RequiresPermission(CAP, 'delete')
  deleteScenario(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteScenario(id, u.sub)
  }

  @Post('scenarios/:id/approve')
  @HttpCode(200)
  @RequiresPermission(CAP, 'delete')
  @ApiOperation({ summary: 'DRAFT → APPROVED (master plan); previous APPROVED → SUPERSEDED; result snapshot frozen' })
  async approve(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.out(u, await this.svc.approve(id, u.sub))
  }

  @Post('scenarios/:id/archive')
  @HttpCode(200)
  @RequiresPermission(CAP, 'delete')
  async archive(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.out(u, await this.svc.archive(id, u.sub))
  }

  @Post('scenarios/:id/demand/import')
  @HttpCode(200)
  @RequiresPermission(CAP, 'create')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Sales plan workbook → demand lines. dry_run=true previews; otherwise replaces IMPORT lines (MANUAL kept)' })
  @UseInterceptors(FileInterceptor('file', {
    storage: memoryStorage(), limits: { fileSize: MAX_SIZE },
    fileFilter: (_req, file, cb) => (/\.xlsx?$/i.test(file.originalname) ? cb(null, true) : cb(new BadRequestException('รับเฉพาะไฟล์ .xlsx / .xls'), false)),
  }))
  async importDemand(
    @CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Query() q: DryRunQueryDto, @Body() dto: ImportDto,
    @UploadedFile() file?: Upload,
  ) {
    if (!file) throw new BadRequestException('file is required')
    return this.svc.out(u, await this.svc.importDemand(id, file, dto.sheet, q.dry_run ?? false, u.sub))
  }

  @Get('scenarios/:id/demand')
  @RequiresPermission(CAP, 'view')
  async demand(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.out(u, await this.svc.demand(id))
  }

  @Post('scenarios/:id/demand')
  @RequiresPermission(CAP, 'create')
  async createLine(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateDemandLineDto) {
    return this.svc.out(u, await this.svc.createLine(id, dto, u.sub))
  }

  @Put('demand/:lineId')
  @RequiresPermission(CAP, 'update')
  async updateLine(@CurrentUser() u: JwtPayload, @Param('lineId', ParseIntPipe) lineId: number, @Body() dto: UpdateDemandLineDto) {
    return this.svc.out(u, await this.svc.updateLine(lineId, dto, u.sub))
  }

  @Delete('demand/:lineId')
  @RequiresPermission(CAP, 'delete')
  deleteLine(@CurrentUser() u: JwtPayload, @Param('lineId', ParseIntPipe) lineId: number) {
    return this.svc.deleteLine(lineId, u.sub)
  }

  @Get('scenarios/:id/capacity')
  @RequiresPermission(CAP, 'view')
  async capacity(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.out(u, await this.svc.capacityRows(id))
  }

  @Put('scenarios/:id/capacity')
  @RequiresPermission(CAP, 'update')
  @ApiOperation({ summary: 'Bulk upsert by (stage, period); every row needs basis + source_ref; remove=true deletes' })
  async putCapacity(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: PutCapacityDto) {
    return this.svc.out(u, await this.svc.putCapacity(id, dto.rows, u.sub))
  }

  @Get('scenarios/:id/load')
  @RequiresPermission(CAP, 'view')
  @ApiOperation({ summary: 'Stage × month: load, capacity, in-house, outsourced by vendor, gap, utilization, overload' })
  async load(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Query() q: LoadQueryDto) {
    return this.svc.out(u, await this.svc.load(id, q.department))
  }

  @Get('scenarios/:id/decisions')
  @RequiresPermission(CAP, 'view')
  async decisions(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Query() q: DecisionsQueryDto) {
    return this.svc.out(u, await this.svc.decisions(id, q.months ?? false))
  }

  @Put('scenarios/:id/decisions')
  @RequiresPermission(CAP, 'update')
  @ApiOperation({ summary: 'Bulk upsert MANUAL decisions {rows:[{line_id, stage_id, period, inhouse_pct, vendor_id}]} and/or {presets:[{line_id, preset}]}' })
  async putDecisions(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: PutDecisionsDto) {
    return this.svc.out(u, await this.svc.putDecisions(id, dto, u.sub))
  }

  @Post('scenarios/:id/auto-suggest')
  @HttpCode(200)
  @RequiresPermission(CAP, 'update')
  @ApiOperation({ summary: 'Fill in-house by priority up to capacity, rest outsourced; dry_run=true writes nothing' })
  async autoSuggest(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Query() q: DryRunQueryDto, @Body() dto: AutoSuggestDto) {
    return this.svc.out(u, await this.svc.autoSuggest(id, dto, q.dry_run ?? false, u.sub))
  }

  @Get('scenarios/:id/outsource')
  @RequiresPermission(CAP, 'view')
  async outsource(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number, @Query() q: OutsourceQueryDto) {
    return this.svc.out(u, await this.svc.outsource(id, q.vendor_id))
  }

  @Get('compare')
  @RequiresPermission(CAP, 'view')
  async compare(@CurrentUser() u: JwtPayload, @Query() q: CompareQueryDto) {
    return this.svc.out(u, await this.svc.compare(q.a, q.b))
  }

  @Get('scenarios/:id/history')
  @RequiresPermission(CAP, 'view')
  async history(@CurrentUser() u: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.out(u, await this.svc.history(id))
  }
}
