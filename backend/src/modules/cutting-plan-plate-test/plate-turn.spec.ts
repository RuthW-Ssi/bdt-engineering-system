import { Pt } from './__fixtures__/synthetic-plates'
import { V } from './nc-plate'
import { squareAngle } from './plate-turn'

// CPP-ST-035 (CPP-D-46 a, CPP-D-62 a): synthetic outlines only (CPP-D-12). The parse finds the narrowest-box turn; the
// client applies it when the narrowing is at least the page value.
const v = (pts: Pt[]): V[] => [...pts, [pts[0][0], pts[0][1]] as Pt].map(([x, y, r = 0]) => ({ x, y, r })) // closed like AK
const turned = (pts: Pt[], deg: number): Pt[] => {
  const t = (deg * Math.PI) / 180
  return pts.map(([x, y, r]) => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100, r])
}
const RECT: Pt[] = [[0, 0], [1000, 0], [1000, 100], [0, 100]]
const near = (a: number, b: number, tol = 0.02) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol)

describe('squareAngle (CPP-ST-035)', () => {
  it('a 100 x 1,000 rectangle drawn at 5°: deg -5, box 100 x 1,000, narrowing = NC1 short side - 100', () => {
    const s = squareAngle(v(turned(RECT, 5)))!
    near(s.deg, -5, 0.01)
    near(s.boxMm.widthMm, 100)
    near(s.boxMm.lengthMm, 1000)
    // NC1 box short side of the slanted rectangle: 1,000 sin 5° + 100 cos 5° = 186.77
    near(s.narrowingMm, 1000 * Math.sin(Math.PI / 36) + 100 * Math.cos(Math.PI / 36) - 100)
  })

  it('the same with an arc bulging out of one long side: the box keeps the arc', () => {
    // r 2,000 on a 1,000 chord: sagitta 2,000 - sqrt(2,000² - 500²) = 63.508 mm, so the square box is 163.508 x 1,000
    const s = squareAngle(v(turned([[0, 0, 2000], [1000, 0], [1000, 100], [0, 100]], 5)))!
    near(s.deg, -5, 0.01)
    near(s.boxMm.widthMm, 163.51)
    near(s.boxMm.lengthMm, 1000)
  })

  it('an axis-aligned rectangle and a round-cornered square give null (no float noise turn)', () => {
    expect(squareAngle(v(RECT))).toBeNull()
    expect(squareAngle(v([[20, 0], [180, 0, 20], [200, 20], [200, 180, 20], [180, 200], [20, 200, 20], [0, 180], [0, 20, 20]]))).toBeNull()
  })

  it('an L-shape (300 x 300, legs 50): 45°, short side 350/√2 = 247.49, narrowing 52.51', () => {
    const s = squareAngle(v([[0, 0], [300, 0], [300, 50], [50, 50], [50, 300], [0, 300]]))!
    expect(s.deg).toBe(45)
    near(s.boxMm.widthMm, 350 / Math.SQRT2)
    near(s.narrowingMm, 300 - 350 / Math.SQRT2)
  })

  it('the same input gives the same answer twice', () => {
    expect(squareAngle(v(turned(RECT, 37)))).toEqual(squareAngle(v(turned(RECT, 37))))
    near(squareAngle(v(turned(RECT, 37)))!.deg, -37, 0.01)
  })
})
