import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import { ArrayMaxSize, IsArray, IsInt, IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min, ValidateNested } from 'class-validator'

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

/** One part entered by hand in the upload dialog (2026-12-10). The slot is set by the server. */
export class ManualPartDto {
  @ApiProperty() @IsString() @Length(1, 60)
  part_mark: string

  @ApiProperty() @Transform(trim) @IsString() @Length(1, 60)
  profile: string

  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(20)
  grade?: string

  /** Whether it must be sent is manual-parts.ts MANUAL_LENGTH_REQUIRED (needs the NC files, so the service checks it). */
  @ApiPropertyOptional() @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 }) @Min(0.01) @Max(99999999.99)
  length_mm?: number

  @ApiProperty({ description: 'kg per piece' }) @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 }) @Min(0.001) @Max(999999999.999)
  weight_kg: number

  @ApiProperty({ description: 'total pieces' }) @IsInt() @Min(1) @Max(1000000)
  qty: number

  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200)
  description?: string
}

/** `manual_parts` multipart field of preview + upload. */
export class ManualPartsDto {
  @ApiProperty({ type: [ManualPartDto] }) @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => ManualPartDto)
  rows: ManualPartDto[]
}
