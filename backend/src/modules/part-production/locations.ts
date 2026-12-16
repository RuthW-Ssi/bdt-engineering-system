// Part Production locations (P2): the one place the location codes and kinds live. The codes are seeded by migration
// 20261218100000_part_production_p2 (each the default of its kind); WH/Plate and PP/Staging are the strings P1 wrote.
// Plan: part-production/p2-dev-plan.md §2 pp_location.

export const LOCATION_KIND = {
  PLATE_WH: 'PLATE_WH',
  PLATE_STAGING: 'PLATE_STAGING',
  PART_WIP: 'PART_WIP',
  KIT: 'KIT',
  BU_WIP: 'BU_WIP',
  BU_STOCK: 'BU_STOCK',
  FIT_WIP: 'FIT_WIP',
} as const
export type LocationKind = (typeof LOCATION_KIND)[keyof typeof LOCATION_KIND]
export const LOCATION_KINDS: LocationKind[] = Object.values(LOCATION_KIND)

/** Seeded default location code of each kind. WAREHOUSE / STAGING keep P1's key names (co-rules re-exports this). */
export const LOCATION = {
  WAREHOUSE: 'WH/Plate',
  STAGING: 'PP/Staging',
  PART_WIP: 'PP/Part-WIP',
  KIT: 'KIT/Area',
  BU_LINE: 'BU/Line',
  BU_STOCK: 'BU/Stock',
  FIT_WIP: 'FIT/WIP',
} as const
export type LocationCode = (typeof LOCATION)[keyof typeof LOCATION]

export const DEFAULT_LOCATION: Record<LocationKind, LocationCode> = {
  PLATE_WH: LOCATION.WAREHOUSE,
  PLATE_STAGING: LOCATION.STAGING,
  PART_WIP: LOCATION.PART_WIP,
  KIT: LOCATION.KIT,
  BU_WIP: LOCATION.BU_LINE,
  BU_STOCK: LOCATION.BU_STOCK,
  FIT_WIP: LOCATION.FIT_WIP,
}

export const isLocationKind = (v: unknown): v is LocationKind => typeof v === 'string' && (LOCATION_KINDS as string[]).includes(v)
