import { Type } from 'class-transformer'
import { IsNumber, IsOptional, IsPositive, IsString, Max, MaxLength } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { PLATE_NEST_MAX } from './nest-plate.dto'

// CPP-ST-057: query of GET cutting-plan-test/plate/remnants
export class PlateRemnantsQueryDto {
  @ApiPropertyOptional({ description: 'grade; absent or empty = no rows' }) @IsOptional() @IsString() @MaxLength(40) grade?: string
  @ApiProperty() @Type(() => Number) @IsNumber() @IsPositive() @Max(PLATE_NEST_MAX.thicknessMm) thickness_mm!: number
}
