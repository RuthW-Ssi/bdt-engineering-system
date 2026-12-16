import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength,
  Min, MinLength, ValidateNested,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { BASES, CONTEXTS, EVALS, LEVELS, MODES, QC_STATUSES, TECHNOLOGIES, TRIGGERS } from '../capability-rules'

// CNC capability check requests (plan §4). There is no result / verdict field anywhere: the server computes it.

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

export class MachineConfigDto {
  @ApiProperty({ enum: MODES }) @IsIn(MODES) mode!: string
  @ApiProperty({ enum: TECHNOLOGIES, isArray: true })
  @IsArray() @ArrayMaxSize(TECHNOLOGIES.length) @ArrayUnique() @IsIn(TECHNOLOGIES, { each: true })
  technologies!: string[]
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) workcenter_id?: number | null
}

export class ConsumableChangedDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string
}

export class QueryCriteriaDto {
  @ApiPropertyOptional({ enum: LEVELS }) @IsOptional() @IsIn(LEVELS) level?: string
  @ApiPropertyOptional({ enum: TECHNOLOGIES }) @IsOptional() @IsIn(TECHNOLOGIES) technology?: string
  @ApiPropertyOptional({ description: 'include deactivated versions' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true' || value === '1') @IsBoolean() include_inactive?: boolean
}

export class CreateCriterionDto {
  @ApiPropertyOptional({ description: 'the active criterion this one replaces (new version); omit for a new metric' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) replaces_id?: number
  @ApiProperty({ enum: LEVELS }) @IsIn(LEVELS) level!: string
  @ApiProperty({ enum: TECHNOLOGIES }) @IsIn(TECHNOLOGIES) technology!: string
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(500) thick_min_mm?: number | null
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0) @Max(500) thick_max_mm?: number | null
  @ApiProperty() @Transform(trim) @IsString() @Matches(/^[A-Z][A-Z0-9_]{1,23}$/) metric!: string
  @ApiProperty() @Transform(trim) @IsString() @MinLength(1) @MaxLength(8) unit!: string
  @ApiProperty({ enum: EVALS }) @IsIn(EVALS) eval!: string
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(-9999) @Max(9999) pass_base?: number | null
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(-99) @Max(99) pass_per_thk?: number
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(-9999) @Max(9999) limited_base?: number | null
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(-99) @Max(99) limited_per_thk?: number
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(50) min_readings!: number
  @ApiProperty({ enum: BASES }) @IsIn(BASES) basis!: string
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) source_ref?: string
}

export class FormQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) machine_id!: number
  @ApiProperty({ enum: LEVELS }) @IsIn(LEVELS) level!: string
  @ApiProperty({ enum: TECHNOLOGIES }) @IsIn(TECHNOLOGIES) technology!: string
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0.1) @Max(500) thick_mm!: number
}

export class MeasurementDto {
  @ApiProperty() @IsString() @MaxLength(24) metric!: string
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(99) sample_no!: number
  @ApiPropertyOptional({ nullable: true, description: 'ABS_DEV: the nominal size; deviation = measured − nominal (0 when omitted)' })
  @IsOptional() @IsNumber() @Min(-999999) @Max(999999) nominal?: number | null
  @ApiProperty() @IsNumber() @Min(-999999) @Max(999999) measured!: number
}

export class CreateTestDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) machine_id!: number
  @ApiProperty({ enum: LEVELS }) @IsIn(LEVELS) level!: string
  @ApiProperty({ enum: TECHNOLOGIES }) @IsIn(TECHNOLOGIES) technology!: string
  @ApiProperty() @IsNumber() @Min(0.1) @Max(500) thick_mm!: number
  @ApiProperty({ enum: TRIGGERS }) @IsIn(TRIGGERS) trigger!: string
  @ApiProperty({ description: 'key from POST /machine-capability/photos/presigned-upload (capability/…)' })
  @IsString() @MinLength(12) @MaxLength(300) photo_key!: string
  @ApiProperty({ type: [MeasurementDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => MeasurementDto)
  measurements!: MeasurementDto[]
}

export class QcTestDto {
  @ApiProperty({ type: [MeasurementDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => MeasurementDto)
  measurements!: MeasurementDto[]
}

export class VoidTestDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(5) @MaxLength(200) reason!: string
}

export class QueryTestsDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) machine_id?: number
  @ApiPropertyOptional({ enum: TECHNOLOGIES }) @IsOptional() @IsIn(TECHNOLOGIES) technology?: string
  @ApiPropertyOptional({ enum: LEVELS }) @IsOptional() @IsIn(LEVELS) level?: string
  @ApiPropertyOptional({ enum: QC_STATUSES }) @IsOptional() @IsIn(QC_STATUSES) qc_status?: string
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => value === true || value === 'true' || value === '1') @IsBoolean() include_void?: boolean
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number
}

export class CheckQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) machine_id!: number
  @ApiProperty({ enum: TECHNOLOGIES }) @IsIn(TECHNOLOGIES) technology!: string
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(500) thick_mm?: number
  @ApiPropertyOptional({ description: 'longest part of the job, mm (LIMITED scope)' })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000) max_len?: number
  @ApiPropertyOptional({ enum: CONTEXTS, default: 'PLAN' }) @IsOptional() @IsIn(CONTEXTS) context?: string
}

export const PHOTO_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export class PhotoUploadDto {
  @ApiProperty({ enum: PHOTO_CONTENT_TYPES }) @IsIn(PHOTO_CONTENT_TYPES) content_type!: string
}
