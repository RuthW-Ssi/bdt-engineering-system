import {
  BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, Res,
  UploadedFile, UploadedFiles, UseGuards, UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express'
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger'
import { memoryStorage } from 'multer'
import type { Response } from 'express'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { JwtPayload } from '../auth/auth.service'
import { CostsService } from './costs.service'
import { MaterialProgressImportDto } from './dto/material-progress-import.dto'
import { OracleBudgetImportDto } from './dto/oracle-budget-import.dto'
import { CostCenterImportDto } from './dto/cost-center-import.dto'
import { UploadCostImportDto } from './dto/upload-cost-import.dto'
import { CreateAliasDto, ProjectCostQueryDto } from './dto/output.dto'
import { FreezeV1Dto, UnfreezeV1Dto, VersionsQueryDto } from './dto/versions.dto'

const MAX_SIZE = 10 * 1024 * 1024
const MAX_USAGE_FILES = 60

// Project costing level 1 (UAP2026 PJ 1.1.12) — Excel import of estimate /
// budget / actual cost per project (zone optional) and the project cost report.
@ApiTags('costs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('costs')
export class CostsController {
  constructor(private readonly svc: CostsService) {}

  @Get('elements')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'Active cost elements (draft list until accounting confirms)' })
  elements() {
    return this.svc.listElements()
  }

  @Get('template')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'Download the import template (.xlsx)' })
  async template(@Res() res: Response) {
    const buf = await this.svc.template()
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', 'attachment; filename="bdt-cost-import-template.xlsx"')
    res.send(buf)
  }

  @Post('imports')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload an Excel file → STAGED batch with row errors (nothing counts until post)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SIZE } }))
  upload(
    @Body() dto: UploadCostImportDto,
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file?: { originalname: string; buffer: Buffer },
  ) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xlsx?$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx หรือ .xls')
    return this.svc.stage(dto.kind, file, user.sub)
  }

  @Post('output-imports')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload the plant Production Report → STAGED OUTPUT batch (kg / pcs per process, project, lot)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SIZE } }))
  uploadOutput(@CurrentUser() user: JwtPayload, @UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xlsx?$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx หรือ .xls')
    return this.svc.stageOutput(file, user.sub)
  }

  @Post('usage-imports')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload nesting "Material usage" workbooks (.xlsm, up to 60) → STAGED USAGE batch (plate net / gross per nest)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FilesInterceptor('files', MAX_USAGE_FILES, { storage: memoryStorage(), limits: { fileSize: MAX_SIZE, files: MAX_USAGE_FILES } }))
  uploadUsage(@CurrentUser() user: JwtPayload, @UploadedFiles() files?: { originalname: string; buffer: Buffer }[]) {
    if (!files?.length) throw new BadRequestException('files is required')
    const bad = files.find(f => !/\.xls[xm]?$/i.test(f.originalname))
    if (bad) throw new BadRequestException(`รับเฉพาะ .xlsm / .xlsx — ${bad.originalname}`)
    return this.svc.stageUsage(files, user.sub)
  }

  @Post('material-progress-imports')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload a supply-chain Material Progress workbook for one project → STAGED PURCHASE batch (purchase value, not actual)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SIZE } }))
  uploadMaterialProgress(
    @Body() dto: MaterialProgressImportDto,
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file?: { originalname: string; buffer: Buffer },
  ) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xls[xm]$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx หรือ .xlsm')
    return this.svc.stageMaterialProgress(file, dto.project_code, user.sub)
  }

  @Post('oracle-budget-imports')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload an Oracle budget-control (PR/PO) workbook for one project → STAGED PURCHASE batch (commitments, not actual)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SIZE } }))
  uploadOracleBudget(
    @Body() dto: OracleBudgetImportDto,
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file?: { originalname: string; buffer: Buffer },
  ) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xls[xm]$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx หรือ .xlsm')
    return this.svc.stageOracleBudget(file, dto.project_code, user.sub)
  }

  @Post('cost-center-imports')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload an Oracle budget-control workbook at cost-center scope (e.g. 811 Bangpakong) → STAGED CCENTER batch (budget / PR / PO / GL per account, aggregated)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SIZE } }))
  uploadCostCenter(
    @Body() dto: CostCenterImportDto,
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file?: { originalname: string; buffer: Buffer },
  ) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xls[xm]$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx หรือ .xlsm')
    return this.svc.stageCostCenter(file, dto.cost_center, user.sub)
  }

  @Get('aliases')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'Project names used in plant / accounting files → project' })
  aliases() {
    return this.svc.listAliases()
  }

  @Post('aliases')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Map a file name (e.g. "Celestica") to a project code' })
  addAlias(@Body() dto: CreateAliasDto, @CurrentUser() user: JwtPayload) {
    return this.svc.addAlias(dto.alias, dto.project_code, user.sub)
  }

  @Delete('aliases/:id')
  @RequiresPermission('costs', 'delete')
  @ApiOperation({ summary: 'Remove a project name mapping' })
  removeAlias(@Param('id', ParseIntPipe) id: number) {
    return this.svc.removeAlias(id)
  }

  @Get('imports')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'Latest 100 import batches' })
  batches() {
    return this.svc.listBatches()
  }

  @Get('imports/:id')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'One batch with its rows (first 500) and errors' })
  batch(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getBatch(id)
  }

  @Post('imports/:id/post')
  @RequiresPermission('costs', 'update')
  @ApiOperation({ summary: 'Post a STAGED batch with no errors — its lines start counting' })
  post(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtPayload) {
    return this.svc.post(id, user.sub)
  }

  @Post('imports/:id/revert')
  @RequiresPermission('costs', 'update')
  @ApiOperation({ summary: 'Discard a STAGED batch or take a POSTED batch out of the reports' })
  revert(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtPayload) {
    return this.svc.revert(id, user.sub)
  }

  @Get('projects')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'Estimate / budget / actual cost, margin and THB/kg per project' })
  projects() {
    return this.svc.projects()
  }

  @Get('projects/:code')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'One project: by cost element, actual by zone and by month, output, plate usage, batches' })
  project(@Param('code') code: string, @Query() q: ProjectCostQueryDto) {
    return this.svc.projectDetail(code, q.basis, q.plan_loss)
  }

  @Get('projects/:code/versions')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'V1 (budget, frozen or latest) vs V3 (BOM plate qty) vs V4 (actual) per element, plate qty view, by zone' })
  versions(@Param('code') code: string, @Query() q: VersionsQueryDto) {
    return this.svc.versions(code, q.plan_loss)
  }

  @Post('projects/:code/versions/v1/freeze')
  @RequiresPermission('costs', 'update')
  @ApiOperation({ summary: 'Freeze V1: pin the current counting BUDGET batch (400 no budget, 409 already frozen)' })
  freezeV1(@Param('code') code: string, @Body() dto: FreezeV1Dto, @CurrentUser() user: JwtPayload) {
    return this.svc.freezeV1(code, dto.note, user.sub)
  }

  @Post('projects/:code/versions/v1/unfreeze')
  @RequiresPermission('costs', 'update')
  @ApiOperation({ summary: 'Unfreeze V1 (reason required); budget goes back to the latest posted BUDGET batch' })
  unfreezeV1(@Param('code') code: string, @Body() dto: UnfreezeV1Dto, @CurrentUser() user: JwtPayload) {
    return this.svc.unfreezeV1(code, dto.note, user.sub)
  }

  // ── Standard-rate register ─────────────────────────────────────────────
  @Get('rates')
  @RequiresPermission('costs', 'view')
  @ApiOperation({ summary: 'All standard-rate rows (every version), rate_code then version desc' })
  rates() {
    return this.svc.listRates()
  }

  @Post('rates/import')
  @RequiresPermission('costs', 'create')
  @ApiOperation({ summary: 'Upload the rate workbook (sheet "Rate register") → new DRAFT versions for changed rates' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SIZE } }))
  importRates(@CurrentUser() user: JwtPayload, @UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xlsx?$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx หรือ .xls')
    return this.svc.importRates(file, user.sub)
  }

  @Post('rates/:id/approve')
  @RequiresPermission('costs', 'update')
  @ApiOperation({ summary: 'Approve a DRAFT rate; the previously approved version of that rate is retired' })
  approveRate(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtPayload) {
    return this.svc.approveRate(id, user.sub)
  }
}
