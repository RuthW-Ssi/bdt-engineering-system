import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger'

export const PLATE_STATUSES = ['AVAILABLE', 'RESERVED', 'ISSUED', 'CONSUMED', 'WITHDRAWN'] as const

export class PlateListQueryDto {
  @ApiPropertyOptional({ enum: PLATE_STATUSES })
  @IsOptional() @IsIn(PLATE_STATUSES as unknown as string[])
  status?: string

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30)
  grade?: string

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0)
  thick_mm?: number

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60)
  heat_no?: string

  @ApiPropertyOptional({ description: 'search plate no / BP code / heat / coil / lot' })
  @IsOptional() @IsString() @MaxLength(60)
  q?: string

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number

  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  page_size?: number
}

export class ImportPlatesDto {
  @ApiPropertyOptional({ description: 'true = validate and preview only, write nothing' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  dry_run?: boolean
}

export class PlateReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 200 })
  @IsString() @MinLength(3) @MaxLength(200)
  reason!: string
}
