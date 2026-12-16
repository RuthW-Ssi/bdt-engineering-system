import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { BU_STATUSES } from '../kit-issue-rules'

export class BuPieceListQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  project_id?: number

  @ApiPropertyOptional({ enum: BU_STATUSES }) @IsOptional() @IsIn(BU_STATUSES as unknown as string[])
  status?: string
}

export class BuDoneDto {
  @ApiPropertyOptional({ description: 'active BU_STOCK location; default BU/Stock' })
  @IsOptional() @IsString() @MaxLength(40)
  location?: string
}

export class BuScrapDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @IsString() @MinLength(3) @MaxLength(200)
  reason!: string
}

export class BoardQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  project_id!: number
}
