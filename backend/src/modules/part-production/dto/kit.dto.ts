import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { KIT_STATUSES } from '../kit-allocation'

export class KitListQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  project_id!: number

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  zone_id?: number

  @ApiPropertyOptional({ enum: KIT_STATUSES })
  @IsOptional() @IsIn(KIT_STATUSES as unknown as string[])
  status?: string
}

export class ShortageQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  project_id?: number
}

export class SortTagDto {
  @ApiProperty({ description: 'pieces sorted so far (absolute, 0..tag qty)', minimum: 0 })
  @Type(() => Number) @IsInt() @Min(0) @Max(1_000_000)
  qty_sorted!: number

  @ApiPropertyOptional({ description: 'P2: active KIT location where the sorted pieces lie (default KIT/Area)' })
  @IsOptional() @IsString() @MaxLength(40)
  location_code?: string
}
