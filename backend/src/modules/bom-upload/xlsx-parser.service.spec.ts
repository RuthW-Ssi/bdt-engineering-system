import { BadRequestException, Logger } from '@nestjs/common'
import * as XLSX from 'xlsx'
import { XlsxParserService, extractContractNo, stripContractPrefix, stripKnownContractPrefix } from './xlsx-parser.service'

const svc = new XlsxParserService()

function makeBuffer(headers: string[], rows: (string | number)[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
}

// Build a plain (non-Tekla-nested) buffer with preamble rows before the header —
// used to simulate a "ContactNo." line appearing before Assembly List / Part
// List / flat Assembly Part List headers, same as it does for the Tekla APL.
function makeBufferWithPreamble(
  preamble: (string | number)[][],
  headers: string[],
  rows: (string | number)[][],
): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([...preamble, headers, ...rows])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
}

// Build a Tekla-style Assembly Part List buffer with preamble rows before the header
function makeTeklaAsmPartBuffer(
  preamble: (string | number)[][],
  dataRows: (string | number)[][],
): Buffer {
  const allRows = [...preamble, ['AssemblyPart', 'Qty'], ...dataRows]
  const ws = XLSX.utils.aoa_to_sheet(allRows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
}

// ─── ASSEMBLY_LIST ────────────────────────────────────────────────────────────

describe('XlsxParserService — ASSEMBLY_LIST', () => {
  it('parses standard headers', () => {
    const buf = makeBuffer(
      ['Assembly Mark', 'Name', 'Qty', 'Weight (kg)', 'Surface Area (m2)'],
      [
        ['WH-CO-001', 'Column A', 2, 1500.5, 12.3],
        ['WH-CO-002', 'Column B', 1, 800, 7.5],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST')

    expect(result.assemblies).toHaveLength(2)
    expect(result.assemblies[0]).toMatchObject({
      assembly_mark: 'WH-CO-001',
      name: 'Column A',
      qty: 2,
      weight_kg: 1500.5,
      surface_area_m2: 12.3,
    })
    expect(result.parts).toHaveLength(0)
    expect(result.assemblyParts).toHaveLength(0)
  })

  it('handles missing optional columns gracefully', () => {
    const buf = makeBuffer(
      ['Mark'],
      [['WH-BM-001'], ['WH-BM-002']],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST')

    expect(result.assemblies).toHaveLength(2)
    expect(result.assemblies[0].name).toBeUndefined()
    expect(result.assemblies[0].weight_kg).toBeUndefined()
  })

  it('skips completely empty rows', () => {
    const buf = makeBuffer(
      ['Assembly Mark', 'Name'],
      [['WH-CO-001', 'Col A'], ['', ''], ['WH-CO-002', 'Col B']],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST')
    expect(result.assemblies).toHaveLength(2)
  })

  it('throws BadRequestException when no assembly mark column found', () => {
    const buf = makeBuffer(['Description', 'Qty'], [['Some item', 1]])
    expect(() => svc.parse(buf, 'ASSEMBLY_LIST')).toThrow(BadRequestException)
  })

  // Regression: a real Tekla "NWS Assembly List" export abbreviates the mark
  // column as "Ass Mk" (distinct from the already-covered "Asm Mk"/"Ass Mark"
  // variants) — this exact header caused a false "cannot find assembly mark
  // column" reject on a real upload (DRB ROD ZONE 4 Assembly List).
  it('recognizes the "Ass Mk" Tekla header variant', () => {
    const buf = makeBuffer(
      ['No.', 'Ass Mk', "Q'ty", 'Name', 'Wt', 'Area', 'Length', 'Width', 'Higth'],
      [[1, 'DBN-A5-RB1', 2, 'RB 25', 160.44, 3.446, 19984, 50, 110]],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST')
    expect(result.assemblies).toHaveLength(1)
    expect(result.assemblies[0]).toMatchObject({ assembly_mark: 'DBN-A5-RB1', weight_kg: 160.44 })
  })
})

// ─── PART_LIST ────────────────────────────────────────────────────────────────

describe('XlsxParserService — PART_LIST', () => {
  it('parses standard headers', () => {
    const buf = makeBuffer(
      ['Part Mark', 'Description', 'Profile', 'Grade', 'Qty', 'Length (mm)', 'Weight (kg)'],
      [
        ['WH-CO-001-P01', 'Web Plate', 'PL6x850', 'SS400', 1, 6000, 228.18],
        ['WH-CO-001-P02', 'Top Flange', 'PL8x175', 'SS400', 2, 8000, 92.62],
      ],
    )
    const result = svc.parse(buf, 'PART_LIST')

    expect(result.parts).toHaveLength(2)
    expect(result.parts[0]).toMatchObject({
      part_mark: 'WH-CO-001-P01',
      description: 'Web Plate',
      profile: 'PL6x850',
      grade: 'SS400',
      qty: 1,
      length_mm: 6000,
      weight_kg: 228.18,
    })
    expect(result.assemblies).toHaveLength(0)
    expect(result.assemblyParts).toHaveLength(0)
  })

  it('throws BadRequestException when no part mark column found', () => {
    const buf = makeBuffer(['Description', 'Grade'], [['Plate', 'SS400']])
    expect(() => svc.parse(buf, 'PART_LIST')).toThrow(BadRequestException)
  })
})

// ─── ASSEMBLY_PART_LIST ───────────────────────────────────────────────────────

describe('XlsxParserService — ASSEMBLY_PART_LIST', () => {
  it('parses assembly-part mapping', () => {
    const buf = makeBuffer(
      ['Assembly Mark', 'Part Mark', 'Qty'],
      [
        ['WH-CO-001', 'WH-CO-001-P01', 4],
        ['WH-CO-001', 'WH-CO-001-P02', 2],
        ['WH-CO-002', 'WH-CO-001-P01', 1],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')

    expect(result.assemblyParts).toHaveLength(3)
    expect(result.assemblyParts[0]).toMatchObject({
      assembly_mark: 'WH-CO-001',
      part_mark: 'WH-CO-001-P01',
      qty: 4,
      sequence: 1,
    })
    expect(result.assemblies).toHaveLength(0)
    expect(result.parts).toHaveLength(0)
  })

  it('throws BadRequestException when assembly_mark or part_mark column missing', () => {
    const buf = makeBuffer(['Assembly Mark', 'Qty'], [['WH-CO-001', 1]])
    expect(() => svc.parse(buf, 'ASSEMBLY_PART_LIST')).toThrow(BadRequestException)
  })
})

// ─── Contract prefix stripping ────────────────────────────────────────────────

describe('extractContractNo', () => {
  it('extracts 5-char prefix from THEPHA header (0X181)', () => {
    const rows = [['ASSEMBLY PART LIST'], ['ContactNo.0X181Date:01.01.2026']]
    expect(extractContractNo(rows)).toBe('0X181')
  })

  it('extracts 8-char multi-segment prefix from Tennis Court header (00X220-2)', () => {
    const rows = [['ASSEMBLY PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']]
    expect(extractContractNo(rows)).toBe('00X220-2')
  })

  it('returns empty string when no ContactNo row found', () => {
    const rows = [['ASSEMBLY PART LIST'], ['Some other row']]
    expect(extractContractNo(rows)).toBe('')
  })

  it('extracts prefix from correctly-spelled "ContractNo:" template (SD3A: 0X221)', () => {
    const rows = [['ASSEMBLYLIST'], ['ContractNo:0X221ContractName:SD3APHASE2Date:11.05.2026']]
    expect(extractContractNo(rows)).toBe('0X221')
  })
})

describe('stripContractPrefix', () => {
  it('strips via contractNo when provided (Tennis Court 8-char)', () => {
    expect(stripContractPrefix('00X220-2TC-CO2', '00X220-2')).toBe('TC-CO2')
  })

  it('strips via contractNo when provided (THEPHA 5-char)', () => {
    expect(stripContractPrefix('0X181TH-2CO1', '0X181')).toBe('TH-2CO1')
  })

  it('falls back to regex when contractNo is empty (THEPHA 5-char, no hyphen)', () => {
    expect(stripContractPrefix('0X181TH-2CO1', '')).toBe('TH-2CO1')
  })

  it('falls back to regex when contractNo is empty (Tennis Court 8-char with hyphen)', () => {
    expect(stripContractPrefix('00X220-2TC-CO2', '')).toBe('TC-CO2')
  })

  it('falls back to regex for part mark with hyphen prefix (00X220-2TC-w9)', () => {
    expect(stripContractPrefix('00X220-2TC-w9', '')).toBe('TC-w9')
  })

  it('returns mark unchanged when neither method strips it', () => {
    expect(stripContractPrefix('TC-CO2', '')).toBe('TC-CO2')
  })
})

describe('XlsxParserService — Tekla Assembly Part List contract prefix', () => {
  it('strips 5-char prefix (THEPHA: 0X181TH-2CO1 → TH-2CO1)', () => {
    const buf = makeTeklaAsmPartBuffer(
      [['ASSEMBLY PART LIST'], ['ContactNo.0X181Date:01.01.2026']],
      [
        ['0X181TH-2CO1', ''],
        ['0X181TH-2CO1-P01', 2],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')
    expect(result.assemblyParts).toHaveLength(1)
    expect(result.assemblyParts[0].assembly_mark).toBe('TH-2CO1')
  })

  it('strips 8-char prefix from BOTH assembly_mark and part_mark (Tennis Court)', () => {
    const buf = makeTeklaAsmPartBuffer(
      [['ASSEMBLY PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      [
        ['00X220-2TC-FB1', ''],        // assembly header row
        ['00X220-2TC-FB1', 1],         // part row (same mark in this file format)
        ['---', ''],
        ['00X220-2TC-FB2', ''],
        ['00X220-2TC-FB2', 1],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')
    expect(result.assemblyParts).toHaveLength(2)
    expect(result.assemblyParts[0].assembly_mark).toBe('TC-FB1')
    expect(result.assemblyParts[0].part_mark).toBe('TC-FB1')  // part_mark also stripped
    expect(result.assemblyParts[1].assembly_mark).toBe('TC-FB2')
    expect(result.assemblyParts[1].part_mark).toBe('TC-FB2')
  })

  it('falls back to regex when ContactNo not in preamble', () => {
    const buf = makeTeklaAsmPartBuffer(
      [['ASSEMBLY PART LIST']],
      [
        ['0X181TH-2CO1', ''],
        ['0X181TH-2CO1-P01', 2],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')
    expect(result.assemblyParts).toHaveLength(1)
    expect(result.assemblyParts[0].assembly_mark).toBe('TH-2CO1')
  })
})

// ─── Tekla nested APL: missing-assembly-header recovery ───────────────────────
// A genuine assembly header row never carries a Grade value in a real Tekla
// export — only part rows do. If a source file has a part-shaped row (Grade
// filled) land immediately after a "---" separator (e.g. the real assembly
// header for that block was dropped when the file was edited), the parser
// used to blindly treat it as a brand new "assembly" — turning a real part
// mark into a bogus assembly_mark that would never resolve. Confirmed 1:1
// against a real production Tekla export (30/30 genuine headers have blank
// Grade, 359/359 genuine part rows have Grade filled — zero exceptions).

function makeTeklaAsmPartBufferWithGrade(
  preamble: (string | number)[][],
  dataRows: (string | number)[][],
): Buffer {
  const allRows = [...preamble, ['AssemblyPart', 'No', 'Profile', '', 'Grade'], ...dataRows]
  const ws = XLSX.utils.aoa_to_sheet(allRows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
}

describe('XlsxParserService — Tekla APL missing-assembly-header recovery', () => {
  it('reattaches a part-shaped row (has Grade) after a separator to the previous assembly, instead of starting a bogus new assembly', () => {
    const buf = makeTeklaAsmPartBufferWithGrade(
      [['ASSEMBLY PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      [
        ['00X220-2TC-RF15', 1, 'RAFTER', '', ''], // real assembly header — Grade blank
        ['00X220-2TC-w18', 1, 'PL6x1525.9', 10524, 'HY370'], // genuine part under TC-RF15
        ['---', '', '', '', ''],
        // Missing assembly header here (dropped from source file) — this
        // part-shaped row (Grade filled) must NOT become a new "assembly".
        ['00X220-2TC-w18', 1, 'PL6x1525.9', 10524, 'HY370'],
        ['00X220-2TC-f28', 1, 'PL8x150', 10562, 'HY370'],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')

    expect(result.assemblyParts).toHaveLength(3)
    expect(result.assemblyParts.every(ap => ap.assembly_mark === 'TC-RF15')).toBe(true)
    expect(result.assemblyParts.map(ap => ap.part_mark)).toEqual(['TC-w18', 'TC-w18', 'TC-f28'])
  })

  it('logs a warning and skips a part-shaped row with no assembly open yet', () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined as any)
    const buf = makeTeklaAsmPartBufferWithGrade(
      [['ASSEMBLY PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      [
        ['00X220-2TC-w18', 1, 'PL6x1525.9', 10524, 'HY370'], // part-shaped, but no assembly opened yet
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')

    expect(result.assemblyParts).toHaveLength(0)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no open assembly'))
    warnSpy.mockRestore()
  })

  it('regression: a genuine assembly header (Grade blank) right after a separator still opens a new assembly', () => {
    const buf = makeTeklaAsmPartBufferWithGrade(
      [['ASSEMBLY PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      [
        ['00X220-2TC-RF15', 1, 'RAFTER', '', ''],
        ['00X220-2TC-w18', 1, 'PL6x1525.9', 10524, 'HY370'],
        ['---', '', '', '', ''],
        ['00X220-2TC-RF16', 1, 'RAFTER', '', ''], // genuine next assembly header — Grade blank
        ['00X220-2TC-f28', 1, 'PL8x150', 10562, 'HY370'],
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')

    expect(result.assemblyParts).toHaveLength(2)
    expect(result.assemblyParts[0].assembly_mark).toBe('TC-RF15')
    expect(result.assemblyParts[1].assembly_mark).toBe('TC-RF16')
    expect(result.assemblyParts[1].part_mark).toBe('TC-f28')
  })
})

// ─── Contract prefix symmetry across file types ───────────────────────────────
// Assembly List / Part List / flat Assembly Part List used to never strip a
// contract-number prefix at all (only the Tekla-nested Assembly Part List did),
// so a mark like "00X220-2TC-FB1" in the Assembly List wouldn't match the
// stripped "TC-FB1" produced from the same physical assembly's Tekla APL row —
// silently dropping the bom_assembly_part junction between them. These three
// parsers now call stripKnownContractPrefix (safe subset of stripContractPrefix,
// no regex fallback) so all files resolve the same mark for the same assembly.

describe('stripKnownContractPrefix', () => {
  it('strips when mark starts with the given contractNo', () => {
    expect(stripKnownContractPrefix('00X220-2TC-FB1', '00X220-2')).toBe('TC-FB1')
  })

  it('leaves mark unchanged when contractNo is empty', () => {
    expect(stripKnownContractPrefix('WH-CO-001', '')).toBe('WH-CO-001')
  })

  it('leaves mark unchanged when mark does not start with contractNo (no regex fallback)', () => {
    expect(stripKnownContractPrefix('WH-CO-001', '00X220-2')).toBe('WH-CO-001')
  })
})

describe('XlsxParserService — contract prefix symmetry across file types', () => {
  it('strips a known contract prefix from ASSEMBLY_LIST marks', () => {
    const buf = makeBufferWithPreamble(
      [['ASSEMBLY LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      ['Assembly Mark', 'Name'],
      [['00X220-2TC-FB1', 'Footing 1']],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST')
    expect(result.assemblies[0].assembly_mark).toBe('TC-FB1')
  })

  it('strips a known contract prefix from PART_LIST marks', () => {
    const buf = makeBufferWithPreamble(
      [['PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      ['Part Mark', 'Description'],
      [['00X220-2TC-FB1-P01', 'Base Plate']],
    )
    const result = svc.parse(buf, 'PART_LIST')
    expect(result.parts[0].part_mark).toBe('TC-FB1-P01')
  })

  it('strips a known contract prefix from both marks in flat ASSEMBLY_PART_LIST', () => {
    const buf = makeBufferWithPreamble(
      [['ASSEMBLY PART LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      ['Assembly Mark', 'Part Mark', 'Qty'],
      [['00X220-2TC-FB1', '00X220-2TC-FB1-P01', 4]],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST')
    expect(result.assemblyParts[0]).toMatchObject({ assembly_mark: 'TC-FB1', part_mark: 'TC-FB1-P01' })
  })

  it('regression: leaves ordinary marks unchanged when no ContactNo preamble is present', () => {
    // Guards against the risky regex-fallback path (only in stripContractPrefix)
    // ever being applied here — stripKnownContractPrefix has no such fallback,
    // so a plain mark like "WH-CO-001" must never be mangled.
    const buf = makeBuffer(['Assembly Mark'], [['WH-CO-001']])
    const result = svc.parse(buf, 'ASSEMBLY_LIST')
    expect(result.assemblies[0].assembly_mark).toBe('WH-CO-001')
  })
})

describe('XlsxParserService — peekContractNo', () => {
  it('extracts contract number from a buffer without needing a docType', () => {
    const buf = makeBufferWithPreamble(
      [['ASSEMBLY LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      ['Assembly Mark', 'Name'],
      [['00X220-2TC-FB1', 'Footing 1']],
    )
    expect(svc.peekContractNo(buf)).toBe('00X220-2')
  })

  it('returns empty string when no contract number marker is present', () => {
    const buf = makeBufferWithPreamble(
      [['PROJECT:SD3APHASE2'], ['Date:11.05.2026']],
      ['Assembly Mark', 'Name'],
      [['S1-CO1', 'Column 1']],
    )
    expect(svc.peekContractNo(buf)).toBe('')
  })
})

describe('XlsxParserService — contractNoOverride threading', () => {
  it('uses the override instead of self-extracting from the Assembly List preamble', () => {
    const buf = makeBufferWithPreamble(
      [['ASSEMBLY LIST'], ['ContactNo.WRONG-PREFIXDate:28.04.2026']],
      ['Assembly Mark', 'Name'],
      [['0X221S1-CO1', 'Column 1']],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST', '0X221')
    expect(result.assemblies[0].assembly_mark).toBe('S1-CO1')
  })

  it('uses the override for the flat ASSEMBLY_PART_LIST parser', () => {
    const buf = makeBufferWithPreamble(
      [['ASSEMBLY PART LIST']], // no contract-number marker in this file's own preamble
      ['Assembly Mark', 'Part Mark', 'Qty'],
      [['0X221S1-CO1', '0X221S1-CO1-P01', 4]],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST', '0X221')
    expect(result.assemblyParts[0]).toMatchObject({ assembly_mark: 'S1-CO1', part_mark: 'S1-CO1-P01' })
  })

  it('uses the override for the Tekla nested ASSEMBLY_PART_LIST parser, reproducing the real SD3A mark shape', () => {
    // Mirrors the real bug: contract number "0X221" is only present in the
    // Assembly List's preamble; this Assembly Part List's own preamble has no
    // recognizable marker at all ("PROJECT:" instead of "ContractNo:"), so
    // self-extraction here would return '' and fall back to the risky regex —
    // which mangles "0X221S1-BR-1" into "BR-1" (dropping "S1-" too).
    const buf = makeTeklaAsmPartBufferWithGrade(
      [['PROJECT:SD3APHASE2'], ['Date:11.05.2026']],
      [
        ['0X221S1-BR-1', 3, 'BEARING', '', ''], // assembly header — Grade blank
        ['S1-BR-1', 1, 'PL16x220', 550, 'HY370'], // self-referencing part row
      ],
    )
    const result = svc.parse(buf, 'ASSEMBLY_PART_LIST', '0X221')
    expect(result.assemblyParts[0]).toMatchObject({ assembly_mark: 'S1-BR-1', part_mark: 'S1-BR-1' })
  })

  it('falls back to self-extraction when no override is given (backward compatible)', () => {
    const buf = makeBufferWithPreamble(
      [['ASSEMBLY LIST'], ['ContactNo.00X220-2Date:28.04.2026']],
      ['Assembly Mark', 'Name'],
      [['00X220-2TC-FB1', 'Footing 1']],
    )
    const result = svc.parse(buf, 'ASSEMBLY_LIST')
    expect(result.assemblies[0].assembly_mark).toBe('TC-FB1')
  })
})

// ─── Edge cases ───────────────────────────────────────────────────────────────

describe('XlsxParserService — edge cases', () => {
  it('throws BadRequestException for empty workbook', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Sheet1')
    const buf = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
    expect(() => svc.parse(buf, 'ASSEMBLY_LIST')).toThrow(BadRequestException)
  })

  it('throws BadRequestException for header-only sheet (no data rows)', () => {
    const buf = makeBuffer(['Assembly Mark', 'Name'], [])
    expect(() => svc.parse(buf, 'ASSEMBLY_LIST')).toThrow(BadRequestException)
  })
})

describe('XlsxParserService — DISPATCH_NOTE guard', () => {
  it('refuses a Dispatch Note instead of falling through to the Assembly Part List parser', () => {
    const buf = makeBuffer(['No.', 'MarkNo.', 'Set', 'Rev'], [[1, 'B1', 1, 0]])
    expect(() => svc.parse(buf, 'DISPATCH_NOTE')).toThrow(new BadRequestException('Dispatch Note is not a Tekla BOM list — it is read separately'))
  })

  it('refuses the Main / Acc Dispatch Notes too', () => {
    const buf = makeBuffer(['No.', 'MarkNo.', 'Set', 'Rev'], [[1, 'B1', 1, 0]])
    for (const t of ['MAIN_DISPATCH_NOTE', 'ACC_DISPATCH_NOTE'] as const) {
      expect(() => svc.parse(buf, t)).toThrow(new BadRequestException('Dispatch Note is not a Tekla BOM list — it is read separately'))
    }
  })
})

// ─── Raw (un-squeezed) Tekla report layout ────────────────────────────────────
// Some Tekla exports arrive with the report's column-alignment whitespace still
// in every cell ("Assembly     Part        ", "Contract No: 00X227     Contract
// Name: ...") instead of the whitespace-stripped form ("AssemblyPart",
// "ContractNo:0X221ContractName:..."). Mirrors the real EQUIPMENT STORAGE
// RAFTER REV.1 export (00X227).

describe('XlsxParserService — raw Tekla layout with alignment whitespace', () => {
  const S = '     '
  const SEP = '---------------------------------------------------------------------------'
  function makeRawTeklaApl(): Buffer {
    const ws = XLSX.utils.aoa_to_sheet([
      [S, SEP, '', '', '', '', '', ''],
      [S, 'PROJECT :EQUIPMENT STORAGE BUILDING                ', '  ', ' Date :09.11.2026  ', 'Time :   10:36:24', '', '', ''],
      [S, SEP, '', '', '', '', '', ''],
      [S, 'Assembly     Part        ', 'No  ', 'Profile             ', '          ', ' Grade   ', 'Weight (kg)/1 Pcs. ', 'Area/1 Pcs.'],
      [S, SEP, '', '', '', '', '', ''],
      [S, SEP, '', '', '', '', '', ''],
      [S, '00X227ESB-RF5            ', 1, 'RAFTER              ', '          ', '         ', 387.79, 14.555],
      ['', '', '', '', '', '', '', ''],
      [S, '            ESB-w2       ', 1, 'PL6x850             ', 6315, '  HY370  ', 190.25, 8.16],
      [S, '            ESB-p12      ', 6, 'PL8x75              ', 250, '  HY370  ', 1.18, 0.043],
      [S, SEP, '', '', '', '', '', ''],
      [S, '00X227ESB-RF8            ', 1, 'RAFTER              ', '          ', '         ', 387.79, 14.555],
      ['', '', '', '', '', '', '', ''],
      [S, '            ESB-f7       ', 1, 'PL6x175             ', 6451, '  HY370  ', 53.17, 2.337],
      [S, SEP, '', '', '', '', '', ''],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  }

  it('finds the "Assembly     Part" header and parses the nested Tekla APL', () => {
    const result = svc.parse(makeRawTeklaApl(), 'ASSEMBLY_PART_LIST', '00X227')
    expect(result.assemblyParts).toEqual([
      { assembly_mark: 'ESB-RF5', part_mark: 'ESB-w2', qty: 1, sequence: 1, profile: 'PL6x850', grade: 'HY370', weight_kg: 190.25 },
      { assembly_mark: 'ESB-RF5', part_mark: 'ESB-p12', qty: 6, sequence: 2, profile: 'PL8x75', grade: 'HY370', weight_kg: 1.18 },
      { assembly_mark: 'ESB-RF8', part_mark: 'ESB-f7', qty: 1, sequence: 3, profile: 'PL6x175', grade: 'HY370', weight_kg: 53.17 },
    ])
  })

  it('reads Part List length from a raw "Length  (mm)" header (was silently dropped)', () => {
    const buf = makeBufferWithPreamble(
      [['    Contract No:', '     00X227                                Date: ', '   09.11.2026']],
      ['     Mark        ', '    Profile       ', ' No.  ', '  Grade     ', '     Length  (mm)  ', 'Area(m2)/PCS.', 'Weight(kg)/PCS.'],
      [['    ESB-Xp5      ', 'PL12x84.5         ', 8, ' HY370      ', 719.82, 0.14, 5.72]],
    )
    expect(svc.parse(buf, 'PART_LIST', '00X227').parts).toEqual([
      { part_mark: 'ESB-Xp5', description: undefined, profile: 'PL12x84.5', grade: 'HY370', qty: 8, length_mm: 719.82, weight_kg: 5.72 },
    ])
  })

  it('extracts the contract number from a spaced "Contract No: … Contract Name:" preamble', () => {
    const rows = [[' Contract No: 00X227     Contract Name: EQUIPMENT STORAGE***   Date: 09.11.2026']]
    expect(extractContractNo(rows)).toBe('00X227')
  })

  it('reads the contract number from a raw Assembly List so sibling APL part marks keep their prefix', () => {
    const ws = XLSX.utils.aoa_to_sheet([
      [' ------------------------------------------------------------------------------'],
      ['                                   ASSEMBLY LIST  '],
      [' Contract No: 00X227     Contract Name: EQUIPMENT STORAGE***   Date: 09.11.2026'],
      [' ------------------------------------------------------------------------------'],
      ['  NO.     ', '     Ass Mk                   ', "Q'TY", '              Name ', '     Wt    '],
      [1, 'ESB-RF5                       ', 1, '      RAFTER       ', 387.79],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    const al = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
    expect(svc.peekContractNo(al)).toBe('00X227')
    const result = svc.parse(makeRawTeklaApl(), 'ASSEMBLY_PART_LIST', svc.peekContractNo(al))
    expect(result.assemblyParts.map(p => p.part_mark)).toEqual(['ESB-w2', 'ESB-p12', 'ESB-f7'])
  })
})

// ─── Manual parts (2026-12-10): the APL's own profile / grade / weight feed the prefill ───
describe('XlsxParserService — Assembly Part List part attributes', () => {
  const SEP = '------------------------------'
  function tekla(): Buffer {
    const ws = XLSX.utils.aoa_to_sheet([
      ['Contract No: 00X227   Contract Name: X   Date: 09.11.2026'],
      ['Assembly Part', 'No', 'Profile', '', 'Grade', 'Weight (kg)/1 Pcs.', 'Area/1 Pcs.'],
      [SEP],
      ['00X227RF5', 1, 'RAFTER', '', '', 387.79, 14.5],
      ['', '', '', '', '', '', ''],
      ['p12', 6, 'PL8x75', 250, 'HY370', 1.18, 0.043],
      [SEP],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'S')
    return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  }
  it('Tekla: part rows carry profile, grade and per-piece weight; the assembly header row is not a part', () => {
    const r = svc.parse(tekla(), 'ASSEMBLY_PART_LIST')
    expect(r.assemblyParts).toEqual([{ assembly_mark: 'RF5', part_mark: 'p12', qty: 6, sequence: 1, profile: 'PL8x75', grade: 'HY370', weight_kg: 1.18 }])
  })
  it('flat: reads the same columns when present', () => {
    const buf = makeBuffer(['assembly_mark', 'part_mark', 'qty', 'profile', 'grade', 'weight (kg)'], [['A1', 'p1', 2, 'PL10', 'SM490', 3.5]])
    expect(svc.parse(buf, 'ASSEMBLY_PART_LIST').assemblyParts[0]).toMatchObject({ profile: 'PL10', grade: 'SM490', weight_kg: 3.5 })
  })
})
