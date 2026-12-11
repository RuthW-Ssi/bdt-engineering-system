import * as fs from 'fs'
import * as path from 'path'
import * as XLSX from 'xlsx'
import * as zlib from 'zlib'
import { parsePartList, PartListError } from './part-list'

// Real Tekla part list, 0X222 Driving Bangna NP zone 3 (17 Jun 2026). Its sheets repeat the same parts
// (full list, raw report, one sheet per size) and a pivot "Sum of No." sheet holds the totals.
const XLS = fs.readFileSync(path.join(__dirname, '__fixtures__', 'part-list-0x222-np-zone3.xls'))

describe('parsePartList', () => {
  it('reads one size per profile + grade, counted once, matching the pivot sheet', () => {
    const r = parsePartList(XLS)
    expect(r.sizes.map(s => [s.profile, s.grade, s.parts.reduce((n, p) => n + p.count, 0)])).toEqual([
      ['PIPE 101.6X2.4', 'HSS550', 176],
      ['PIPE 101.6X2.6', 'HSS550', 405],
      ['PIPE 113.5X2.4', 'HSS550', 541],
      ['PIPE 139.8X3.2', 'HSS550', 12],
      ['PIPE 165.2X4.5', 'SS500', 12],
      ['PIPE 60.5X2.4', 'HSS550', 432],
    ])
    expect(r.pieces).toBe(1578)
    expect(r.warnings).toEqual([])
  })

  it('keeps marks and lengths as written', () => {
    const p101 = parsePartList(XLS).sizes.find(s => s.profile === 'PIPE 101.6X2.4')!
    expect(p101.parts).toContainEqual({ mark: 'DBN-A3-m42', lengthMm: 9289.04, count: 8 })
    expect(p101.parts).toContainEqual({ mark: 'DBN-A3-m44', lengthMm: 500, count: 64 })
  })

  it('each size carries its kg per metre from the Weight per piece column', () => {
    const p101 = parsePartList(XLS).sizes.find(s => s.profile === 'PIPE 101.6X2.4')!
    expect(p101.kgPerM).toBeGreaterThan(5.8)
    expect(p101.kgPerM).toBeLessThan(5.95)
    expect(parsePartList(mixed()).sizes.every(s => s.kgPerM === null)).toBe(true) // no Weight column
  })

  it('a pivot total that disagrees with the rows is a warning', () => {
    const wb = XLSX.read(XLS, { type: 'buffer' })
    const pivot = wb.Sheets[wb.SheetNames[0]]
    pivot['C5'] = { t: 'n', v: 177 }
    const r = parsePartList(XLSX.write(wb, { type: 'buffer', bookType: 'xls' }))
    expect(r.warnings).toEqual(['PIPE 101.6X2.4: the summary sheet says 177 pcs, the part rows add up to 176'])
  })

  it('a file without Mark / Profile / No. / Length columns is refused', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a', 'b'], [1, 2]]), 'S')
    expect(() => parsePartList(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))).toThrow(PartListError)
    expect(() => parsePartList(Buffer.from('not a spreadsheet'))).toThrow(PartListError)
  })

  // 2026-11-26 (L / BOX): a part list goes through the same profile families as the BOM — one spelling per size
  // ("L50X50X5" → "L 50X50X5", "RHS…" → "BOX …"), plates and bought items left out, shapes not laid out yet named
  const mixed = (pivot?: [string, number][]) => {
    const wb = XLSX.utils.book_new()
    if (pivot) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Sum of  No.'], ['Profile', 'Grade', 'Total'], ...pivot.map(([p, n]) => [p, 'SS400', n])]), 'Sum')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Mark', 'Profile', 'No.', 'Grade', 'Length (mm)'],
      ['ESB-FB1', 'L50X50X5', 8, 'SS400', 995],
      ['ESB-FB2', 'L 50x50x5', 4, 'SS400', 640],
      ['ESB-m4', 'RHS100X50X2.3', 4, 'SS400', 2984],
      ['ESB-m2', 'SHS150X150X4.5', 4, 'SS400', 5819],
      ['ESB-P1', 'PL10', 20, 'SS400', 300],
      ['ESB-C1', 'COUPLING 1"THREAD R.', 6, 'SS400', 150],
      ['ESB-H1', 'I150X75X5.5X9.5', 2, 'SS400', 6000],
      ['ESB-X1', 'LC100X50X20X2.3', 3, 'SS400', 2000],
      ['DBN-m60', 'PIPE 60.5X2.4', 10, 'HSS550', 969.05],
    ]), 'Parts')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  }

  it('names sizes as the BOM does and lays out only the 1D shapes switched on', () => {
    const r = parsePartList(mixed())
    expect(r.sizes.map(s => [s.profile, s.grade, s.parts.reduce((n, p) => n + p.count, 0)])).toEqual([
      ['BOX 100X50X2.3', 'SS400', 4],
      ['BOX 150X150X4.5', 'SS400', 4],
      ['L 50X50X5', 'SS400', 12],
      ['PIPE 60.5X2.4', 'HSS550', 10],
    ])
    expect(r.pieces).toBe(30)
    expect(r.warnings).toEqual(['Unknown profile, not laid out: LC100X50X20X2.3 (1 mark, 3 pcs)', 'Not laid out yet: I (1 mark, 2 pcs)'])
  })

  it('the pivot is checked under the same names, plates and later shapes left out of the check', () => {
    expect(parsePartList(mixed([['L50X50X5', 12], ['RHS100X50X2.3', 4], ['SHS150X150X4.5', 4], ['PL10', 20], ['I150X75X5.5X9.5', 2], ['PIPE 60.5X2.4', 10]])).warnings)
      .toEqual(['Unknown profile, not laid out: LC100X50X20X2.3 (1 mark, 3 pcs)', 'Not laid out yet: I (1 mark, 2 pcs)'])
    expect(parsePartList(mixed([['L50X50X5', 13]])).warnings).toContain('L 50X50X5: the summary sheet says 13 pcs, the part rows add up to 12')
  })

  it('a part list with nothing to lay out (plates only) is refused, saying why', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Mark', 'Profile', 'No.', 'Grade', 'Length (mm)'], ['P1', 'PL10', 4, 'SS400', 300], ['H1', 'I150X75X5.5X9.5', 2, 'SS400', 6000]]), 'Parts')
    expect(() => parsePartList(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))).toThrow('No pipe, rod, box, L, C or H pieces in this part list (not laid out yet: I (1 mark, 2 pcs))')
  })

  it('a sleeve pipe joins its pipe size and keeps a sleeve flag on its part', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Mark', 'Profile', 'No.', 'Grade', 'Length (mm)'], ['TC-m1', 'PIPE139.8X5', 6, 'HSS550', 8000], ['TC-m7', 'PIPE 139.8X5 SL', 12, 'HSS550', 400]]), 'Parts')
    const r = parsePartList(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
    expect(r.sizes.map(s => [s.profile, s.parts])).toEqual([['PIPE 139.8X5', [{ mark: 'TC-m1', lengthMm: 8000, count: 6 }, { mark: 'TC-m7', lengthMm: 400, count: 12, sleeve: true }]]])
    expect(r.warnings).toEqual(['PIPE 139.8X5: sleeve pipes (SL) laid out with it: 1 mark (12 pcs)'])
  })
})

// A file can declare a sheet of A1:XFD1048576 in a few KB. The reader must not walk that range (8-60 s, or ~1.9 GB of memory).
// XLSX.write with such a range hangs, so the file is written small and its declared range is patched in place (same byte length).
// the wall-clock bounds below are a generous 30 s (busy machines), so the tests get 60 s
jest.setTimeout(60_000)

describe('a file that declares a huge sheet range', () => {
  const ROWS = [['Part List'], ['Mark', 'Profile', 'No.', 'Grade', 'Length (mm)'], ['A-1', 'PIPE 100X5', 2, 'SS400', 500], ['A-2', 'PIPE 100X5', 3, 'SS400', 800]]
  const small = (bookType: 'xlsx' | 'biff8') => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ROWS), 'S')
    return XLSX.write(wb, { type: 'buffer', bookType, compression: false }) as Buffer
  }
  const patch = (buf: Buffer, from: Buffer | string, to: Buffer | string) => {
    const i = buf.indexOf(from)
    expect(i).toBeGreaterThan(-1)
    Buffer.from(to).copy(buf, i)
    return buf
  }
  const check = (buf: Buffer) => {
    const t0 = Date.now()
    const r = parsePartList(buf)
    expect(Date.now() - t0).toBeLessThan(30_000) // generous: the bug was a hang or out of memory, not a few seconds under load
    expect(r.pieces).toBe(5)
    expect(r.sizes[0].parts.map(p => p.mark)).toEqual(['A-1', 'A-2'])
  }

  it('.xlsx: <dimension ref="A1:XFD1048576"/>', () => {
    const buf = small('xlsx')
    const old = '<dimension ref="A1:E4"/><sheetViews><sheetView workbookViewId="0"/></sheetViews>'
    const dim = '<dimension ref="A1:XFD1048576"/>'
    check(patch(buf, old, dim + ' '.repeat(old.length - dim.length)))
  })
  it('.xls: BIFF8 DIMENSIONS 1048576 rows x 16384 columns', () => {
    const buf = small('biff8')
    const rec = Buffer.from([0, 2, 14, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 5, 0]) // DIMENSIONS: rows 0-4, columns 0-5
    const big = Buffer.from(rec)
    big.writeUInt32LE(1048576, 8); big.writeUInt16LE(16384, 14)
    check(patch(buf, rec, big))
  })
})

// The rows are built from the cells the file holds, never from the sheet's range. Each file here is written small with a filler
// row 4, then that row is overwritten in place (same byte length) with a far cell, a merged range or a row past the limit.
describe('stray far cells, merged ranges, several sheets, too many rows', () => {
  const HEAD = ['Mark', 'Profile', 'No.', 'Grade', 'Length (mm)', 'Weight (kg)', 'Remark'] // A..G, like a Tekla Part List
  const FILL = 'x'.repeat(200)
  const NUM = 12345.678 // the .xls filler cell (a NUMBER record), so its row and column can be patched
  const sheet = (fill: unknown) => XLSX.utils.aoa_to_sheet([HEAD, ['A-1', 'PIPE 100X5', 2, 'SS400', 500, 6, 'a'], ['A-2', 'PIPE 100X5', 3, 'SS400', 800, 9.6, 'b'], [fill]])
  const book = (bookType: 'xlsx' | 'biff8', sheets = 1) => {
    const wb = XLSX.utils.book_new()
    for (let i = 0; i < sheets; i++) XLSX.utils.book_append_sheet(wb, sheet(bookType === 'xlsx' ? FILL : NUM), `S${i + 1}`)
    return XLSX.write(wb, { type: 'buffer', bookType, compression: false }) as Buffer
  }
  // xlsx: replace the next filler row (and, with tail, the </sheetData> after it) by xml, padded with spaces
  const fillRow = `<row r="4"><c r="A4" t="str"><v>${FILL}</v></c></row>`
  const xlsxPatch = (buf: Buffer, xml: string, tail = false) => {
    const from = fillRow + (tail ? '</sheetData>' : '')
    const i = buf.indexOf(from)
    expect(i).toBeGreaterThan(-1)
    expect(xml.length).toBeLessThanOrEqual(from.length)
    Buffer.from(xml.padEnd(from.length, ' ')).copy(buf, i)
    return buf
  }
  // xlsx: set the next sheet's declared range to ref, as Excel writes it for a far cell (the old reader filled that range)
  const dimension = (buf: Buffer, ref: string) => {
    const from = '<dimension ref="A1:G4"/><sheetViews><sheetView workbookViewId="0"/></sheetViews>'
    const i = buf.indexOf(from)
    expect(i).toBeGreaterThan(-1)
    Buffer.from(`<dimension ref="${ref}"/>`.padEnd(from.length, ' ')).copy(buf, i)
    return buf
  }
  // .xls: move the filler NUMBER cell to row r, column c (0-based)
  const xlsMove = (buf: Buffer, r: number, c: number) => {
    const f = Buffer.alloc(8); f.writeDoubleLE(NUM)
    const i = buf.indexOf(f)
    expect(i).toBeGreaterThan(-1)
    buf.writeUInt16LE(r, i - 6); buf.writeUInt16LE(c, i - 4)
    return buf
  }
  const fast = (buf: Buffer) => {
    const t0 = Date.now()
    const r = parsePartList(buf)
    expect(Date.now() - t0).toBeLessThan(30_000) // generous, see check() above
    return r
  }
  const onlyRealRows = (buf: Buffer) => {
    const r = fast(buf)
    expect(r.pieces).toBe(5)
    expect(r.sizes).toHaveLength(1)
    expect(r.sizes[0].parts).toEqual([{ mark: 'A-1', lengthMm: 500, count: 2 }, { mark: 'A-2', lengthMm: 800, count: 3 }])
    expect(r.sizes[0].kgPerM).toBe(12) // the weight column still reads
  }

  it('.xlsx: A1..G3 plus one real cell at XFD20000 reads the real rows only', () => {
    onlyRealRows(dimension(xlsxPatch(book('xlsx'), '<row r="20000"><c r="XFD20000"><v>1</v></c></row>'), 'A1:XFD20000'))
  })
  it('.xlsx: a far cell just right of the column limit (AG, column 33) is left out', () => {
    onlyRealRows(dimension(xlsxPatch(book('xlsx'), '<row r="2"><c r="AG2" t="str"><v>Mark</v></c></row><row r="19999"><c r="AG19999"><v>7</v></c></row>'), 'A1:AG19999'))
  })
  it('.xls: A1..G3 plus one real cell at IV20000 (the last BIFF8 column) reads the real rows only', () => {
    onlyRealRows(xlsMove(book('biff8'), 19999, 255))
  })
  it('a merged range over the whole sheet adds nothing', () => {
    onlyRealRows(xlsxPatch(book('xlsx'), '</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>', true))
  })
  it('every sheet goes through the same limits: 3 sheets, each with a far cell', () => {
    let buf = book('xlsx', 3)
    for (let i = 0; i < 3; i++) buf = dimension(xlsxPatch(buf, '<row r="20001"><c r="XFD20001"><v>1</v></c></row>'), 'A1:XFD20001')
    onlyRealRows(buf)
  })
  it('a far cell past both limits is left out; past the row limit it must be a value in the read columns to count', () => {
    onlyRealRows(dimension(xlsxPatch(book('xlsx'), '<row r="25000"><c r="XFD25000"><v>1</v></c><c r="B25000" t="str"><v> </v></c></row>'), 'A1:XFD25000'))
  })
  // sheetRows (2026-12-01, zip-bomb fix): the parser builds rows 1..20,002 only, and a value in row 20,002 stops the read
  it('a part row in row 20,002 stops the read, even after a blank gap (.xlsx and .xls)', () => {
    const err = new PartListError('More than 20,000 rows: split the Part List')
    expect(() => parsePartList(xlsxPatch(book('xlsx'), '<row r="20002"><c r="A20002" t="str"><v>A-9</v></c></row>'))).toThrow(err)
    expect(() => parsePartList(xlsMove(book('biff8'), 20001, 0))).toThrow(err)
    const later = book('xlsx', 3) // the limit holds on every sheet, not only the one read
    xlsxPatch(later, fillRow.replace(FILL, 'S1')); xlsxPatch(later, fillRow.replace(FILL, 'S2'))
    expect(() => parsePartList(xlsxPatch(later, '<row r="20002"><c r="C20002"><v>1</v></c></row>'))).toThrow(err)
  })
  it('a header row + 20,000 part rows is read; one more part row is refused', () => {
    const big = (n: number) => {
      const rows: unknown[][] = [HEAD]
      for (let i = 1; i <= n; i++) rows.push([`P-${i}`, 'PIPE 100X5', 1, 'SS400', 500])
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'S')
      return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    }
    expect(parsePartList(big(20000)).pieces).toBe(20000)
    expect(() => parsePartList(big(20001))).toThrow(new PartListError('More than 20,000 rows: split the Part List'))
  })
})

// DevSecOps 2026-12-01: a small zip of many sheets with a huge number of real rows each. Without sheetRows the parser built
// every row before rowsOf() ran (8 sheets x 1 M rows, 4.4 MB: out of heap after 91 s). Built by putting a long sheet XML
// into a real workbook zip (xlsx's own CFB), then zipped with compression, so the file stays small.
describe('a zip bomb of many sheets with many real rows', () => {
  it('8 sheets x 150,000 rows: refused as too many rows', () => {
    const wb = XLSX.utils.book_new()
    for (let i = 0; i < 8; i++) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['x']]), `S${i + 1}`)
    const zip = XLSX.CFB.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer, { type: 'buffer' })
    const rows: string[] = ['<row r="1"><c r="A1" t="str"><v>Mark</v></c><c r="B1" t="str"><v>Profile</v></c><c r="C1" t="str"><v>No.</v></c><c r="D1" t="str"><v>Length</v></c></row>']
    // rows and cells without r: the parser numbers them in order, and identical rows zip to almost nothing
    rows.push('<row><c t="str"><v>P-1</v></c><c t="str"><v>PIPE 100X5</v></c><c><v>1</v></c><c><v>500</v></c></row>'.repeat(150000 - 1))
    const xml = Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`)
    let sheets = 0
    zip.FileIndex.forEach((f, i) => { if (/^sheet\d+\.xml$/.test(f.name) && /worksheets/.test(zip.FullPaths[i])) { f.content = xml; f.size = xml.length; sheets++ } })
    expect(sheets).toBe(8)
    XLSX.CFB.utils.use_zlib(zlib) // xlsx's zip writer stores files uncompressed unless it is given zlib
    const bomb = XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer
    expect(bomb.length).toBeLessThan(1024 * 1024)
    const t0 = Date.now()
    expect(() => parsePartList(bomb)).toThrow(new PartListError('More than 20,000 rows: split the Part List'))
    expect(Date.now() - t0).toBeLessThan(30_000) // generous: it ran out of heap after 91 s before the fix
  }, 60_000)
})
