import {
  BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Res,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger'
import { memoryStorage } from 'multer'
import type { Response } from 'express'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { JwtPayload } from '../auth/auth.service'
import { CostsService } from './costs.service'
import { UploadCostImportDto } from './dto/upload-cost-import.dto'

const MAX_SIZE = 10 * 1024 * 1024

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
  @ApiOperation({ summary: 'One project: by cost element, actual by zone and by month, batches' })
  project(@Param('code') code: string) {
    return this.svc.projectDetail(code)
  }
}
