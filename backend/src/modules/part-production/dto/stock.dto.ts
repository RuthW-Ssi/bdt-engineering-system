import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { LOCATION_KINDS } from '../locations'
import { STOCK_ITEM_TYPES, STOCK_MOVE_REASONS } from '../stock-moves'

export class CreateLocationDto {
  @ApiProperty({ example: 'KIT/Bay-2', description: 'unique; letters, digits, / _ . - and spaces' })
  @IsString() @MinLength(1) @MaxLength(40) @Matches(/^[A-Za-z0-9][A-Za-z0-9/_. -]*$/, { message: 'code may only use letters, digits, / _ . - and spaces' })
  code!: string

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80)
  name!: string

  @ApiProperty({ enum: LOCATION_KINDS }) @IsIn(LOCATION_KINDS)
  kind!: string
}

export class UpdateLocationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(80)
  name?: string

  @ApiPropertyOptional({ description: 'false = deactivate (a default location cannot be deactivated)' }) @IsOptional() @IsBoolean()
  active?: boolean
}

export class QueryLocationsDto {
  @ApiPropertyOptional({ enum: LOCATION_KINDS }) @IsOptional() @IsIn(LOCATION_KINDS)
  kind?: string

  @ApiPropertyOptional({ description: 'true = active only' }) @IsOptional() @IsIn(['true', 'false'])
  active?: string
}

export class QueryStockDto {
  @ApiPropertyOptional({ enum: STOCK_ITEM_TYPES, description: 'omitted = plates, tags and BU pieces' }) @IsOptional() @IsIn(STOCK_ITEM_TYPES)
  kind?: string

  @ApiPropertyOptional({ description: 'location code' }) @IsOptional() @IsString() @MaxLength(40)
  location?: string
}

export class QueryMovesDto {
  @ApiPropertyOptional({ enum: STOCK_ITEM_TYPES }) @IsOptional() @IsIn(STOCK_ITEM_TYPES)
  item_type?: string

  @ApiPropertyOptional({ description: 'with item_type: plate / tag / BU piece id' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  item_id?: number

  @ApiPropertyOptional({ description: 'moves from or to this location code' }) @IsOptional() @IsString() @MaxLength(40)
  location?: string

  @ApiPropertyOptional({ enum: STOCK_MOVE_REASONS }) @IsOptional() @IsIn(STOCK_MOVE_REASONS)
  reason?: string

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number
}

export class TransferDto {
  @ApiProperty({ enum: STOCK_ITEM_TYPES }) @IsIn(STOCK_ITEM_TYPES)
  item_type!: string

  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  item_id!: number

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(40)
  to_location!: string

  @ApiPropertyOptional({ description: 'TAG only; must equal the whole on-hand quantity (partial transfer not supported)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  qty?: number
}
