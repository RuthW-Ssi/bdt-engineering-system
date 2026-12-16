import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { ASM_PIECE_STATUSES } from '../assembly-piece-rules'

export class AsmPieceListQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  project_id!: number

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  zone_id?: number

  @ApiPropertyOptional({ description: 'bom_assembly id → its zone + mark; adds qty_total / active / remaining / over_qty' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  assembly_id?: number

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  kit_issue_id?: number

  @ApiPropertyOptional({ enum: ASM_PIECE_STATUSES }) @IsOptional() @IsIn(ASM_PIECE_STATUSES as string[])
  status?: string
}

export class GeneratePiecesDto {
  @ApiProperty({ description: 'ACTIVE bom_assembly id whose Kit-FIT is NA' }) @Type(() => Number) @IsInt() @Min(1)
  assembly_id!: number

  @ApiPropertyOptional({ description: 'default = every piece of the mark still without a QR' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000)
  count?: number
}

export class PieceLabelsQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  kit_issue_id?: number

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  assembly_id?: number

  @ApiPropertyOptional({ description: 'comma separated piece ids, max 500' })
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.split(',').map(s => Number(s.trim())) : value))
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsInt({ each: true }) @Min(1, { each: true })
  ids?: number[]
}

export class MarkPrintedDto {
  @ApiProperty({ type: [Number] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @Type(() => Number) @IsInt({ each: true }) @Min(1, { each: true })
  ids!: number[]
}

export class ResolvePieceQueryDto {
  @ApiProperty({ description: 'project code, case-insensitive' }) @IsString() @MinLength(1) @MaxLength(60)
  project_code!: string

  @ApiProperty({ description: 'assembly mark, case / spaces ignored' }) @IsString() @MinLength(1) @MaxLength(60)
  mark!: string

  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  serial!: number
}

export class VoidPieceDto {
  @ApiProperty({ minLength: 5, maxLength: 200 }) @IsString() @MinLength(5) @MaxLength(200)
  reason!: string
}
