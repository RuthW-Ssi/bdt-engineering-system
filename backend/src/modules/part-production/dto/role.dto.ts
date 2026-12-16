import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength, ValidateNested } from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { PART_ROLES, ROLE_SOURCES } from '../bu-role-suggest'

export class RolesQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  project_id!: number

  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  zone_id!: number
}

export class RoleItemDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60)
  assembly_mark!: string

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60)
  part_mark!: string

  @ApiProperty({ enum: PART_ROLES }) @IsIn(PART_ROLES as unknown as string[])
  role!: string

  @ApiPropertyOptional({ enum: ROLE_SOURCES, description: 'AUTO = accepted suggestion; default MANUAL' })
  @IsOptional() @IsIn(ROLE_SOURCES as unknown as string[])
  source?: string
}

export class PutRolesDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  project_id!: number

  @ApiProperty() @Type(() => Number) @IsInt() @Min(1)
  zone_id!: number

  @ApiPropertyOptional({ type: [RoleItemDto] })
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => RoleItemDto)
  items?: RoleItemDto[]

  @ApiPropertyOptional({ description: 'Also store every high-confidence suggestion of the zone whose assembly has no role yet (source AUTO)' })
  @IsOptional() @IsBoolean()
  accept_suggestions?: boolean
}
