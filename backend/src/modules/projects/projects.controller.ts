import {
  Controller, Get, Post, Put, Patch, Delete, Body, Param, ParseIntPipe, Query, UseGuards, Res,
  UseInterceptors, UploadedFile, BadRequestException,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { memoryStorage } from 'multer'
import { Response } from 'express'
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes, ApiBody } from '@nestjs/swagger'
import { ProjectsService } from './projects.service'
import { ProjectProgressService, UpdateAssemblyProgressDto, BulkUpdateAssemblyProgressDto } from './project-progress.service'
import { ProgressExportService } from './progress-export.service'
import { ProgressHistoryService } from './progress-history.service'
import { ProgressImportService } from './progress-import.service'
import { ProgressStagesService, type ApplyPresetDto } from './progress-stages.service'
import { CreateProjectDto } from './dto/create-project.dto'
import { UpdateProjectDto } from './dto/update-project.dto'
import { QueryProjectDto } from './dto/query-project.dto'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { JwtPayload } from '../auth/auth.service'
import { CustomerAccessible } from '../../common/customer-scope/customer-accessible.decorator'

@ApiTags('projects')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly svc: ProjectsService,
    private readonly progressSvc: ProjectProgressService,
    private readonly exportSvc: ProgressExportService,
    private readonly historySvc: ProgressHistoryService,
    private readonly importSvc: ProgressImportService,
    private readonly stagesSvc: ProgressStagesService,
  ) {}

  @Post()
  @RequiresPermission('projects', 'create')
  @ApiOperation({ summary: 'Create project' })
  create(@Body() dto: CreateProjectDto, @CurrentUser() user: JwtPayload) {
    return this.svc.create(dto, user.sub)
  }

  @Get()
  @CustomerAccessible({ projectList: true })
  @RequiresPermission('projects', 'view')
  @ApiOperation({ summary: 'List projects' })
  findAll(@Query() query: QueryProjectDto) {
    return this.svc.findAll(query)
  }

  // ── Sprint 24: Project Progress Overview ──────────────────────
  // Registered before the ':project_code' catch-alls out of caution;
  // segment counts differ so there is no actual conflict either way.

  // Per-project progress stages (2026-12-14) — read by everyone who can see
  // progress; changed only by admin / BCD applying a preset.
  @Get(':project_code/progress-stages')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: "The project's phases and stages (removed ones included), whether the caller may edit each phase / the config" })
  async getProgressStages(@Param('project_code') code: string, @CurrentUser() user: JwtPayload) {
    return this.stagesSvc.list(code, await this.progressSvc.departmentOf(user.sub))
  }

  @Get(':project_code/progress-stages/history')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Changes to the project phases / stages (apply preset, add, remove, …), newest first' })
  getProgressStageHistory(@Param('project_code') code: string) {
    return this.stagesSvc.history(code)
  }

  @Post(':project_code/progress-stages/preview')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Marks at 100% today that applying a preset would drop below 100, per phase — no writes' })
  previewProgressStages(@Param('project_code') code: string, @Body() dto: ApplyPresetDto) {
    return this.stagesSvc.previewPreset(code, dto)
  }

  @Post(':project_code/progress-stages/apply-preset')
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: "Use a preset for this project: its phases and stages replace the project's (same-name ones keep their data)" })
  async applyProgressPreset(@Param('project_code') code: string, @Body() dto: ApplyPresetDto, @CurrentUser() user: JwtPayload) {
    return this.stagesSvc.applyPreset(code, dto, user.sub, await this.progressSvc.departmentOf(user.sub))
  }

  @Get(':project_code/progress/overview')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Per-zone weighted progress rollup + project total' })
  getProgressOverview(@Param('project_code') code: string) {
    return this.progressSvc.getOverview(code)
  }

  @Get(':project_code/progress/zones/:zone_id')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Per-assembly progress rows for one zone (ACTIVE assemblies, computed pct/status)' })
  getProgressZoneRows(@Param('project_code') code: string, @Param('zone_id', ParseIntPipe) zoneId: number) {
    return this.progressSvc.getZoneRows(code, zoneId)
  }

  @Get(':project_code/progress/zones/:zone_id/bim-match')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Mark-match map (bom_assembly ↔ bim_element global_ids) for the isolate-by-status 3D view' })
  getProgressBimMatch(@Param('project_code') code: string, @Param('zone_id', ParseIntPipe) zoneId: number) {
    return this.progressSvc.getZoneBimMatch(code, zoneId)
  }

  // 'rows'/'bim-match' as literal segments here don't collide with
  // '/zones/:zone_id...' above — different path prefix, no ordering concern.
  @Get(':project_code/progress/rows')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Per-assembly progress rows across every zone of the project (Overview tab isolate-by-status)' })
  getProgressProjectRows(@Param('project_code') code: string) {
    return this.progressSvc.getProjectRows(code)
  }

  @Get(':project_code/progress/bim-match')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Mark-match map across every zone of the project (Overview tab whole-project 3D view)' })
  getProgressProjectBimMatch(@Param('project_code') code: string) {
    return this.progressSvc.getProjectBimMatch(code)
  }

  @Get(':project_code/progress/positions')
  @CustomerAccessible()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Progress grouped by BIM structural position code instead of Zone (Overview tab alternate view)' })
  getProgressPositions(@Param('project_code') code: string) {
    return this.progressSvc.getProjectPositions(code)
  }

  @Get(':project_code/progress/export')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Download an Excel snapshot of current progress data (one sheet per zone)' })
  async exportProgress(@Param('project_code') code: string, @Res() res: Response) {
    const { buffer, filename } = await this.exportSvc.exportProgress(code)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.send(buffer)
  }

  @Get(':project_code/progress/history')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'List every progress change batch (manual edit, bulk edit, import, rollback) for this project, newest first' })
  getProgressHistory(
    @Param('project_code') code: string,
    @Query('phase_ids') phaseIds?: string, @Query('user_id') userId?: string, @Query('from') from?: string, @Query('to') to?: string,
  ) {
    return this.historySvc.listBatches(code, { phase_ids: phaseIds, user_id: userId, from, to })
  }

  @Get(':project_code/progress/history-users')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Users that appear in this project\'s progress history (History page user filter)' })
  getProgressHistoryUsers(@Param('project_code') code: string) {
    return this.historySvc.listUsers(code)
  }

  @Get(':project_code/progress/history/:batch_id')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Field-level detail of one change batch' })
  getProgressHistoryBatch(@Param('project_code') code: string, @Param('batch_id', ParseIntPipe) batchId: number) {
    return this.historySvc.getBatchDetail(code, batchId)
  }

  @Get(':project_code/progress/assemblies/:assembly_id/history')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'One mark\'s progress change history (field-level old → new per batch), newest first' })
  getAssemblyProgressHistory(
    @Param('project_code') code: string, @Param('assembly_id', ParseIntPipe) assemblyId: number,
    @Query('phase_ids') phaseIds?: string, @Query('user_id') userId?: string, @Query('from') from?: string, @Query('to') to?: string,
  ) {
    return this.historySvc.getAssemblyHistory(code, assemblyId, { phase_ids: phaseIds, user_id: userId, from, to })
  }

  @Post(':project_code/progress/history/:batch_id/rollback')
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: 'Revert a batch\'s changes. Without ?force=true, detects and returns conflicts (fields touched again since) instead of writing.' })
  async rollbackProgressBatch(
    @Param('project_code') code: string,
    @Param('batch_id', ParseIntPipe) batchId: number,
    @Query('force') force: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.historySvc.rollback(code, batchId, user.sub, force === 'true', await this.progressSvc.departmentOf(user.sub))
  }

  @Get(':project_code/progress/assemblies/deleted')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'List placeholder assemblies a user deleted (restorable) — excludes ones deactivated by BOM reconciliation, which are never restorable' })
  listDeletedPlaceholderAssemblies(@Param('project_code') code: string) {
    return this.progressSvc.listDeletedPlaceholderAssemblies(code)
  }

  @Post(':project_code/progress/assemblies/:assembly_id/restore')
  @RequiresPermission('project-tracking', 'delete')
  @ApiOperation({ summary: 'Restore a user-deleted placeholder assembly — 404s if it was not user-deleted (e.g. reconciled into real BOM instead). Gated on the delete permission, not update — restoring is the inverse of deleting, so it needs the same authorization tier.' })
  restorePlaceholderAssembly(
    @Param('project_code') code: string,
    @Param('assembly_id', ParseIntPipe) assemblyId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.progressSvc.restorePlaceholderAssembly(code, assemblyId, user.sub)
  }

  // Excel import (restored 2026-12-03) — only a file exported by this
  // system. Preview never writes; confirm re-parses the same file on the
  // server. Both apply the department rule to every changed field.
  @Post(':project_code/progress/import/preview')
  @RequiresPermission('project-tracking', 'update')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Parse + validate an uploaded progress Excel file, no writes — returns the field-level diff, unmatched marks, and skipped cells' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } }))
  async previewProgressImport(@Param('project_code') code: string, @UploadedFile() file: MulterFile, @CurrentUser() user: JwtPayload) {
    assertXlsx(file)
    return this.importSvc.previewImport(code, file.buffer, await this.progressSvc.departmentOf(user.sub))
  }

  @Post(':project_code/progress/import/confirm')
  @RequiresPermission('project-tracking', 'update')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Re-parse the same file server-side and apply every changed cell in one transaction, logged as one import batch' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } }))
  async confirmProgressImport(@Param('project_code') code: string, @UploadedFile() file: MulterFile, @CurrentUser() user: JwtPayload) {
    assertXlsx(file)
    return this.importSvc.confirmImport(code, file.buffer, file.originalname, user.sub, await this.progressSvc.departmentOf(user.sub))
  }

  // Registered before ':assembly_id' below — same path prefix, and NestJS
  // matches route declarations in order, so 'bulk' must come first or it'd
  // never be reached (ParseIntPipe would 400 on the literal "bulk" first).
  @Patch(':project_code/progress/assemblies/bulk')
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: 'Apply the same progress fields to many assemblies at once (bulk row selection); loaded_pcs/erected_pcs clamp independently to each row\'s own qty' })
  async bulkUpdateAssemblyProgress(
    @Param('project_code') code: string,
    @Body() dto: BulkUpdateAssemblyProgressDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.progressSvc.bulkUpdateAssemblyProgress(code, dto, user.sub, await this.progressSvc.departmentOf(user.sub))
  }

  @Patch(':project_code/progress/assemblies/:assembly_id')
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: 'Upsert manual phase-progress fields (10 fab stage %, transport dates/pcs, erected pcs) for one assembly' })
  async updateAssemblyProgress(
    @Param('project_code') code: string,
    @Param('assembly_id', ParseIntPipe) assemblyId: number,
    @Body() dto: UpdateAssemblyProgressDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.progressSvc.updateAssemblyProgress(code, assemblyId, dto, user.sub, await this.progressSvc.departmentOf(user.sub))
  }

  @Delete(':project_code/progress/assemblies/:assembly_id')
  @RequiresPermission('project-tracking', 'delete')
  @ApiOperation({ summary: 'Soft-delete a placeholder (BIM-sourced, pre-BOM) assembly — 404s if the assembly is not a placeholder-dispatch assembly in this project. Requires the delete permission specifically, not update.' })
  deletePlaceholderAssembly(
    @Param('project_code') code: string,
    @Param('assembly_id', ParseIntPipe) assemblyId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.progressSvc.deletePlaceholderAssembly(code, assemblyId, user.sub)
  }

  @Get(':project_code')
  @CustomerAccessible()
  @RequiresPermission('projects', 'view')
  @ApiOperation({ summary: 'Get project by code' })
  findOne(@Param('project_code') code: string) {
    return this.svc.findOne(code)
  }

  @Patch(':project_code')
  @RequiresPermission('projects', 'update')
  @ApiOperation({ summary: 'Update project' })
  update(
    @Param('project_code') code: string,
    @Body() dto: UpdateProjectDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.svc.update(code, dto, user.sub)
  }

  @Post(':project_code/action_win')
  @RequiresPermission('projects', 'update')
  @ApiOperation({ summary: 'Win project: lead → won' })
  actionWin(@Param('project_code') code: string, @CurrentUser() user: JwtPayload) {
    return this.svc.doAction(code, 'action_win', user.sub)
  }

  @Post(':project_code/action_start_design')
  @RequiresPermission('projects', 'update')
  @ApiOperation({ summary: 'Start design: won → in_design' })
  actionStartDesign(@Param('project_code') code: string, @CurrentUser() user: JwtPayload) {
    return this.svc.doAction(code, 'action_start_design', user.sub)
  }

  @Post(':project_code/action_close')
  @RequiresPermission('projects', 'update')
  @ApiOperation({ summary: 'Close project' })
  actionClose(@Param('project_code') code: string, @CurrentUser() user: JwtPayload) {
    return this.svc.doAction(code, 'action_close', user.sub)
  }
}

interface MulterFile { originalname: string; size: number; buffer: Buffer }

function assertXlsx(file: MulterFile | undefined): asserts file is MulterFile {
  if (!file) throw new BadRequestException('No file uploaded')
  if (!/\.xlsx$/i.test(file.originalname)) throw new BadRequestException('Progress import: .xlsx only (use the file exported from this page)')
}
