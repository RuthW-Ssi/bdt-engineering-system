import {
  ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max,
  MaxLength, Min, MinLength, ValidateIf, ValidateNested,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { PRODUCT_TYPES, STAGE_PROFILES } from '../capacity-calc'
import { PRIORITY_RULES } from '../auto-suggest'

// Capacity Planning requests (plan §5). Every write is DRAFT-only and checked against the scenario in the service.

export const BASES = ['ASSUMPTION', 'ACTUAL', 'STUDY', 'QUOTE'] as const
export const PRESETS = ['IN_HOUSE', 'OUTSOURCE', 'KIT_OUT', 'BUY_PARTS'] as const
export const DEPARTMENTS = ['PART', 'ASSEMBLY', 'PAINT'] as const
const YM = /^\d{4}-(0[1-9]|1[0-2])$/
const PERIOD = /^(ALL|\d{4}-(0[1-9]|1[0-2]))$/
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)
const bool = ({ value }: { value: unknown }) => value === true || value === 'true' || value === '1'

export class DryRunQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(bool) @IsBoolean() dry_run?: boolean
}
export class ParamsQueryDto {
  @ApiPropertyOptional({ description: 'YYYY-MM-DD, default today' }) @IsOptional() @IsDateString() as_of?: string
}
export class ScenarioQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Matches(/^[A-Z0-9]{2,10}$/) plant?: string
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number
}
export class LoadQueryDto {
  @ApiPropertyOptional({ enum: DEPARTMENTS }) @IsOptional() @IsIn(DEPARTMENTS) department?: string
}
export class DecisionsQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(bool) @IsBoolean() months?: boolean
}
export class OutsourceQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) vendor_id?: number
}
export class CompareQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) a!: number
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) b!: number
}

// Shared fields live in *Fields bases without the required ones: class-validator applies a base class's decorators to
// a redeclared property too, so a required field is never redeclared over an optional one.
class ScenarioFields {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(4000) description?: string | null
  @ApiPropertyOptional({ example: '2026-12' }) @IsOptional() @Matches(YM) period_from?: string
  @ApiPropertyOptional({ example: '2027-12' }) @IsOptional() @Matches(YM) period_to?: string
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(12) prod_offset_months?: number
  @ApiPropertyOptional({ enum: PRIORITY_RULES }) @IsOptional() @IsIn(PRIORITY_RULES) priority_rule?: string
  @ApiPropertyOptional({ example: '2026-12-20' }) @IsOptional() @IsDateString() rate_as_of?: string
}
export class UpdateScenarioDto extends ScenarioFields {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) name?: string
}
export class CreateScenarioDto extends ScenarioFields {
  @ApiPropertyOptional({ default: 'BIF' }) @IsOptional() @Transform(trim) @IsString() @Matches(/^[A-Z0-9]{2,10}$/) plant?: string
  @ApiProperty() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year!: number
  @ApiProperty() @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) name!: string
  @ApiPropertyOptional({ description: 'build capacity rows (1 shift) from approved CAP-* rates' })
  @IsOptional() @IsBoolean() prefill_capacity?: boolean
}
export class CopyScenarioDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) name?: string
}

export class ImportDto {
  @ApiPropertyOptional({ default: 'รายได้ 2027' }) @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(60) sheet?: string
}

class DemandLineFields {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(200) customer_name?: string | null
  @ApiPropertyOptional({ enum: STAGE_PROFILES }) @IsOptional() @IsIn(STAGE_PROFILES) stage_profile?: string
  @ApiPropertyOptional({ enum: ['FIRM', 'TARGET'] }) @IsOptional() @IsIn(['FIRM', 'TARGET']) firmness?: string
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(1e9) tons_total?: number | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(1e9) value_mb_total?: number | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(1e9) value_mb_plan?: number | null
  @ApiPropertyOptional({ nullable: true, description: 'ratio, 0.133 = 13.3%' }) @IsOptional() @IsNumber() @Min(-1) @Max(1) gp_pct?: number | null
  @ApiPropertyOptional({ nullable: true, description: 'manual tons in plan → basis MANUAL, note required; null clears it' })
  @IsOptional() @IsNumber() @Min(0) @Max(1e9) tons_plan?: number | null
  @ApiPropertyOptional({ example: { '2027-01': 13.325 }, description: 'MB per revenue month' })
  @IsOptional() @IsObject() monthly_revenue?: Record<string, number>
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(9999) priority_rank?: number | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) project_id?: number | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(255) note?: string | null
}
export class UpdateDemandLineDto extends DemandLineFields {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(200) name?: string
  @ApiPropertyOptional({ enum: PRODUCT_TYPES }) @IsOptional() @IsIn(PRODUCT_TYPES) product_type?: string
}
export class CreateDemandLineDto extends DemandLineFields {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(1) @MaxLength(200) name!: string
  @ApiProperty({ enum: PRODUCT_TYPES }) @IsIn(PRODUCT_TYPES) product_type!: string
}

export class CapacityRowDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) stage_id!: number
  @ApiPropertyOptional({ default: 'ALL' }) @IsOptional() @Matches(PERIOD) period?: string
  @ApiPropertyOptional({ description: 'delete this (stage, period) row' }) @IsOptional() @IsBoolean() remove?: boolean
  @ApiProperty({ enum: ['RATE', 'DIRECT'] }) @ValidateIf(o => !o.remove) @IsIn(['RATE', 'DIRECT']) method!: string
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'RATE') @IsNumber() @Min(0.001) @Max(1e8) rate_kg_h?: number
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'RATE') @IsNumber() @Min(0) @Max(999) machines?: number
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'RATE') @IsNumber() @Min(0) @Max(3) shifts?: number
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'RATE') @IsNumber() @Min(0) @Max(24) hours_per_shift?: number
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'RATE') @IsNumber() @Min(0) @Max(31) work_days?: number
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'RATE') @IsNumber() @Min(0) @Max(1) utilization?: number
  @ApiPropertyOptional() @ValidateIf(o => !o.remove && o.method === 'DIRECT') @IsNumber() @Min(0) @Max(1e9) direct_ton?: number
  @ApiProperty({ enum: BASES }) @ValidateIf(o => !o.remove) @IsIn(BASES) basis!: string
  @ApiProperty({ example: 'CapEx 2027 p.3 max capacity' })
  @ValidateIf(o => !o.remove) @Transform(trim) @IsString() @MinLength(1) @MaxLength(255) source_ref!: string
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(255) note?: string
}
export class PutCapacityDto {
  @ApiProperty({ type: [CapacityRowDto] }) @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => CapacityRowDto)
  rows!: CapacityRowDto[]
}

export class DecisionRowDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) line_id!: number
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) stage_id!: number
  @ApiPropertyOptional({ default: 'ALL' }) @IsOptional() @Matches(PERIOD) period?: string
  @ApiPropertyOptional({ description: 'delete the row → back to the default (100% in-house)' }) @IsOptional() @IsBoolean() remove?: boolean
  @ApiProperty() @ValidateIf(o => !o.remove) @IsNumber() @Min(0) @Max(100) inhouse_pct!: number
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) vendor_id?: number | null
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(255) note?: string
}
export class PresetDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) line_id!: number
  @ApiProperty({ enum: PRESETS }) @IsIn(PRESETS) preset!: string
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) vendor_id?: number | null
}
export class PutDecisionsDto {
  @ApiPropertyOptional({ type: [DecisionRowDto] }) @IsOptional() @IsArray() @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => DecisionRowDto)
  rows?: DecisionRowDto[]
  @ApiPropertyOptional({ type: [PresetDto] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => PresetDto)
  presets?: PresetDto[]
}
export class AutoSuggestDto {
  @ApiPropertyOptional({ description: 'default: every stage with capacity' })
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(20) @IsInt({ each: true }) @Min(1, { each: true }) stage_ids?: number[]
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() keep_manual?: boolean
}

class VendorFields {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) partner_id?: number | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(1e9) capacity_ton_month?: number | null
  @ApiPropertyOptional({ enum: BASES, nullable: true }) @IsOptional() @IsIn([...BASES, null]) basis?: string | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(255) source_ref?: string | null
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean
}
export class UpdateVendorDto extends VendorFields {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) name?: string
}
export class CreateVendorDto extends VendorFields {
  @ApiProperty() @Transform(trim) @IsString() @Matches(/^[A-Z0-9_-]{1,12}$/) code!: string
  @ApiProperty() @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) name!: string
}
