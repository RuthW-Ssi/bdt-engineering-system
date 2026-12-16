import { pieceScanUrl, tagQrDataUrl, tagScanUrl } from './tag-label'

describe('tag-label', () => {
  it('scan URL points at the tag page and carries only the tag id', () => {
    expect(tagScanUrl(42, 'https://bdt.example.app/')).toBe('https://bdt.example.app/part-production/tags/42')
    expect(tagScanUrl(7, 'http://localhost:5173')).toBe('http://localhost:5173/part-production/tags/7')
  })

  it('QR is a PNG data URL', async () => {
    const d = await tagQrDataUrl('http://localhost:5173/part-production/tags/1')
    expect(d.startsWith('data:image/png;base64,')).toBe(true)
    expect(Buffer.from(d.split(',')[1], 'base64').subarray(1, 4).toString()).toBe('PNG')
  })

  it('assembly piece scan URL: project code + mark + serial, URI-encoded, trailing slash stripped', () => {
    expect(pieceScanUrl('P-01', 'Z2-B12', 1, 'https://bdt.example.app/')).toBe('https://bdt.example.app/part-production/assembly-pieces/scan?p=P-01&m=Z2-B12&s=1')
    expect(pieceScanUrl('P 01', ' B/12 A ', 1000, 'http://localhost:5173')).toBe('http://localhost:5173/part-production/assembly-pieces/scan?p=P%2001&m=B%2F12%20A&s=1000')
  })
})
