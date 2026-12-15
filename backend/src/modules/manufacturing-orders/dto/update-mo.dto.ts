import { Type } from 'class-transformer'
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsPositive,
  ValidateNested,
} from 'class-validator'
import { MoAssemblyLineInputDto } from './create-mo.dto'

/**
 * Edit a DRAFT MO only (service returns 409 otherwise). Every field optional.
 * Routing and plan only — `shop_type` / `assembly_lines` are accepted but
 * ignored since 2026-11-26 (lines and type follow the zone's BOM).
 */
export class UpdateMoDto {
  // ignored (2026-11-26) — the type follows the BOM
  @IsOptional()
  @IsIn(['FULL_SHOP', 'PRE_SHOP'])
  shop_type?: 'FULL_SHOP' | 'PRE_SHOP'

  @IsOptional()
  @IsInt()
  @IsPositive()
  routing_template_id?: number

  @IsOptional()
  @IsISO8601()
  plan_start?: string

  @IsOptional()
  @IsISO8601()
  plan_finish?: string

  // actual_start/actual_finish removed (2026-10-01): set only via Complete
  // (PATCH /mo/:id/status) or PATCH /mo/:id/actual-dates once DONE.

  // ignored (2026-11-26) — the lines follow the BOM
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => MoAssemblyLineInputDto)
  assembly_lines?: MoAssemblyLineInputDto[]
}
