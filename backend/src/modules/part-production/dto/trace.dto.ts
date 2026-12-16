import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { GATE_MODES } from '../kit-gate'

export class TraceHeatQueryDto {
  @ApiPropertyOptional({ description: 'plate heat number (case-insensitive exact match)' })
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60)
  heat_no?: string

  @ApiPropertyOptional({ description: 'production lot, used when heat_no is not given' })
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60)
  production_lot?: string
}

export class PutProjectSettingDto {
  @ApiProperty({ enum: GATE_MODES, description: 'WO release kit gate: OFF = no check, WARN = release + warning, BLOCK = 409 unless overridden' })
  @IsIn(GATE_MODES as unknown as string[])
  kit_gate_mode!: 'OFF' | 'WARN' | 'BLOCK'
}
