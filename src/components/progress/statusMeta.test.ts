import { phaseShades, phaseColorOf } from './statusMeta'

describe('phaseShades — dark = the phase colour, light = in-progress tint', () => {
  it('a payment phase with its own colour: partial payment shows the colour mixed 45% with white', () => {
    expect(phaseShades('#2E9E5F')).toEqual({ dark: '#2E9E5F', light: '#8CCAA7' })
    expect(phaseColorOf({ color: '#2e9e5f' }, 'light')).toBe('#8CCAA7') // lower-case input
  })

  it('the Standard preset colours keep the exact in-progress shades the 3D view had', () => {
    expect(phaseShades('#D48A0F').light).toBe('#F2C14E')
    expect(phaseShades('#2F6DB5').light).toBe('#85B4E6')
    expect(phaseShades('#6A4FC7').light).toBe('#9C8CE0')
  })

  it('a colour that is not #RRGGBB falls back to grey instead of breaking the row', () => {
    expect(phaseShades('green').dark).toBe('#8E8E8E')
    expect(phaseShades('').dark).toBe('#8E8E8E')
  })
})
