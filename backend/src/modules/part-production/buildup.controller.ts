import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import type { JwtPayload } from '../auth/auth.service'
import { BuildupService } from './buildup.service'
import { KitIssueService } from './kit-issue.service'
import { KitIssueListQueryDto, VoidKitIssueDto } from './dto/kit-issue.dto'
import { BoardQueryDto, BuDoneDto, BuPieceListQueryDto, BuScrapDto } from './dto/buildup.dto'

// Part Production P2 (WP-A2) — kit issues (list / detail with labels / void), BU pieces, build-up board.
// Kit issue itself is POST /part-production/kits/issue (KitController). Plan p2-dev-plan.md §4.
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class BuildupController {
  constructor(private readonly svc: BuildupService, private readonly issues: KitIssueService) {}

  @Get('kit-issues')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Kit issues (newest first), filter by project / stage / status / assembly' })
  listIssues(@Query() q: KitIssueListQueryDto) {
    return this.issues.list(q)
  }

  @Get('kit-issues/:id')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'One kit issue: lines with plate heat, BU pieces, printable labels (QR)' })
  getIssue(@Param('id', ParseIntPipe) id: number) {
    return this.issues.get(id)
  }

  @Post('kit-issues/:id/void')
  @HttpCode(200)
  @RequiresPermission('part-production', 'delete')
  @ApiOperation({ summary: 'Void a kit issue (ISSUED → VOID): counters and BU pieces restored; refused if pieces moved on or the WO gate would break' })
  voidIssue(@Param('id', ParseIntPipe) id: number, @Body() dto: VoidKitIssueDto, @CurrentUser() user: JwtPayload) {
    return this.issues.void(id, dto.reason, user.sub)
  }

  @Get('bu-pieces')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'BU pieces (newest first), filter by project / status' })
  listPieces(@Query() q: BuPieceListQueryDto) {
    return this.svc.list(q)
  }

  @Get('bu-pieces/:id')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'One BU piece (scan page): Kit-BU with plate heats, Kit-FIT that took it, QR label' })
  getPiece(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id)
  }

  @Post('bu-pieces/:id/done')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'BU done: IN_PROCESS → IN_STOCK (default BU/Stock)' })
  done(@Param('id', ParseIntPipe) id: number, @Body() dto: BuDoneDto, @CurrentUser() user: JwtPayload) {
    return this.svc.done(id, dto.location, user.sub)
  }

  @Post('bu-pieces/:id/scrap')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Scrap a BU piece (IN_PROCESS / IN_STOCK → SCRAPPED); its Kit-BU set must be issued again' })
  scrap(@Param('id', ParseIntPipe) id: number, @Body() dto: BuScrapDto, @CurrentUser() user: JwtPayload) {
    return this.svc.scrap(id, dto.reason, user.sub)
  }

  @Get('buildup/board')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Build-up board: assemblies with a Kit-BU (BU / FIT kit numbers) and live BU pieces' })
  board(@Query() q: BoardQueryDto) {
    return this.svc.board(q.project_id)
  }
}
