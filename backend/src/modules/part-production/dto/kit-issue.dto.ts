import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { STAGES } from '../kit-allocation'
import { KIT_ISSUE_STATUSES } from '../kit-issue-rules'

export class KitIssueLineDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  tag_id!: number

  @ApiPropertyOptional({ description: 'pieces from this tag; default = what the kit still needs of its mark' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000)
  qty?: number
}

export class IssueKitDto {
  @ApiProperty({ description: 'ACTIVE bom_assembly id' }) @Type(() => Number) @IsInt() @Min(1)
  assembly_id!: number

  @ApiProperty({ enum: STAGES }) @IsIn(STAGES as unknown as string[])
  stage!: 'BU' | 'FIT'

  @ApiProperty({ minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(10_000)
  sets!: number

  @ApiPropertyOptional({ type: [KitIssueLineDto], description: 'scanned tags; omitted = FIFO by cut time' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @ValidateNested({ each: true }) @Type(() => KitIssueLineDto)
  lines?: KitIssueLineDto[]

  @ApiPropertyOptional({ description: 'FIT only: scanned BU pieces (exactly `sets`); omitted = oldest IN_STOCK first' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10_000) @Type(() => Number) @IsInt({ each: true }) @Min(1, { each: true })
  bu_piece_ids?: number[]

  @ApiPropertyOptional({ description: 'active location of kind BU_WIP (BU) / FIT_WIP (FIT); default BU/Line / FIT/WIP' })
  @IsOptional() @IsString() @MaxLength(40)
  to_location?: string
}

export class KitIssueListQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  project_id?: number

  @ApiPropertyOptional({ enum: STAGES }) @IsOptional() @IsIn(STAGES as unknown as string[])
  stage?: string

  @ApiPropertyOptional({ enum: KIT_ISSUE_STATUSES }) @IsOptional() @IsIn(KIT_ISSUE_STATUSES as unknown as string[])
  status?: string

  @ApiPropertyOptional({ description: 'only issues of this assembly (bom_assembly id → its zone + mark)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  assembly_id?: number
}

export class VoidKitIssueDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @IsString() @MinLength(3) @MaxLength(200)
  reason!: string
}
