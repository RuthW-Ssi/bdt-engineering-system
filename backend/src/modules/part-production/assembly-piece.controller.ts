import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { AssemblyPieceService } from './assembly-piece.service'
import { AsmPieceListQueryDto, GeneratePiecesDto, MarkPrintedDto, PieceLabelsQueryDto, ResolvePieceQueryDto, VoidPieceDto } from './dto/assembly-piece.dto'

// Assembly piece QR (plan assembly-qr-dev-plan.md §4). Fixed paths (generate / labels / printed / resolve) before :id.
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production/assembly-pieces')
export class AssemblyPieceController {
  constructor(private readonly svc: AssemblyPieceService) {}

  @Get()
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Assembly pieces of a project (newest first, max 1000); with assembly_id adds qty_total / active / remaining / over_qty' })
  list(@Query() q: AsmPieceListQueryDto) {
    return this.svc.list(q)
  }

  @Post('generate')
  @HttpCode(201)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Manual QR pieces for an assembly whose Kit-FIT is NA (count default = all still without a QR); 409 otherwise' })
  generate(@Body() dto: GeneratePiecesDto, @CurrentUser() user: JwtPayload) {
    return this.svc.generate(dto, user.sub)
  }

  @Get('labels')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Printable labels of ACTIVE pieces, QR as PNG data URL. Exactly one of kit_issue_id / assembly_id / ids (max 500)' })
  labels(@Query() q: PieceLabelsQueryDto) {
    return this.svc.labels(q)
  }

  @Post('printed')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Count a print: print_count + 1 and last_print_at on the given ACTIVE pieces' })
  printed(@Body() dto: MarkPrintedDto, @CurrentUser() user: JwtPayload) {
    return this.svc.printed(dto.ids, user.sub)
  }

  @Get('resolve')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Scan page lookup: project code + mark + serial (case / spaces ignored) → piece detail, or 404' })
  resolve(@Query() q: ResolvePieceQueryDto) {
    return this.svc.resolve(q)
  }

  @Get(':id')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'One piece: BOM, Kit-FIT issue + plate heats, BU piece chain, work orders, label, trace precision' })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id)
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequiresPermission('part-production', 'delete')
  @ApiOperation({ summary: 'Void a manual piece (no kit issue); Kit-FIT pieces are voided with their kit issue' })
  void(@Param('id', ParseIntPipe) id: number, @Body() dto: VoidPieceDto, @CurrentUser() user: JwtPayload) {
    return this.svc.void(id, dto.reason, user.sub)
  }
}
