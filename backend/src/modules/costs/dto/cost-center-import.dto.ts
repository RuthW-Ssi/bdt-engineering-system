import { IsString, Matches } from 'class-validator'
import { ApiProperty } from '@nestjs/swagger'

export class CostCenterImportDto {
  @ApiProperty({ example: '811', description: 'Oracle cost center the export belongs to (811 = Bangpakong plant)' })
  @IsString()
  @Matches(/^\d{3,6}$/, { message: 'cost_center ต้องเป็นตัวเลข 3–6 หลัก' })
  cost_center!: string
}
