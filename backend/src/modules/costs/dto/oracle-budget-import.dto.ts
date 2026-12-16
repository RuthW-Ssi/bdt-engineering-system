import { IsNotEmpty, IsString, MaxLength } from 'class-validator'
import { ApiProperty } from '@nestjs/swagger'

export class OracleBudgetImportDto {
  @ApiProperty({ example: '0X225', description: 'Project the Oracle budget-control file belongs to' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  project_code!: string
}
