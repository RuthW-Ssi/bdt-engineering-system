import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { JwtPayload } from '../auth/auth.service'
import { FabPresetsService, type PresetDto } from './fab-presets.service'
import { ProjectProgressService } from './project-progress.service'

// Fabrication stage presets (2026-12-08) — read by anyone who can see progress,
// changed by admin / BCD (department read live, checked in the service).
@ApiTags('fab-stage-presets')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('fab-stage-presets')
export class FabPresetsController {
  constructor(private readonly presets: FabPresetsService, private readonly progress: ProjectProgressService) {}

  @Get()
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Every preset with its stages, how many projects use the same list, and whether the caller may edit' })
  async list(@CurrentUser() user: JwtPayload) {
    return this.presets.list(await this.progress.departmentOf(user.sub))
  }

  @Post()
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: 'Create a preset (name unique; stage weights total 100)' })
  async create(@Body() dto: PresetDto, @CurrentUser() user: JwtPayload) {
    return this.presets.create(dto, user.sub, await this.progress.departmentOf(user.sub))
  }

  @Post(':id/preview')
  @RequiresPermission('project-tracking', 'view')
  @ApiOperation({ summary: 'Before saving a preset: per project using it, the marks at 100% that would drop — no writes' })
  previewUpdate(@Param('id', ParseIntPipe) id: number, @Body() dto: PresetDto) {
    return this.presets.previewUpdate(id, dto)
  }

  @Put(':id')
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: 'Rename a preset and/or replace its stages — every project using it is updated in the same transaction' })
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: PresetDto, @CurrentUser() user: JwtPayload) {
    return this.presets.update(id, dto, user.sub, await this.progress.departmentOf(user.sub))
  }

  @Delete(':id')
  @RequiresPermission('project-tracking', 'update')
  @ApiOperation({ summary: 'Delete a preset — projects keep their own stages' })
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtPayload) {
    return this.presets.remove(id, await this.progress.departmentOf(user.sub))
  }
}
