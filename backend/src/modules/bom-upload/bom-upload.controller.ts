import {
  Controller, Get, Post, Delete, Param, Query, Body,
  UseInterceptors, UploadedFiles, UploadedFile,
  ParseIntPipe, UseGuards, BadRequestException,
  Res, HttpStatus, HttpCode,
} from '@nestjs/common'
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express'
import { ApiTags, ApiOperation, ApiConsumes, ApiBearerAuth, ApiBody } from '@nestjs/swagger'
import { memoryStorage } from 'multer'
import type { Response } from 'express'
import { BomUploadService, FileInput, NcFileInput } from './bom-upload.service'
import { NcFillService } from './nc-fill.service'
import { BomDiffService } from './bom-diff.service'
import { BomDiffBimMatchService } from './bom-diff-bim-match.service'
import { PaintConfigService, SavePaintConfigDto } from './paint-config.service'
import { MarkRenameService } from './mark-rename.service'
import { MarkRevHistoryService } from './mark-rev-history.service'
import { parseBaseField, parseRevsField, parseRenamesField, parseKeepField, parseManualPartsField, UPLOAD_FILE_FIELDS, NC_FILE_FIELDS, NC_LATER_FILE_MAX_BYTES, parseDispatchIdField, parseRequiredBaseField, assertNcUploadFiles } from './upload-body'
import { classifyFilename } from './filename-classifier'
import type { BomDocType } from './filename-classifier'
import { QueryDispatchDto, QueryDiffBimModelsDto, QueryLatestRevisionDto } from './dto/dispatch.dto'
import { SaveAssemblyMatchDto } from './dto/assembly-match.dto'
import { SaveRenamesDto } from './dto/rename.dto'
import { PreshopScopeQueryDto, SaveBomPreshopDto } from './dto/bom-preshop.dto'
import { BomPreshopService } from './bom-preshop.service'
import { PreshopService } from '../manufacturing-orders/preshop/preshop.service'
import { parseDispatchNote } from '../manufacturing-orders/mo-part/dispatch-note-parser'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'

interface MulterFile {
  fieldname: string
  originalname: string
  mimetype: string
  size: number
  buffer: Buffer
}

@ApiTags('bom-upload')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller()
export class BomUploadController {
  constructor(
    private readonly svc: BomUploadService,
    private readonly diffSvc: BomDiffService,
    private readonly diffBimMatchSvc: BomDiffBimMatchService,
    private readonly paintSvc: PaintConfigService,
    private readonly renameSvc: MarkRenameService,
    private readonly revHistorySvc: MarkRevHistoryService,
    private readonly bomPreshop: BomPreshopService,
    private readonly preshop: PreshopService,
    private readonly ncFill: NcFillService,
  ) {}

  // ── Pre-shop at the BOM page (2026-11-23, wiki features/bom-preshop-upload-plan) ──
  @Post('bom/preshop/import/dispatch-note')
  @RequiresPermission('boms', 'create')
  @ApiOperation({ summary: 'Pre-shop · parse ONE Dispatch Note into assemblies (not stored)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }))
  importPreshopDispatchNote(@UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xlsx?$/i.test(file.originalname)) throw new BadRequestException('Dispatch Note: .xls or .xlsx only')
    let parsed: ReturnType<typeof parseDispatchNote>
    try {
      parsed = parseDispatchNote(file.buffer)
    } catch {
      parsed = { marks: [], warnings: [] }
    }
    if (!parsed.marks.length) throw new BadRequestException('Dispatch Note: ไม่พบ mark ในไฟล์นี้ — ตรวจว่าเป็นไฟล์ Dispatch Note')
    return { filename: file.originalname, assemblies: this.preshop.fromDispatchNote(parsed.marks), warnings: parsed.warnings }
  }

  @Post('bom/preshop/import/part-list')
  @RequiresPermission('boms', 'create')
  @ApiOperation({ summary: 'Pre-shop · parse ONE Tekla Part List into parts (not stored)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }))
  importPreshopPartList(@UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xlsx?$/i.test(file.originalname)) throw new BadRequestException('Part List: .xls or .xlsx only')
    return { filename: file.originalname, parts: this.bomPreshop.partsFromPartList(file.buffer) }
  }

  @Get('bom/preshop')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Pre-shop · the zone\'s current BOM-page pre-shop (latest revision ≥ 1) or null' })
  getPreshop(@Query() q: PreshopScopeQueryDto) {
    return this.bomPreshop.current({ project_id: q.project_id, zone_id: q.zone_id, sub_zone_id: q.sub_zone_id ?? null })
  }

  @Post('bom/preshop')
  @RequiresPermission('boms', 'create')
  @ApiOperation({ summary: 'Pre-shop · save as a new revision (previous BOM-page revision goes INACTIVE)' })
  savePreshop(@Body() dto: SaveBomPreshopDto, @CurrentUser() user: JwtPayload) {
    return this.bomPreshop.save({ project_id: dto.project_id, zone_id: dto.zone_id, sub_zone_id: dto.sub_zone_id ?? null }, dto.assemblies, user.sub, user.login, { baseRevision: dto.base_revision, overwrite: dto.overwrite, uploadMode: dto.upload_mode })
  }

  @Post('bom/upload')
  @RequiresPermission('boms', 'create')
  @ApiOperation({ summary: 'Upload BOM files (Assembly List, Assembly Part List, Part List; optional Dispatch Note — one in combined mode, a Main and an Acc one in separate mode) + NC files' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['project_id', 'zone_id', 'bom_files', 'doc_types'],
      properties: {
        project_id: { type: 'integer' },
        zone_id: { type: 'integer' },
        sub_zone_id: { type: 'integer' },
        upload_mode: { type: 'string', enum: ['combined', 'separate'] },
        revs: { type: 'string', description: 'JSON [{mark, rev}] from the review table' },
        base_dispatch_id: { type: 'string' },
        renames: { type: 'string', description: 'JSON [{kind, from_mark, to_mark, keep?}] — rename pairs from the review page, paired before the MO sync; response gets renames_saved' },
        manual_parts: { type: 'string', description: 'JSON [{part_mark, profile, grade?, length_mm?, weight_kg, qty, description?}] — parts the Assembly Part List names but the Part List lacks, entered by hand' },
        keep: { type: 'string', description: 'JSON {assemblies: [mark], parts: [mark]} — missing marks the review keeps (copied into the new version) instead of deleting' },
        bom_files: { type: 'array', maxItems: 8, items: { type: 'string', format: 'binary' } },
        nc_files: { type: 'array', items: { type: 'string', format: 'binary' } },
        doc_types: { type: 'array', items: { type: 'string' }, description: 'One per bom_files entry: ASSEMBLY_LIST | ASSEMBLY_PART_LIST | PART_LIST | DISPATCH_NOTE (combined), or MAIN_*/ACC_* incl. MAIN_DISPATCH_NOTE / ACC_DISPATCH_NOTE (separate). Max 8 files.' },
      },
    },
  })
  @UseInterceptors(FileFieldsInterceptor(
    UPLOAD_FILE_FIELDS,
    { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } },
  ))
  async upload(
    @UploadedFiles() uploadedFiles: { bom_files?: MulterFile[]; nc_files?: MulterFile[] },
    @Body() body: Record<string, string | string[]>,
    @CurrentUser() user: JwtPayload,
  ) {
    const bomFiles = uploadedFiles?.bom_files ?? []
    const ncRaw = uploadedFiles?.nc_files ?? []

    if (!bomFiles.length) throw new BadRequestException('No BOM files uploaded')

    const projectId = parseInt(String(body['project_id']), 10)
    const zoneId = parseInt(String(body['zone_id']), 10)
    const subZoneIdRaw = body['sub_zone_id']
    const subZoneId = subZoneIdRaw ? parseInt(String(subZoneIdRaw), 10) : null

    if (isNaN(projectId) || isNaN(zoneId)) {
      throw new BadRequestException('project_id and zone_id must be valid integers')
    }

    // doc_types may arrive as a single string or array
    const rawDocTypes = Array.isArray(body['doc_types']) ? body['doc_types'] : [body['doc_types']]

    const fileInputs = this.buildFileInputs(bomFiles, rawDocTypes)

    const ncInputs: NcFileInput[] = ncRaw.map(f => ({
      buffer: f.buffer,
      originalname: f.originalname,
    }))
    assertNcUploadFiles(ncInputs)

    const uploadMode = (body['upload_mode'] === 'separate' ? 'separate' : 'combined') as 'combined' | 'separate'
    const revs = parseRevsField(body['revs'])
    const baseDispatchId = parseBaseField(body['base_dispatch_id'])
    const renames = parseRenamesField(body['renames'])
    const keep = parseKeepField(body['keep'])
    const manual = parseManualPartsField(body['manual_parts'])
    return this.svc.upload(fileInputs, ncInputs, projectId, zoneId, subZoneId, user.sub, uploadMode, { revs, baseDispatchId, userName: user.login, renames, keep, manual })
  }

  @Post('bom/upload/preview')
  @RequiresPermission('boms', 'create')
  @ApiOperation({ summary: 'Dry-run: junction check + per-mark Rev review (optional Dispatch Note; separate mode: one per Main/Acc slot) — no DB writes' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['project_id', 'zone_id', 'bom_files', 'doc_types'],
      properties: {
        project_id: { type: 'integer' },
        zone_id: { type: 'integer' },
        sub_zone_id: { type: 'integer' },
        upload_mode: { type: 'string', enum: ['combined', 'separate'] },
        manual_parts: { type: 'string', description: 'JSON — same rows as the upload; the preview checks them against the gaps' },
        bom_files: { type: 'array', maxItems: 8, items: { type: 'string', format: 'binary' } },
        nc_files: { type: 'array', items: { type: 'string', format: 'binary' } },
        doc_types: { type: 'array', items: { type: 'string' }, description: 'One per bom_files entry: ASSEMBLY_LIST | ASSEMBLY_PART_LIST | PART_LIST | DISPATCH_NOTE (combined), or MAIN_*/ACC_* incl. MAIN_DISPATCH_NOTE / ACC_DISPATCH_NOTE (separate). Max 8 files.' },
      },
    },
  })
  @UseInterceptors(FileFieldsInterceptor(
    UPLOAD_FILE_FIELDS,
    { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } },
  ))
  async previewUpload(
    @UploadedFiles() uploadedFiles: { bom_files?: MulterFile[]; nc_files?: MulterFile[] },
    @Body() body: Record<string, string | string[]>,
  ) {
    const bomFiles = uploadedFiles?.bom_files ?? []
    if (!bomFiles.length) throw new BadRequestException('No BOM files uploaded')
    const projectId = parseInt(String(body['project_id']), 10)
    const zoneId = parseInt(String(body['zone_id']), 10)
    if (isNaN(projectId) || isNaN(zoneId)) throw new BadRequestException('project_id and zone_id must be valid integers')
    const subZoneId = body['sub_zone_id'] ? parseInt(String(body['sub_zone_id']), 10) : null
    const rawDocTypes = Array.isArray(body['doc_types']) ? body['doc_types'] : [body['doc_types']]
    const fileInputs = this.buildFileInputs(bomFiles, rawDocTypes)
    const ncInputs: NcFileInput[] = (uploadedFiles?.nc_files ?? []).map(f => ({ buffer: f.buffer, originalname: f.originalname }))
    assertNcUploadFiles(ncInputs)
    const uploadMode = (body['upload_mode'] === 'separate' ? 'separate' : 'combined') as 'combined' | 'separate'
    return this.svc.preview(fileInputs, ncInputs, uploadMode, { projectId, zoneId, subZoneId }, parseManualPartsField(body['manual_parts']))
  }

  // ── Upload NC later (BDT-D-02, 2026-12-10, wiki features/bom-nc-later-plan) ──
  @Post('bom/nc/preview')
  @RequiresPermission('boms', 'update')
  @ApiOperation({ summary: 'Upload NC later · dry run: what the NC files would fill or change in the zone ACTIVE parts — no DB writes' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileFieldsInterceptor(NC_FILE_FIELDS, { storage: memoryStorage(), limits: { fileSize: NC_LATER_FILE_MAX_BYTES } }))
  previewNc(@UploadedFiles() uploaded: { nc_files?: MulterFile[] }, @Body() body: Record<string, string>) {
    return this.ncFill.preview(this.ncInputs(uploaded), this.dispatchIdOf(body))
  }

  @Post('bom/nc')
  @RequiresPermission('boms', 'update')
  @ApiOperation({ summary: 'Upload NC later · fill NC data into the zone ACTIVE parts (same version, rev unchanged, no MO sync)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileFieldsInterceptor(NC_FILE_FIELDS, { storage: memoryStorage(), limits: { fileSize: NC_LATER_FILE_MAX_BYTES } }))
  saveNc(@UploadedFiles() uploaded: { nc_files?: MulterFile[] }, @Body() body: Record<string, string>, @CurrentUser() user: JwtPayload) {
    const base = parseRequiredBaseField(body['base_dispatch_id'])
    return this.ncFill.save(this.ncInputs(uploaded), this.dispatchIdOf(body), base, user.sub, user.login)
  }

  private ncInputs(uploaded: { nc_files?: MulterFile[] }): NcFileInput[] {
    const files = uploaded?.nc_files ?? []
    if (!files.length) throw new BadRequestException('No NC files uploaded')
    assertNcUploadFiles(files)
    return files.map(f => ({ buffer: f.buffer, originalname: f.originalname }))
  }

  private dispatchIdOf(body: Record<string, string>): number {
    return parseDispatchIdField(body['dispatch_id'])
  }

  private buildFileInputs(bomFiles: MulterFile[], rawDocTypes: (string | undefined)[]): FileInput[] {
    return bomFiles.map((f, i) => {
      const docType: BomDocType = (rawDocTypes[i] as BomDocType) ?? classifyFilename(f.originalname)
      if (!docType) {
        throw new BadRequestException(
          `Cannot determine doc_type for file "${f.originalname}" — rename it or pass doc_types explicitly`,
        )
      }
      return {
        buffer: f.buffer,
        originalname: f.originalname,
        mimetype: f.mimetype,
        size: f.size,
        docType,
      }
    })
  }

  @Get('dispatches')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'List BOM dispatches' })
  list(@Query() query: QueryDispatchDto) {
    return this.svc.list(query)
  }

  @Get('dispatches/latest-revision')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Get the latest revision number for a zone/sub-zone (null if none exists yet)' })
  getLatestRevision(@Query() query: QueryLatestRevisionDto) {
    return this.svc.getLatestRevision(query.project_id, query.zone_id, query.sub_zone_id ?? null)
  }

  @Get('dispatches/:id')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Get BOM dispatch detail' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(id)
  }

  @Get('dispatches/:id/revisions')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Get revision history for a dispatch' })
  getRevisions(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getRevisions(id)
  }

  @Get('dispatches/:id/diff')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Compare dispatch with its previous version' })
  async getDiff(
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ) {
    const result = await this.diffSvc.computeDiff(id)
    if (!result) return res.status(HttpStatus.NO_CONTENT).send()
    return res.status(HttpStatus.OK).json(result)
  }

  @Get('dispatches/:id/diff/bim-models')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: "Match the diff's assembly marks against the project's 2 most recent complete BIM model versions" })
  async getDiffBimModels(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: QueryDiffBimModelsDto,
    @Res() res: Response,
  ) {
    const result = await this.diffBimMatchSvc.getDiffBimModels(id, {
      oldModelId: query.old_model_id,
      newModelId: query.new_model_id,
    })
    if (!result) return res.status(HttpStatus.NO_CONTENT).send()
    return res.status(HttpStatus.OK).json(result)
  }

  @Get('dispatches/:id/rename-candidates')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Marks/parts that disappeared in this BOM version + likely new names (rename pairing, 2026-10-21)' })
  getRenameCandidates(@Param('id', ParseIntPipe) id: number) {
    return this.renameSvc.candidates(id)
  }

  @Get('dispatches/:id/renames')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Confirmed mark/part renames of this BOM version + their History' })
  getRenames(@Param('id', ParseIntPipe) id: number) {
    return this.renameSvc.list(id)
  }

  @Post('dispatches/:id/renames')
  @RequiresPermission('boms', 'update')
  @ApiOperation({ summary: 'Confirm mark/part renames (old name = same piece as new name)' })
  saveRenames(@Param('id', ParseIntPipe) id: number, @Body() dto: SaveRenamesDto, @CurrentUser() user: JwtPayload) {
    return this.renameSvc.pair(id, dto.renames, user.sub, user.login)
  }

  @Delete('dispatches/:id/renames/:renameId')
  @RequiresPermission('boms', 'update')
  @ApiOperation({ summary: 'Undo a rename pair while nothing has used it (a1)' })
  undoRename(@Param('id', ParseIntPipe) id: number, @Param('renameId', ParseIntPipe) renameId: number, @CurrentUser() user: JwtPayload) {
    return this.renameSvc.undo(id, renameId, user.sub, user.login)
  }

  @Get('bom/assemblies/:id/rev-history')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: "A mark's BOM Rev history — field old→new, parts, renames, who/when (2026-10-26)" })
  getRevHistory(@Param('id', ParseIntPipe) id: number) {
    return this.revHistorySvc.history(id)
  }

  @Get('dispatches/:id/mapping')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Get eBOM ↔ mBOM product mapping for a dispatch' })
  getMapping(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getMapping(id)
  }

  @Get('dispatches/:id/paint-config')
  @RequiresPermission('boms', 'view')
  @ApiOperation({ summary: 'Get paint config for a dispatch' })
  getPaintConfig(@Param('id', ParseIntPipe) id: number) {
    return this.paintSvc.getConfig(id)
  }

  @Post('dispatches/:id/paint-config')
  @RequiresPermission('boms', 'update')
  @ApiOperation({ summary: 'Save paint config for a dispatch' })
  savePaintConfig(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SavePaintConfigDto,
  ) {
    return this.paintSvc.saveConfig(id, dto)
  }

  @Post('dispatches/:id/assembly-match')
  @RequiresPermission('boms', 'update')
  @HttpCode(204)
  @ApiOperation({ summary: 'Save Standard/Custom type assignments for assemblies' })
  saveAssemblyMatch(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveAssemblyMatchDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.svc.saveAssemblyMatch(id, dto.assignments, user.sub)
  }
}
