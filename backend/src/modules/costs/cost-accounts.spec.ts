import { normaliseAccount, RETIRED_ACCOUNT, subCodeOf } from './cost-accounts'

describe('normaliseAccount', () => {
  it('strips ACC. in any case and trims', () => {
    expect(normaliseAccount('ACC.56521')).toBe('56521')
    expect(normaliseAccount(' acc.56524 ')).toBe('56524')
    expect(normaliseAccount('56515')).toBe('56515')
    expect(normaliseAccount(56515)).toBe('56515')
  })
  it('blank → null', () => {
    expect(normaliseAccount('')).toBeNull()
    expect(normaliseAccount('  ')).toBeNull()
    expect(normaliseAccount(null)).toBeNull()
    expect(normaliseAccount('ACC.')).toBeNull()
  })
})

describe('subCodeOf', () => {
  it('56521: MAT-SEC or BDTA item → ACC, MAT-STL → SHP, else null', () => {
    expect(subCodeOf('56521', { legacyCode: 'MAT-SEC' })).toBe('ACC')
    expect(subCodeOf('ACC.56521', { itemCode: 'BDTA-00123' })).toBe('ACC')
    expect(subCodeOf('56521', { legacyCode: 'MAT-STL', itemCode: 'H-200' })).toBe('SHP')
    expect(subCodeOf('56521')).toBeNull() // no hint → no guess
    expect(subCodeOf('56521', { itemCode: 'BDTH000740', description: 'H-beam' })).toBeNull()
  })
  it('67212 / 67213: BIF / BOF as a whole word, else null', () => {
    expect(subCodeOf('67212', { description: 'Fabrication Service : Fabrication BIF' })).toBe('BIF')
    expect(subCodeOf('67213', { description: 'Paint: Labor bof' })).toBe('BOF')
    expect(subCodeOf('67212', { description: 'งานจ้าง BIF ล็อต 1' })).toBe('BIF')
    expect(subCodeOf('67212', { description: 'BIF-1' })).toBe('BIF')
    expect(subCodeOf('67212', { description: 'ผลิตBOF' })).toBeNull() // Thai letter = word char, like Postgres \m
    expect(subCodeOf('67212', { description: 'BIFROST' })).toBeNull()
    expect(subCodeOf('67212', { description: 'BIF and BOF' })).toBe('BIF')
    expect(subCodeOf('67212', {})).toBeNull()
  })
  it('other accounts have no sub', () => {
    expect(subCodeOf('56515', { legacyCode: 'MAT-SEC', description: 'BIF' })).toBeNull()
    expect(subCodeOf(null)).toBeNull()
  })
})

describe('RETIRED_ACCOUNT', () => {
  it('covers the 13 retired codes', () => {
    expect(Object.keys(RETIRED_ACCOUNT)).toHaveLength(13)
    expect(RETIRED_ACCOUNT['MAT-SEC']).toEqual({ account: '56521', sub: 'ACC' })
  })
})
