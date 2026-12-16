import { tagQrDataUrl, tagScanUrl } from './tag-label'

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
})
