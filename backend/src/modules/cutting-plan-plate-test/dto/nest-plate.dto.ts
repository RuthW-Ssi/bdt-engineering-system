import { Type } from 'class-transformer'
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

// CP-Plate-Test nesting (CPP-ST-004): one grade + thickness group per request. These caps guard the input, they are not
// factory values; the frontend (plate-setup.ts) uses the same numbers.
export const PLATE_NEST_MAX = {
  thicknessMm: 200,
  spacingMm: 200,
  marginMm: 500,
  kerfMm: 20,
  stockWidthMm: 5000,
  stockLengthMm: 20000,
  stockSizes: 6,
  suggestedSizes: 12, // CPP-ST-059: sizes a too-big mark may be added on; apart from the 6 checked sizes
  parts: 500,
  qty: 10000, // per mark (CPP-D-49 a, Tao 2026-12-02; scale test of 10,000 pcs run first, CPP-ST-036)
  pieces: 10000, // per group, checked in the service (CPP-D-49 a)
  points: 500,
  coord: 1e6,
} as const

// CPP-ST-032: what the plan aims for. Wire values are code ids; the screen names are 'Most parts' / 'Most parts + remnants' /
// 'Experimental' (mode 3, Tao 2026-12-11: a try-out mode, plate-experimental.ts).
export const PLATE_NEST_MODES = ['most-parts', 'parts-offcut', 'experimental'] as const
export type PlateNestMode = (typeof PLATE_NEST_MODES)[number]

export class PlateNestStockDto {
  @ApiProperty() @IsNumber() @Min(1) @Max(PLATE_NEST_MAX.stockWidthMm) widthMm!: number
  @ApiProperty() @IsNumber() @Min(1) @Max(PLATE_NEST_MAX.stockLengthMm) lengthMm!: number
  // CPP-ST-039 (CPP-D-48 a): this size's own edge margin; absent = the page marginMm. No default initialiser on purpose.
  @ApiPropertyOptional({ description: 'edge margin of this size only, before the kerf; absent = marginMm of the request' }) @IsOptional() @IsNumber() @Min(0) @Max(PLATE_NEST_MAX.marginMm) marginMm?: number
}

// CPP-ST-057 (CPP-D-112 a): a register remnant picked for this group. Sent apart from `stock`, so it never counts toward the 6 sizes (CPP-D-61).
// The nest trusts the sent size and count; it does not read the register and reserves nothing.
export const REMNANT_STOCK_MAX = 20
export class PlateNestRegisterRemnantDto {
  @ApiProperty() @IsInt() @Min(1) id!: number
  @ApiProperty() @IsString() @MaxLength(60) offcutNo!: string
  @ApiProperty() @IsNumber() @Min(1) @Max(PLATE_NEST_MAX.stockWidthMm) widthMm!: number
  @ApiProperty() @IsNumber() @Min(1) @Max(PLATE_NEST_MAX.stockLengthMm) lengthMm!: number
  @ApiProperty({ description: 'how many of this remnant the nest may use' }) @IsInt() @Min(1) @Max(50) count!: number
}

export class PlateNestPointDto {
  @ApiProperty() @IsNumber() @Min(-PLATE_NEST_MAX.coord) @Max(PLATE_NEST_MAX.coord) x!: number
  @ApiProperty() @IsNumber() @Min(-PLATE_NEST_MAX.coord) @Max(PLATE_NEST_MAX.coord) y!: number
  @ApiProperty({ description: 'non-zero: the segment that starts here is an arc of radius |r| (NC1 convention)' }) @IsNumber() @Min(-PLATE_NEST_MAX.coord) @Max(PLATE_NEST_MAX.coord) r!: number
}

export class PlateNestPartDto {
  @ApiProperty() @IsString() @MaxLength(120) mark!: string
  @ApiProperty() @IsInt() @Min(1) @Max(PLATE_NEST_MAX.qty) qty!: number
  // > 0 and <= the outline box are checked in the service, so a part with no area left gets a readable message
  @ApiProperty({ description: 'per piece, outline less cut-outs and holes (parse result netAreaM2)' }) @IsNumber() netAreaM2!: number
  @ApiProperty({ type: [PlateNestPointDto] }) @IsArray() @ArrayMinSize(3) @ArrayMaxSize(PLATE_NEST_MAX.points) @ValidateNested({ each: true }) @Type(() => PlateNestPointDto) outer!: PlateNestPointDto[]
}

// CPP-ST-033: the remnant rule, sent with every nest request. Caps as plate-setup.ts CAPS (remnantGap, remnantSide, remnantSlant);
// the two minimum sides must be more than 0, as the page checks them.
export const REMNANT_MAX = { gapMm: 500, sideMm: 20000, slantMm: 1000, areaM2: 100 } as const
export class PlateNestRemnantDto {
  @ApiProperty() @IsNumber() @Min(0) @Max(REMNANT_MAX.gapMm) gapMm!: number
  @ApiProperty() @IsNumber() @IsPositive() @Max(REMNANT_MAX.sideMm) minShortMm!: number
  @ApiProperty() @IsNumber() @IsPositive() @Max(REMNANT_MAX.sideMm) minLongMm!: number
  @ApiProperty() @IsNumber() @Min(0) @Max(REMNANT_MAX.slantMm) slantMm!: number
  // CPP-ST-058 (CPP-D-108): smallest area of a remnant, m². Absent = 0.4. No default initialiser, same reason as mode.
  @ApiPropertyOptional({ description: 'smallest remnant area in m²; absent = 0.4' }) @IsOptional() @IsNumber() @Min(0) @Max(REMNANT_MAX.areaM2) minAreaM2?: number
}

export class PlateNestDto {
  // no default initialiser on purpose: it would put `mode` on every instance and into { ...dto }
  @ApiPropertyOptional({ enum: PLATE_NEST_MODES, description: 'absent = most-parts' }) @IsOptional() @IsIn([...PLATE_NEST_MODES]) mode?: PlateNestMode
  // no default initialiser, same reason. Absent: no `leftover` in the reply (and mode parts-offcut is refused).
  @ApiPropertyOptional({ type: PlateNestRemnantDto, description: 'remnant rule; when sent, each plate row carries its leftover' }) @IsOptional() @ValidateNested() @Type(() => PlateNestRemnantDto) remnant?: PlateNestRemnantDto
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(40) grade?: string | null
  @ApiProperty() @IsNumber() @IsPositive() @Max(PLATE_NEST_MAX.thicknessMm) thicknessMm!: number
  @ApiProperty({ description: 'smallest gap between two parts, on top of the kerf' }) @IsNumber() @Min(0) @Max(PLATE_NEST_MAX.spacingMm) spacingMm!: number
  @ApiProperty({ description: 'smallest gap between a part and the plate edge, before the kerf' }) @IsNumber() @Min(0) @Max(PLATE_NEST_MAX.marginMm) marginMm!: number
  @ApiProperty({ description: 'added between parts and at the plate edge (CPP-D-19 b)' }) @IsNumber() @Min(0) @Max(PLATE_NEST_MAX.kerfMm) kerfMm!: number
  @ApiProperty({ type: [PlateNestStockDto], description: 'the checked stock sizes of the group' }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(PLATE_NEST_MAX.stockSizes) @ValidateNested({ each: true }) @Type(() => PlateNestStockDto) stock!: PlateNestStockDto[]
  // CPP-ST-059 (CPP-D-110, D-117 a): suggested stock + sizes used before, sent by the page; never counted in stockSizes. Per-size marginMm is ignored.
  @ApiPropertyOptional({ type: [PlateNestStockDto], description: 'sizes a mark that fits no checked size may be added on (the smallest that fits); not checked sizes' }) @IsOptional() @IsArray() @ArrayMaxSize(PLATE_NEST_MAX.suggestedSizes) @ValidateNested({ each: true }) @Type(() => PlateNestStockDto) suggestedStock?: PlateNestStockDto[]
  // CPP-ST-057: no default initialiser (reply sha); absent = the code before this story
  @ApiPropertyOptional({ type: [PlateNestRegisterRemnantDto], description: 'remnants picked from the register; used before any stock plate' }) @IsOptional() @IsArray() @ArrayMaxSize(REMNANT_STOCK_MAX) @ValidateNested({ each: true }) @Type(() => PlateNestRegisterRemnantDto) remnantStock?: PlateNestRegisterRemnantDto[]
  @ApiProperty({ type: [PlateNestPartDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(PLATE_NEST_MAX.parts) @ValidateNested({ each: true }) @Type(() => PlateNestPartDto) parts!: PlateNestPartDto[]
}
