import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { CuttingOrdersService } from './cutting-orders.service'
import { CutCuttingOrderDto, GenerateCuttingOrdersDto, IssueCuttingOrderDto, QueryCuttingOrdersDto, ReserveCuttingOrderDto } from './dto/cutting-order.dto'

// Part Production P1 — Cutting Orders (WP3). /cutting-orders/:id/tags/labels lives with the tag labels (WP4).
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class CuttingOrdersController {
  constructor(private readonly svc: CuttingOrdersService) {}

  @Get('cutting-orders')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Cutting Orders by project / upload / status, 50 per page' })
  list(@Query() q: QueryCuttingOrdersDto) {
    return this.svc.list(q)
  }

  @Post('cutting-orders/generate')
  @HttpCode(200)
  @RequiresPermission('part-production', 'create')
  @ApiOperation({ summary: 'Create the missing Cutting Orders (count per nesting) and part tags of a PLATE upload — idempotent' })
  generate(@CurrentUser() user: JwtPayload, @Body() dto: GenerateCuttingOrdersDto) {
    return this.svc.generate(user.sub, dto)
  }

  @Get('cutting-orders/:id')
  @RequiresPermission('part-production', 'view')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.svc.detail(id)
  }

  @Get('cutting-orders/:id/candidates')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'AVAILABLE plates of the nesting thickness with their fit problems' })
  candidates(@Param('id', ParseIntPipe) id: number) {
    return this.svc.candidates(id)
  }

  @Post('cutting-orders/:id/reserve')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  reserve(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: ReserveCuttingOrderDto) {
    return this.svc.reserve(user.sub, id, dto)
  }

  @Post('cutting-orders/:id/release')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  release(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.release(user.sub, id)
  }

  @Get('cutting-orders/:id/machines')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'CNC capability: machines for the nesting technology, each with its release decision (OK / WARN / BLOCK)' })
  machines(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.machines(id, user)
  }

  @Post('cutting-orders/:id/issue')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'RESERVED → ISSUED · capability gate: 400 MACHINE_REQUIRED, 409 CAPABILITY_BLOCK unless capability_override_reason + machine-capability:delete (→ qc_100)' })
  issue(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: IssueCuttingOrderDto) {
    return this.svc.issue(user.sub, id, dto ?? {}, user)
  }

  @Post('cutting-orders/:id/qc100-done')
  @HttpCode(200)
  @RequiresPermission('machine-capability', 'update')
  @ApiOperation({ summary: 'Close the 100% QC an overridden capability BLOCK put on the order' })
  qc100Done(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.qc100Done(user.sub, id)
  }

  @Post('cutting-orders/:id/cut')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Cut done: plate CONSUMED, remnants become new plates — a second call returns already: true' })
  cut(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number, @Body() dto: CutCuttingOrderDto) {
    return this.svc.cut(user.sub, id, dto)
  }

  @Delete('cutting-orders/:id')
  @RequiresPermission('part-production', 'delete')
  remove(@CurrentUser() user: JwtPayload, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(user.sub, id)
  }
}
