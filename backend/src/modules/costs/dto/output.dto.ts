import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

export class CreateAliasDto {
  @ApiProperty({ example: 'Celestica', description: 'Name as written in the plant / accounting file' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  alias!: string

  @ApiProperty({ example: '0X224' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  project_code!: string
}

export class ProjectCostQueryDto {
  @ApiPropertyOptional({ description: 'Process name (part) whose kg counts as produced; default "fit up"', example: 'fit up' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  basis?: string
}
