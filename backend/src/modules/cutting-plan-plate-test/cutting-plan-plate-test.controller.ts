import { Body, Controller, Param, Get, HttpCode, HttpException, HttpStatus, ParseIntPipe, Post, Query, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common'
import { FilesInterceptor } from '@nestjs/platform-express'
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger'
import { memoryStorage } from 'multer'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CuttingPlanPlateTestService, PLATE_NC_MAX_BYTES, PLATE_NC_MAX_FILES } from './cutting-plan-plate-test.service'
import { PlateBomService } from './plate-bom'
import { PlateSizesService } from './plate-sizes'
import { PlateBaselineService } from './plate-baseline'
import { PlateSpService } from './plate-sp'
import { PlateStoredNcService } from './plate-stored-nc'
import { PlateNestDto } from './dto/nest-plate.dto'
import { PlateRemnantsQueryDto } from './dto/plate-remnants-query.dto'
import { PlateRemnantsService } from './plate-remnants'

// The largest real NC1 file is 1.9 KB. Keep in step with the frontend constants. MAX_FILES stays well under ~1,750:
// multer 2.0.2 crashes the process on a failed request with that many files (GHSA-5528-5vmv-3xc2; upgrade is REQ-002).
// fields: 0 + parts cap the multipart parts before multer collects them. busboy 1.6 raises its parts limit as soon as
// the count REACHES it (files only when it is passed), so parts is MAX_FILES + 1: 500 files pass, 501 get a 400.
const MAX_FILES = PLATE_NC_MAX_FILES
const MAX_BYTES = PLATE_NC_MAX_BYTES
/** POST /nest runs at once per instance (CPP-T01 security #6). A run keeps a CPU busy for seconds; a third gets 429. */
export const NEST_MAX_RUNNING = 2

@ApiTags('cutting-plan-test')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('cutting-plan-test/plate')
export class CuttingPlanPlateTestController {
  private nestRunning = 0 // in-process only: Cloud Run instances do not share it
  constructor(private readonly svc: CuttingPlanPlateTestService, private readonly bom: PlateBomService, private readonly sizes: PlateSizesService, private readonly baseline: PlateBaselineService, private readonly sp: PlateSpService, private readonly storedNc: PlateStoredNcService, private readonly remnants: PlateRemnantsService) {}

  @Post('parse')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: read Tekla NC1 plate files into parts (grade, size, area, weight, holes) — nothing is stored' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string', format: 'binary' } } } } })
  @UseInterceptors(FilesInterceptor('files', MAX_FILES, { storage: memoryStorage(), limits: { fileSize: MAX_BYTES, files: MAX_FILES, fields: 0, parts: MAX_FILES + 1 } }))
  parse(@UploadedFiles() files?: { originalname: string; buffer: Buffer }[]) {
    return this.svc.parse(files)
  }

  // CPP-ST-002 (CPP-D-22 a): the plate quantities of one zone from its latest BOM revision, in place of a Part List file
  @Get('bom')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: plate (PL / PLT) marks and quantities of a zone from its current BOM (ACTIVE full-shop rows, sub-zones added up) — read only' })
  bomPlates(@Query('project_id', ParseIntPipe) projectId: number, @Query('zone_id', ParseIntPipe) zoneId: number) {
    return this.bom.plates(projectId, zoneId)
  }

  // CPP-ST-047 (CPP-D-90 c): which zones of a project have stored NC1 files, for the zone dropdown tag
  @Get('bom-nc/zones')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: ids of the zones of a project whose current BOM has stored NC1 files - read only' })
  bomNcZones(@Query('project_id', ParseIntPipe) projectId: number) {
    return this.storedNc.zonesWithStored(projectId)
  }

  // CPP-ST-047 (CPP-D-83): the parts of the zone's current BOM read from the NC1 files stored at BOM upload
  @Get('bom-nc')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: "CP-Plate-Test: plate parts read from the NC1 files stored with the zone's current BOM (latest revision of each plate mark) - read only" })
  bomNc(@Query('project_id', ParseIntPipe) projectId: number, @Query('zone_id', ParseIntPipe) zoneId: number) {
    return this.storedNc.read(projectId, zoneId)
  }

  // CPP-ST-043 (CPP-D-47 b): plate sizes used in past Plate uploads, per grade + thickness, for step 2's stock editor
  @Get('used-sizes')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: plate sizes (width <= length) used in past Plate uploads per grade + thickness, with plate counts, most plates first — read only' })
  usedSizes() {
    return this.sizes.usedSizes()
  }

  // CPP-ST-057 (CPP-D-112 a): plate remnants of the register for one grade + thickness; nothing is reserved
  @Get('remnants')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: plate remnants of the Plate tab register (available 1 or more) for one grade + thickness; rows that are not rectangles carry a reason - read only' })
  registerRemnants(@Query() q: PlateRemnantsQueryDto) {
    return this.remnants.list(q.grade, q.thickness_mm)
  }

  // CPP-ST-006 (CPP-D-05 a): % nesting of the plates already uploaded, per grade + thickness (median, middle half, plates)
  @Get('nesting-baseline')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: median and middle half of nesting_percent of past Plate uploads per grade + thickness, with plate counts — read only' })
  nestingBaseline() {
    return this.baseline.baseline()
  }

  // CPP-ST-034 (CPP-D-60 a): the Plate uploads of a zone, and the raw figures of one upload per grade + thickness; read only, no judgement here
  @Get('sp-uploads')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: the Plate uploads (Smart Production) of a zone: version, revision, lot, date, plate count — read only' })
  spUploads(@Query('project_id', ParseIntPipe) projectId: number, @Query('zone_id', ParseIntPipe) zoneId: number) {
    return this.sp.uploads(projectId, zoneId)
  }

  @Get('sp-uploads/:id')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: plates, marks and remnants of one Plate upload per grade + thickness, as stored — read only' })
  spUpload(@Param('id', ParseIntPipe) id: number) {
    return this.sp.upload(id)
  }

  // CPP-ST-004: one grade + thickness group per request (the client runs the groups one after another)
  @Post('nest')
  @HttpCode(200)
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: nest one grade + thickness group on its checked stock sizes (least plate area) — nothing is stored' })
  async nest(@Body() dto: PlateNestDto) {
    if (this.nestRunning >= NEST_MAX_RUNNING) throw new HttpException('Nesting is busy, try again', HttpStatus.TOO_MANY_REQUESTS)
    this.nestRunning++
    try {
      return await this.svc.nest(dto)
    } finally {
      this.nestRunning--
    }
  }
}
