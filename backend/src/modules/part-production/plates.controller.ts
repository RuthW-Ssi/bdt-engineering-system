import {
  BadRequestException, Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, Res,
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
import { PlatesService } from './plates.service'
import { ImportPlatesDto, PlateListQueryDto, PlateReasonDto } from './dto/plate.dto'
import { MAX_PLATE_FILE_BYTES } from './plate-import-parser'

// Part Production P1 — plate stock and import (WP2).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class PlatesController {
  constructor(private readonly svc: PlatesService) {}

  @Get('plates')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Plate stock list (filters: status, grade, thick_mm, heat_no, q; paged)' })
  list(@Query() q: PlateListQueryDto) {
    return this.svc.list(q)
  }

  // Declared before :id so "template" is not parsed as an id.
  @Get('plates/template')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Download the plate import template (.xlsx)' })
  template(@Res() res: Response) {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', 'attachment; filename="bdt-plate-import-template.xlsx"')
    res.send(this.svc.template())
  }

  @Get('plates/:id')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'One plate with remnant family, cutting order and history' })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id)
  }

  @Post('plates/import')
  @RequiresPermission('part-production', 'create')
  @ApiOperation({ summary: 'Import available plates from Excel (all-or-nothing; dry_run=true previews only)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_PLATE_FILE_BYTES } }))
  import(
    @Body() dto: ImportPlatesDto,
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file?: { originalname: string; buffer: Buffer },
  ) {
    if (!file) throw new BadRequestException('file is required')
    if (!/\.xlsx$/i.test(file.originalname)) throw new BadRequestException('รับเฉพาะ .xlsx')
    return this.svc.importPlates(file, dto.dry_run === true, user.sub)
  }

  @Post('plates/:id/withdraw')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'AVAILABLE → WITHDRAWN (reason required)' })
  withdraw(@Param('id', ParseIntPipe) id: number, @Body() dto: PlateReasonDto, @CurrentUser() user: JwtPayload) {
    return this.svc.withdraw(id, dto.reason, user.sub)
  }

  @Post('plates/:id/restore')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'WITHDRAWN → AVAILABLE (reason required)' })
  restore(@Param('id', ParseIntPipe) id: number, @Body() dto: PlateReasonDto, @CurrentUser() user: JwtPayload) {
    return this.svc.restore(id, dto.reason, user.sub)
  }
}
