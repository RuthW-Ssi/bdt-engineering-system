import { IsIn } from 'class-validator'
import { ApiProperty } from '@nestjs/swagger'
import { COST_KINDS, CostKind } from '../cost-rollup'

export class UploadCostImportDto {
  @ApiProperty({ enum: COST_KINDS })
  @IsIn(COST_KINDS as unknown as string[])
  kind!: CostKind
}
