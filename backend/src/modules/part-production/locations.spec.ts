import { readFileSync } from 'fs'
import { join } from 'path'
import { DEFAULT_LOCATION, LOCATION, LOCATION_KINDS, isLocationKind } from './locations'
import { LOCATION as CO_LOCATION } from './co-rules'
import { DEFAULT_PLATE_LOCATION } from './plate-import-parser'

const MIGRATION = join(__dirname, '../../../prisma/migrations/20261218100000_part_production_p2/migration.sql')

describe('locations', () => {
  it('P1 strings are unchanged', () => {
    expect(CO_LOCATION.WAREHOUSE).toBe('WH/Plate')
    expect(CO_LOCATION.STAGING).toBe('PP/Staging')
    expect(DEFAULT_PLATE_LOCATION).toBe(LOCATION.WAREHOUSE)
  })

  it('one default per kind', () => {
    expect(Object.keys(DEFAULT_LOCATION).sort()).toEqual([...LOCATION_KINDS].sort())
    expect(new Set(Object.values(DEFAULT_LOCATION)).size).toBe(LOCATION_KINDS.length)
    expect(isLocationKind('KIT')).toBe(true)
    expect(isLocationKind('SHELF')).toBe(false)
  })

  it('the migration seeds exactly these codes as the default of their kind', () => {
    const sql = readFileSync(MIGRATION, 'utf8')
    for (const [kind, code] of Object.entries(DEFAULT_LOCATION)) {
      expect(sql).toMatch(new RegExp(`\\('${code.replace('/', '\\/')}',\\s*'[^']+',\\s*'${kind}',\\s*true\\)`))
    }
    expect(sql).toContain(`CHECK ("kind" IN (${LOCATION_KINDS.map(k => `'${k}'`).join(', ')}))`)
  })
})
