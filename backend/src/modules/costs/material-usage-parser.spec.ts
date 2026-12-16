import * as XLSX from 'xlsx'
import { lotFromName, parseMaterialUsage, periodFromName, projectFromName } from './material-usage-parser'

function book(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const header = ['Item', 'Quality', 'Thickness', 'Width', 'Length', 'Weight', 'Cutting plan', 'NC File', 'Plate ID', 'Net', 'Gross', 'Scrap', 'Total Length Offcut (M)', 'Loss', 'Offcut', 'Location']
const today = new Date(2026, 11, 16)

describe('material usage file name', () => {
  it('reads project, lot and month from messy real names', () => {
    expect(projectFromName('Material usage of 0 X224 Celestica phase 3 - connection FL4 BIF - 19 Oct 2026.xlsm')).toBe('0X224')
    expect(projectFromName('Material usage of 0x225 donut factory add plate fly brace - 28 Oct 2026.xlsm')).toBe('0X225')
    expect(lotFromName('… BOX_BUH8 _ BUH8A LOT1.1 - 6  Nov 2026.xlsm')).toBe('Lot 1.1')
    expect(lotFromName('… connection FL5 Lot 1.2 - 5 Nov 2026.xlsm')).toBe('Lot 1.2')
    expect(lotFromName('… plate FL5 - 22 Oct 2026.xlsm')).toBeNull()
    expect(lotFromName('… Cat walk plate zone 3 Lot 2 - 19 Oct 2026.xlsm')).toBe('Zone 3 · Lot 2')
    expect(lotFromName('… Insert plate zone 1-3 - BIF 16 Sep 2026.xlsm')).toBe('Zone 1-3')
    expect(lotFromName('… NP zone1 - 21 sep 2026.xlsm')).toBe('Zone 1')
    expect(lotFromName('… -NP add plate zone 1 - 1 Oct 2026.xlsm')).toBe('Zone 1')
    expect(periodFromName('… FL5 - 22 Oct 2026.xlsm', today)).toBe('2026-10')
    expect(periodFromName('… FL6 Lot 1.2 - 5 Nob 2026.xlsm', today)).toBe('2026-11')
    expect(periodFromName('… FL2 Lot1.2 - 28 Oct.xlsm', today)).toBe('2026-10')
    expect(periodFromName('… zone 3 add - 2 October.xlsm', today)).toBe('2026-10')
    expect(periodFromName('… - 2 Dec.xlsm', new Date(2027, 0, 5))).toBe('2026-12') // no year, read in January
    expect(periodFromName('… merge PL12 mm 11799 and 11800 is 11822.xlsm', today)).toBeNull()
  })
})

describe('parseMaterialUsage', () => {
  it('reads DataTable only, skips blank rows, keeps plate / gross / net / scrap / loss', () => {
    const buf = book({
      SetParameter: [['Server', 'secret-host'], ['Password', 'do-not-store']],
      DataTable: [
        header,
        [1, 'SM520', 12, 1500, 6000, 847.8, '224-F2-12-1', '00011815.cld', 13961, 328.14, 382.37, 54.23, 70.9, 40.07, 465, null],
        [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        [2, 'SM520', 25, 300, 1200, 70.65, '224-F2-25-1', '00011821.cld', 13967, 61.13, 70.65, 9.52, 4.5, 5.3, 'N/A', null],
      ],
    })
    const { rows, warnings } = parseMaterialUsage('Material usage of 0X224 Celestica phase 3 - connection FL2 Lot 1.2 - 28 Oct 2026.xlsm', buf, today)
    expect(warnings).toEqual([])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      project_code: '0X224', lot: 'Lot 1.2', period: '2026-10', label: '0X224 Celestica phase 3 - connection FL2 Lot 1.2 - 28 Oct 2026',
      cutting_plan: '224-F2-12-1', plate_id: '13961', quality: 'SM520', thickness_mm: 12,
      plate_kg: 847.8, gross_kg: 382.37, net_kg: 328.14, scrap_kg: 54.23, loss_kg: 40.07, offcut_m: 70.9,
    })
    expect(JSON.stringify(rows)).not.toContain('do-not-store')
  })

  it('takes the nesting "Plate ID", not the stock "plate ID", in the newer layout', () => {
    const buf = book({ DataTable: [
      ['Item', 'Delivery', 'plate ID', 'Quality', 'Thickness', 'Width', 'Length', 'Weight', 'Cutting plan', 'NC File', 'Plate ID', 'Net', 'Gross', 'Scrap', 'Total Length Offcut (M)'],
      [9, null, 'offcut', 'SM520', 20, 800, 600, 75.36, '225-P2-20-1', '00011930.cld', 14057, 61.13, 75.36, 14.23, 5.1],
    ] })
    const [row] = parseMaterialUsage('Material usage of 0X225 Donut factory Platform zone2 NP - 5 Nov 2026.xlsm', buf, today).rows
    expect(row).toMatchObject({ plate_id: '14057', source_ref: 'offcut', quality: 'SM520', thickness_mm: 20, gross_kg: 75.36, loss_kg: 0, lot: 'Zone 2' })
  })

  it('falls back to the cutting plan prefix for the project and warns on a missing sheet', () => {
    const buf = book({ DataTable: [header, [1, 'SS400', 9, 1500, 6000, 600, '225-Z2-9-1', 'x.cld', 1, 400, 500, 100, 0, 10, 'N/A', null]] })
    expect(parseMaterialUsage('Material usage - merged plate.xlsm', buf, today).rows[0].project_code).toBe('0X225')
    const none = parseMaterialUsage('x.xlsm', book({ Sheet1: [['a']] }), today)
    expect(none.rows).toEqual([])
    expect(none.warnings[0]).toContain('DataTable')
  })
})
