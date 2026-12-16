import { IsOptional, Matches } from 'class-validator'
import { ApiPropertyOptional } from '@nestjs/swagger'

export class DashboardMonthQueryDto {
  @ApiPropertyOptional({ description: 'Month YYYY-MM; default (or unknown month) = latest month with data', example: '2026-11' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month ต้องเป็นรูปแบบ YYYY-MM' })
  month?: string
}

export class PlantQueryDto extends DashboardMonthQueryDto {
  @ApiPropertyOptional({ description: 'Oracle cost center (default 811 = Bangpakong plant)', example: '811' })
  @IsOptional()
  @Matches(/^\d{3,6}$/, { message: 'cost_center ต้องเป็นตัวเลข 3–6 หลัก' })
  cost_center?: string = '811'
}
