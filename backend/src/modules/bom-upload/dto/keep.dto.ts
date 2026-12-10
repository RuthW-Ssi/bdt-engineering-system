import { ApiProperty } from '@nestjs/swagger'
import { ArrayMaxSize, IsArray, IsString, Length } from 'class-validator'

/** `keep` multipart field of an upload: the missing marks the review keeps (2026-12-10). */
export class KeepDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) @Length(1, 60, { each: true })
  assemblies: string[]

  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(5000) @IsString({ each: true }) @Length(1, 60, { each: true })
  parts: string[]
}
