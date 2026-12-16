import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { RequiresPermission } from '../../common/decorators/permission.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { JwtPayload } from '../auth/auth.service'
import { StockService } from './stock.service'
import { CreateLocationDto, QueryLocationsDto, QueryMovesDto, QueryStockDto, TransferDto, UpdateLocationDto } from './dto/stock.dto'

// Part Production P2 — locations, stock on hand, move ledger, transfers (WP-A3). Plan p2-dev-plan.md §4.
@ApiTags('part-production')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('part-production')
export class StockController {
  constructor(private readonly svc: StockService) {}

  @Get('locations')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Locations (filters: kind, active=true)' })
  locations(@Query() q: QueryLocationsDto) {
    return this.svc.listLocations(q)
  }

  @Post('locations')
  @RequiresPermission('part-production', 'create')
  @ApiOperation({ summary: 'Create a location (code unique; never a default)' })
  createLocation(@Body() dto: CreateLocationDto, @CurrentUser() user: JwtPayload) {
    return this.svc.createLocation(user.sub, dto)
  }

  @Patch('locations/:id')
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Rename or (de)activate a location — never deleted; a default cannot be deactivated' })
  updateLocation(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateLocationDto, @CurrentUser() user: JwtPayload) {
    return this.svc.updateLocation(user.sub, id, dto)
  }

  @Get('stock')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'On-hand by location: plates, sorted-not-issued part pieces (tags), BU pieces IN_STOCK' })
  stock(@Query() q: QueryStockDto) {
    return this.svc.onHand(q)
  }

  // Declared before any stock/:id so "moves" is not parsed as an id.
  @Get('stock/moves')
  @RequiresPermission('part-production', 'view')
  @ApiOperation({ summary: 'Stock move ledger (filters: item_type+item_id, location, reason; paged, newest first)' })
  moves(@Query() q: QueryMovesDto) {
    return this.svc.moves(q)
  }

  @Post('stock/transfer')
  @HttpCode(200)
  @RequiresPermission('part-production', 'update')
  @ApiOperation({ summary: 'Move a plate (AVAILABLE) / tag pieces / BU piece (IN_STOCK) to another location of the same kind' })
  transfer(@Body() dto: TransferDto, @CurrentUser() user: JwtPayload) {
    return this.svc.transfer(user.sub, dto)
  }
}
