import { Controller, Post, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common'
import { FilesInterceptor } from '@nestjs/platform-express'
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger'
import { memoryStorage } from 'multer'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'

// The largest real NC1 file is 1.9 KB. Keep in step with the frontend constants. MAX_FILES stays well under ~1,750:
// multer 2.0.2 crashes the process on a failed request with that many files (GHSA-5528-5vmv-3xc2; upgrade is REQ-002).
// fields: 0 + parts cap the multipart parts before multer collects them. busboy 1.6 raises its parts limit as soon as
// the count REACHES it (files only when it is passed), so parts is MAX_FILES + 1: 500 files pass, 501 get a 400.
const MAX_FILES = 500
const MAX_BYTES = 16 * 1024

// No DTO yet: the request is files only. The first class-validator DTO comes with ST-003 (stock and machine values).
@ApiTags('cutting-plan-test')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('cutting-plan-test/plate')
export class CuttingPlanPlateTestController {
  constructor(private readonly svc: CuttingPlanPlateTestService) {}

  @Post('parse')
  @RequiresPermission('cutting-plan', 'view')
  @ApiOperation({ summary: 'CP-Plate-Test: read Tekla NC1 plate files into parts (grade, size, area, weight, holes) — nothing is stored' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string', format: 'binary' } } } } })
  @UseInterceptors(FilesInterceptor('files', MAX_FILES, { storage: memoryStorage(), limits: { fileSize: MAX_BYTES, files: MAX_FILES, fields: 0, parts: MAX_FILES + 1 } }))
  parse(@UploadedFiles() files?: { originalname: string; buffer: Buffer }[]) {
    return this.svc.parse(files)
  }
}
