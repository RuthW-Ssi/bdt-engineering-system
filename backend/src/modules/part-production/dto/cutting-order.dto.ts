import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { CO_STATUSES } from '../co-rules'

// Part Production P1 — Cutting Order requests (plan §4).

export class QueryCuttingOrdersDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) project_id?: number
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) upload_id?: number
  @ApiPropertyOptional({ enum: CO_STATUSES }) @IsOptional() @IsIn(CO_STATUSES) status?: string
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number
}

export class GenerateCuttingOrdersDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) upload_id!: number
  @ApiPropertyOptional({ type: [Number], description: 'only these nestings of the upload; all when omitted' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @Type(() => Number) @IsInt({ each: true }) @Min(1, { each: true })
  nesting_ids?: number[]
}

export class ReserveCuttingOrderDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) plate_id!: number
  @ApiPropertyOptional({ description: 'needed (≥ 5 characters) when grade or size does not fit; thickness can never be overridden' })
  @IsOptional() @IsString() @MaxLength(200) override_reason?: string
}

export class RemnantSizeDto {
  @ApiProperty() @IsNumber() @Min(1) @Max(100000) length_mm!: number
  @ApiProperty() @IsNumber() @Min(1) @Max(100000) width_mm!: number
}

export class CutCuttingOrderDto {
  @ApiPropertyOptional({ type: [RemnantSizeDto], description: "the real remnants; default = the nesting's planned remnants" })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => RemnantSizeDto)
  remnants?: RemnantSizeDto[]

  @ApiPropertyOptional({ description: 'true = no remnant at all' }) @IsOptional() @IsBoolean() no_remnant?: boolean
}

/** CNC capability check (S30-CAP): the cutter, and the override reason when its check BLOCKs (machine-capability:delete). */
export class IssueCuttingOrderDto {
  @ApiPropertyOptional({ description: 'equipment_resource id of the cutter; required when an ENFORCE machine supports the nesting technology' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) machine_id?: number

  @ApiPropertyOptional({ description: '≥ 10 characters (trimmed); only used when the capability check BLOCKs — sets 100% QC on the order' })
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) @IsString() @MinLength(10) @MaxLength(200)
  capability_override_reason?: string
}
