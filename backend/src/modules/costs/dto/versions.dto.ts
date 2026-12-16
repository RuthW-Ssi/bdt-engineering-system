import { Type } from 'class-transformer'
import { IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

export class VersionsQueryDto {
  @ApiPropertyOptional({ description: 'Plate loss % allowed by the cost sheet (V3); default 8', example: 8 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(50)
  plan_loss?: number
}

export class FreezeV1Dto {
  @ApiPropertyOptional({ example: 'งบตาม cost sheet 2026-09-16' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string
}

export class UnfreezeV1Dto {
  @ApiProperty({ example: 'ลูกค้าเพิ่มขอบเขตงาน — ทำงบใหม่' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  note!: string
}
