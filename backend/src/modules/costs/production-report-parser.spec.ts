import * as XLSX from 'xlsx'
import { normalizeProcess, parseProductionReport } from './production-report-parser'

function book(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const header = ['Item', 'Days/Weight', 'Project Name', 'Zone', 1, 2, 3, 'Total']

describe('parseProductionReport', () => {
  it('sums day columns per project / lot / process, skips the total column and rows without a project', () => {
    const buf = book({
      'Nov-2026': [
        [new Date(2026, 10, 1)],
        header,
        [1, 'Fit up & Weld (-)'],
        ['BIF', 'จำนวนชิ้น (Pcs.)', 'Celestica', 'Lot 1.1', 2, 3, 0, 5],
        ['BIF', 'น้ำหนัก (Kgs)', null, null, 100, 50, 0, 150],
        ['BIF', 'จำนวนชิ้น (Pcs.)', 'Celestica', 'Lot 1.1', 1, 0, 0, 1], // same lot again → added
        ['BIF', 'น้ำหนัก (Kgs)', null, null, 10, 0, 0, 10],
        ['BIF', 'จำนวนชิ้น (Pcs.)', null, null, 9, 9, 9, 27], // no project → skipped
        ['BIF', 'น้ำหนัก (Kgs)', null, null, 999, 999, 999, 2997],
        [2, 'Primer Painting (ยี)'],
        ['BIF', 'จำนวนชิ้น (Pcs.)', 'DONUT', 'NP Z2', 0, 4, 0, 4],
        ['BIF', 'น้ำหนัก (Kgs)', null, null, 0, 40, 0, 40],
        ['BIF', 'จำนวนชิ้น (Pcs.)', 'DONUT', 'empty', 0, 0, 0, 0],
        ['BIF', 'น้ำหนัก (Kgs)', null, null, 0, 0, 0, 0], // all zero → dropped
      ],
      Notes: [['free text']],
    })
    const { rows, warnings } = parseProductionReport(buf)
    expect(rows).toEqual([
      { period: '2026-11', project_name: 'Celestica', lot: 'Lot 1.1', process: 'Fit up & Weld', pcs: 6, kg: 160 },
      { period: '2026-11', project_name: 'DONUT', lot: 'NP Z2', process: 'Primer Painting', pcs: 4, kg: 40 },
    ])
    expect(warnings).toEqual([expect.stringContaining('Notes')])
  })

  it('takes the month from the sheet name when A1 is not a date', () => {
    const buf = book({ 'Feb-2026': [['x'], header, [1, 'CNC PIPE'], ['BIF', 'จำนวนชิ้น (Pcs.)', 'P', '', 1, 0, 0], ['BIF', 'น้ำหนัก (Kgs)', null, null, 5, 0, 0]] })
    expect(parseProductionReport(buf).rows[0].period).toBe('2026-02')
  })

  it('normalizes process names but keeps sizes in brackets', () => {
    expect(normalizeProcess('งานตัด CNC #2 (6 m)  2เครื่อง/ น้ำหนัก (ประชา)')).toBe('งานตัด CNC #2 (6 m) 2เครื่อง/ น้ำหนัก')
    expect(normalizeProcess('Fit up & Weld (-)')).toBe('Fit up & Weld')
  })
})
