import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PlateSetup } from './PlateSetup'
import type { UsedState } from './PlateSetup'
import { emptyConfig, emptyMachineConfig, syncMachine } from './plate-setup'
import type { PlateConfig, StockSize } from './plate-setup'

// CP-Plate-Test step 2: the stock size Enter key (Tao's review 2026-12-02) and the per-thickness machine values (CPP-D-34 a).
const GROUP = { grade: 'HY370', thicknessMm: 12, pieces: 4 }
const setup = (props: Partial<Parameters<typeof PlateSetup>[0]> = {}) => {
  const onStock = vi.fn()
  const onMachine = vi.fn()
  const cfg = { ...emptyConfig(), stock: { 'HY370|12': [] }, byThickness: { 12: { marginMm: 12.5, spacingMm: 9.5, kerfMm: 2.5 }, 7: { marginMm: null, spacingMm: null, kerfMm: null } } }
  render(<PlateSetup groups={[GROUP]} cfg={cfg} machine={syncMachine(emptyMachineConfig(), [GROUP, { grade: 'HY370', thicknessMm: 7 }])} kerfError={false}
    onThickness={() => {}} onStock={onStock} onMachine={onMachine} onRemnant={() => {}} {...props} />)
  return { onStock, onMachine }
}

describe('PlateSetup', () => {
  it('Enter in a stock size box commits the size exactly as leaving the box does', () => {
    const { onStock } = setup()
    fireEvent.click(screen.getByText('Add size'))
    const w = screen.getByLabelText('Size 1 width (mm) for HY370 12 mm') as HTMLInputElement
    const l = screen.getByLabelText('Size 1 length (mm) for HY370 12 mm') as HTMLInputElement
    fireEvent.change(w, { target: { value: '6000' } })
    fireEvent.change(l, { target: { value: '1524' } })
    act(() => l.focus())
    fireEvent.keyDown(l, { key: 'Enter' })
    expect(onStock).toHaveBeenCalledWith('HY370|12', [{ widthMm: 1524, lengthMm: 6000, use: true }])
    expect(document.activeElement).not.toBe(l)
    expect([w.value, l.value]).toEqual(['1524', '6000']) // normalised as on blur
    expect(screen.getByText('Done')).toBeTruthy()
  })

  it('Enter with a refused value shows the same message as blur', () => {
    const { onStock } = setup()
    fireEvent.click(screen.getByText('Add size'))
    const w = screen.getByLabelText('Size 1 width (mm) for HY370 12 mm') as HTMLInputElement
    fireEvent.change(w, { target: { value: 'abc' } })
    act(() => w.focus())
    fireEvent.keyDown(w, { key: 'Enter' })
    expect(screen.getByRole('alert').textContent).toBe('Must be more than 0')
    expect(onStock).not.toHaveBeenCalled()
  })

  it('machine values per thickness: 12 mm suggested, 7 mm empty (no guess); Include marking off and toggles', () => {
    const { onMachine } = setup()
    expect(['cut-feed-12', 'rapid-feed-12', 'pierce-12'].map(id => (screen.getByTestId(id) as HTMLInputElement).value)).toEqual(['2200', '10000', '0.10'])
    expect(['cut-feed-7', 'rapid-feed-7', 'pierce-7'].map(id => (screen.getByTestId(id) as HTMLInputElement).value)).toEqual(['', '', ''])
    fireEvent.mouseEnter(screen.getByLabelText('About cut feed 7 mm'))
    expect(screen.getByRole('tooltip').textContent).toContain('No legacy value for 7 mm')
    fireEvent.mouseLeave(screen.getByLabelText('About cut feed 7 mm'))
    const box = screen.getByTestId('include-marking') as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(onMachine).toHaveBeenLastCalledWith(expect.objectContaining({ marking: true }))
    fireEvent.mouseEnter(screen.getByLabelText('About include marking'))
    expect(screen.getByRole('tooltip').textContent).toContain('estimate')
  })

  it('CPP-ST-035: Square up if narrower by (mm), with its ⓘ, commits 0 and refuses a negative value', () => {
    const onSquare = vi.fn()
    setup({ onSquare })
    const f = screen.getByLabelText('Square up if narrower by (mm)') as HTMLInputElement
    expect(f.value).toBe('20')
    fireEvent.mouseEnter(screen.getByLabelText('About square up if narrower by (mm)'))
    expect(screen.getByRole('tooltip').textContent).toBe('A part Tekla drew slanted is turned square to the plate only if that makes it at least this much narrower. 0 = turn whenever it gets narrower. 20 mm suggested.')
    fireEvent.change(f, { target: { value: '0' } })
    fireEvent.blur(f)
    expect(onSquare).toHaveBeenCalledWith(0)
    fireEvent.change(f, { target: { value: '-3' } })
    fireEvent.blur(f)
    expect(screen.getByRole('alert').textContent).toBe('Enter a number, 0 or more')
    expect(onSquare).toHaveBeenCalledTimes(1)
  })

  // CPP-ST-043 (CPP-D-47 b): sizes used in past Plate uploads, synthetic grades and sizes only (CPP-D-12)
  describe('Sizes used before', () => {
    const u = (grade: string, thicknessMm: number, widthMm: number, lengthMm: number, plates: number) => ({ grade, thicknessMm, widthMm, lengthMm, plates })
    const LIST = [
      u('HY370', 12, 1500, 9000, 14), u('hy 370', 12, 1500, 9000, 2), // two spellings of one grade: one line, 16 plates
      u('HY370', 12, 1500, 6000, 9), u('HY370', 12, 1200, 6000, 9), u('HY370', 12, 1500, 12000, 1),
      u('HY370', 12, 2000, 21000, 3), // over the 20,000 mm length cap
      u('HY370', 10, 1500, 7000, 50), u('SS400', 12, 1500, 7000, 50), // another thickness, another grade: not this group
    ]
    const Harness = ({ stock, used }: { stock: StockSize[]; used: UsedState }) => {
      const [s, setS] = useState(stock)
      const cfg = { ...emptyConfig(), stock: { 'HY370|12': s }, byThickness: { 12: { marginMm: 10, spacingMm: 9.5, kerfMm: 2.5 } } }
      return <PlateSetup groups={[GROUP]} cfg={cfg} machine={syncMachine(emptyMachineConfig(), [GROUP])} kerfError={false} usedSizes={used}
        onThickness={() => {}} onStock={(_, x) => setS(x)} onMachine={() => {}} onRemnant={() => {}} />
    }
    const open = (stock: StockSize[], used: UsedState = { status: 'ready', list: LIST }) => {
      render(<Harness stock={stock} used={used} />)
      if (stock.length) fireEvent.click(screen.getByLabelText('Edit stock sizes of HY370 12 mm'))
      return screen.getByTestId('used-sizes-HY370 12 mm')
    }
    const box = (size: string) => screen.getByLabelText(`Size used before ${size} for HY370 12 mm`) as HTMLInputElement
    const sizes = () => [...document.querySelectorAll('[aria-label^="Size "][aria-label$="width (mm) for HY370 12 mm"]')].map(w => (w as HTMLInputElement).value)

    it('lists only this grade + thickness, most plates first (then width, length), with plate counts; the ⓘ says what it is', () => {
      const list = open([])
      expect([...list.querySelectorAll('label')].map(l => l.textContent)).toEqual([
        '1,500 × 9,000 · 16 plates', '1,200 × 6,000 · 9 plates', '1,500 × 6,000 · 9 plates', '2,000 × 21,000 · 3 plates · too big for this page', '1,500 × 12,000 · 1 plate',
      ])
      fireEvent.mouseEnter(within(list).getByLabelText('About sizes used before for HY370 12 mm'))
      expect(screen.getByRole('tooltip').textContent).toBe("Plate sizes in past Plate uploads of this grade and thickness, most plates first. Tick one to add it to this group's stock.")
    })

    it('a tick adds the size with Use checked; untick removes it; a size in the list with Use off only gets Use checked', () => {
      open([{ widthMm: 1500, lengthMm: 6000, use: false }])
      expect(box('1,500 × 6,000').checked).toBe(false)
      fireEvent.click(box('1,500 × 12,000'))
      expect(sizes()).toEqual(['1500', '1500'])
      expect(box('1,500 × 12,000').checked).toBe(true)
      expect((screen.getByLabelText('Use size 2 for HY370 12 mm') as HTMLInputElement).checked).toBe(true)
      fireEvent.click(box('1,500 × 6,000'))
      expect(sizes()).toEqual(['1500', '1500']) // not added twice
      expect((screen.getByLabelText('Use size 1 for HY370 12 mm') as HTMLInputElement).checked).toBe(true)
      fireEvent.click(box('1,500 × 12,000'))
      expect(sizes()).toEqual(['1500'])
      expect(box('1,500 × 12,000').checked).toBe(false)
    })

    it('a size over the stock caps is listed but cannot be ticked', () => {
      open([])
      expect(box('2,000 × 21,000').disabled).toBe(true)
      expect(screen.getByTestId('used-2000x21000').style.color).toBe('var(--color-chrome-400)')
    })

    it('at 6 sizes the unticked boxes are off and say why; the ticked ones can still be unticked', () => {
      const six = [[1000, 2000], [1000, 3000], [1000, 4000], [1000, 5000], [1000, 6000], [1500, 9000]].map(([w, l]) => ({ widthMm: w, lengthMm: l, use: true }))
      const list = open(six)
      expect(box('1,200 × 6,000').disabled).toBe(true)
      expect(box('1,500 × 9,000').disabled).toBe(false)
      expect(list.textContent).toContain('Up to 6 sizes: remove one to add another')
      fireEvent.click(box('1,500 × 9,000'))
      expect(box('1,200 × 6,000').disabled).toBe(false)
      expect(list.textContent).not.toContain('Up to 6 sizes')
    })

    it('first 8 lines, then "Show all {n}"', () => {
      const many = Array.from({ length: 11 }, (_, i) => u('HY370', 12, 1000 + i, 6000, 20 - i))
      const list = open([], { status: 'ready', list: many })
      expect(list.querySelectorAll('label')).toHaveLength(8)
      fireEvent.click(within(list).getByText('Show all 11'))
      expect(list.querySelectorAll('label')).toHaveLength(11)
      expect(within(list).queryByText(/Show all/)).toBeNull()
    })

    it('no past uploads, a group with no grade, loading and error: each says so', () => {
      const { unmount } = render(<Harness stock={[]} used={{ status: 'ready', list: [u('SS400', 12, 1500, 7000, 5)] }} />)
      expect(screen.getByTestId('used-sizes-HY370 12 mm').textContent).toContain('No Plate uploads for this grade and thickness yet')
      unmount()
      const r2 = render(<Harness stock={[]} used={{ status: 'loading', list: [] }} />)
      expect(screen.getByTestId('used-sizes-HY370 12 mm').textContent).toContain('Reading sizes used before…')
      r2.unmount()
      render(<Harness stock={[]} used={{ status: 'error', list: [] }} />)
      expect(screen.getByTestId('used-sizes-HY370 12 mm').textContent).toContain('Could not read sizes used before')
      expect(screen.getByText('Add size')).toBeTruthy() // the editor still works by hand
    })
  })
})

// CPP-ST-032: nesting mode radios, first line of Run settings
describe('PlateSetup nesting mode (CPP-ST-032)', () => {
  it('first line of Run settings, Most parts selected, both modes can be picked; the info icon explains', () => {
    const onMode = vi.fn()
    setup({ onMode })
    const card = screen.getByTestId('plate-settings')
    const group = within(card).getByRole('radiogroup', { name: 'Nesting mode' })
    const lines = [...card.children]
    expect(lines[1].contains(group)).toBe(true) // [0] is the "Run settings" title
    const [most, later] = within(group).getAllByRole('radio') as HTMLInputElement[]
    expect([most.checked, most.disabled, later.checked, later.disabled]).toEqual([true, false, false, false])
    expect(group.textContent).toBe('Most partsleast steel usedMost parts + remnantsleast scrapExperimentaltry-out') // mode 3 added 2026-12-11
    fireEvent.click(later)
    expect(onMode).toHaveBeenCalledWith('parts-offcut')
    fireEvent.mouseEnter(within(card).getByLabelText('About nesting mode'))
    expect(screen.getByRole('tooltip').textContent).toContain('Changing the mode clears the result.')
  })
})

// CPP-ST-058 (CPP-D-108): Min remnant area, after Min long side
describe('PlateSetup Min remnant area (CPP-ST-058)', () => {
  it('field "Min remnant area (m²)" shows 0.4, sits after Min long side, a typed value is sent as a remnant change, the info icon explains', () => {
    const onRemnant = vi.fn()
    setup({ onRemnant })
    const f = screen.getByTestId('remnant-min-area') as HTMLInputElement
    expect(f.getAttribute('aria-label')).toBe('Min remnant area (m²)')
    expect(f.value).toBe('0.4')
    const ids = [...screen.getByTestId('plate-settings').querySelectorAll('[data-testid^="remnant-"]')].map(e => e.getAttribute('data-testid'))
    expect(ids.slice(ids.indexOf('remnant-min-long'), ids.indexOf('remnant-min-long') + 2)).toEqual(['remnant-min-long', 'remnant-min-area'])
    fireEvent.change(f, { target: { value: '0.55' } })
    fireEvent.blur(f)
    expect(onRemnant).toHaveBeenCalledWith('minAreaM2', 0.55)
    fireEvent.change(f, { target: { value: '100.5' } })
    fireEvent.blur(f)
    expect(screen.getByText('Must be 100 or less')).toBeTruthy()
    fireEvent.mouseEnter(screen.getByLabelText('About min remnant area (m²)'))
    expect(screen.getByRole('tooltip').textContent).toBe('A cut-off piece smaller than this is scrap, not a remnant. 0.4 m² suggested.')
  })
})

// CPP-ST-057 (CPP-D-112 a): Remnants from register list of one group (API mocked)
vi.mock('../../api/cutting-plan-plate-test', async orig => ({ ...(await orig<typeof import('../../api/cutting-plan-plate-test')>()), getPlateRemnants: vi.fn(async () => [
  { id: 1, offcutNo: 'R-001', widthMm: 500, lengthMm: 2000, areaM2: 1, available: 2, projectCode: 'P-TEST', zoneCode: 'Z1', reason: null },
  { id: 2, offcutNo: 'R-002', widthMm: 500, lengthMm: 2000, areaM2: 0.7, available: 1, projectCode: 'P-TEST', zoneCode: 'Z1', reason: 'Not a rectangle: 0.700 m² vs 500 x 2,000 = 1.000 m². The register does not keep the shape.' },
]) }))
describe('PlateSetup remnants from register (CPP-ST-057)', () => {
  const renderPicker = (onPicks = vi.fn(), picks: { id: number; offcutNo: string; widthMm: number; lengthMm: number; count: number }[] = []) => {
    const cfg = { ...emptyConfig(), stock: { 'HY370|12': [{ widthMm: 1524, lengthMm: 6000, use: true }] }, byThickness: { 12: { marginMm: 5, spacingMm: 5, kerfMm: 3 } }, remnantPicks: { 'HY370|12': picks } }
    render(<QueryClientProvider client={new QueryClient()}><PlateSetup groups={[GROUP]} cfg={cfg} machine={syncMachine(emptyMachineConfig(), [GROUP])} kerfError={false}
      onThickness={() => {}} onStock={() => {}} onPicks={onPicks} onMachine={() => {}} onRemnant={() => {}} /></QueryClientProvider>)
    return onPicks
  }
  it('no list until the link is opened; then the columns, the greyed reason and no count box on a greyed row', async () => {
    renderPicker()
    expect(screen.queryByTestId('remnants-HY370 12 mm')).toBeNull()
    fireEvent.click(screen.getByLabelText('Remnants from register for HY370 12 mm'))
    const table = await screen.findByTestId('remnants-HY370 12 mm')
    expect([...table.querySelectorAll('th')].map(h => h.textContent)).toEqual(['Offcut no.', 'Width × length (mm)', 'Area (m²)', 'Available', 'Project / zone', 'Count'])
    const ok = within(screen.getByTestId('remnant-R-001'))
    expect(ok.getByText('500 × 2,000')).toBeTruthy()
    expect(ok.getByText('1.000')).toBeTruthy()
    expect(ok.getByText('P-TEST / Z1')).toBeTruthy()
    expect(screen.getByTestId('remnant-reason-R-002').textContent).toBe('Not a rectangle: 0.700 m² vs 500 x 2,000 = 1.000 m². The register does not keep the shape.')
    expect(within(screen.getByTestId('remnant-R-002')).queryByRole('textbox')).toBeNull()
  })
  it('count 2 is picked; 3 of 2 shows Only 2 available and picks nothing', async () => {
    const onPicks = renderPicker()
    fireEvent.click(screen.getByLabelText('Remnants from register for HY370 12 mm'))
    const box = (await screen.findByLabelText('Count of R-001 for HY370 12 mm')) as HTMLInputElement
    fireEvent.change(box, { target: { value: '3' } })
    fireEvent.blur(box)
    expect(screen.getByRole('alert').textContent).toBe('Only 2 available')
    expect(onPicks).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '2' } })
    fireEvent.blur(box)
    expect(onPicks).toHaveBeenCalledWith('HY370|12', [{ id: 1, offcutNo: 'R-001', widthMm: 500, lengthMm: 2000, count: 2 }])
  })
})

describe('PlateSetup suggestion row (CPP-D-121 b)', () => {
  const sug = { 'HY370|12': { widthMm: 1524, lengthMm: 9000, steelSavedKg: 590 } }
  it('shows "Try 1,524 × 9,000: pairs fit, about 590 kg less steel" with one unticked box and an ⓘ tip; no row without a suggestion', () => {
    setup({ suggestions: sug })
    const row = screen.getByTestId('suggest-HY370 12 mm')
    expect(row.textContent).toBe('Try 1,524 × 9,000: pairs fit, about 590 kg less steel')
    expect((within(row).getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    fireEvent.mouseEnter(within(row).getByLabelText('About the suggested size for HY370 12 mm'))
    expect(screen.getByRole('tooltip').textContent).toContain('suggestion')
  })
  it('ticking adds the size to the checked sizes (use on); it is never added by itself', () => {
    const { onStock } = setup({ suggestions: sug })
    expect(onStock).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByTestId('suggest-HY370 12 mm')).getByRole('checkbox'))
    expect(onStock).toHaveBeenCalledWith('HY370|12', [{ widthMm: 1524, lengthMm: 9000, use: true }])
  })
  it('no suggestions prop: no row', () => {
    setup()
    expect(screen.queryByTestId('suggest-HY370 12 mm')).toBeNull()
  })
  it('the mode tip says least steel used, not plate area', () => {
    setup()
    fireEvent.mouseEnter(screen.getByLabelText('About nesting mode'))
    expect(screen.getByRole('tooltip').textContent).toContain('least steel used')
    expect(screen.getByRole('tooltip').textContent).not.toContain('least plate area')
  })
})

// CPP-ST-060: Advanced settings, collapsed; the fill buttons are gone
describe('PlateSetup Advanced settings (CPP-ST-060)', () => {
  const ST_GROUPS = [5, 12].map(t => ({ grade: 'HY370', thicknessMm: t, pieces: 4 }))
  const full = (extra: { t: number; gap?: boolean }[] = []) => {
    const ts = [...ST_GROUPS.map(g => g.thicknessMm), ...extra.map(e => e.t)]
    const byThickness: PlateConfig['byThickness'] = Object.fromEntries(ts.map(t => [t, { marginMm: 12.5, spacingMm: 7.5, kerfMm: 2.5 }]))
    const groups = [...ST_GROUPS, ...extra.map(e => ({ grade: 'HY370', thicknessMm: e.t, pieces: 1 }))]
    const stock = Object.fromEntries(groups.map(g => [`HY370|${g.thicknessMm}`, [{ widthMm: 1524, lengthMm: 6000, use: true }]]))
    return { groups, cfg: { ...emptyConfig(), byThickness, stock }, machine: syncMachine(emptyMachineConfig(), groups) }
  }
  const mount = (a: ReturnType<typeof full>, props: Partial<Parameters<typeof PlateSetup>[0]> = {}) =>
    render(<PlateSetup groups={a.groups} cfg={a.cfg} machine={a.machine} kerfError={false} onSquare={() => {}} onThickness={() => {}} onStock={() => {}} onMachine={() => {}} onRemnant={() => {}} {...props} />)
  const fields = () => screen.getByTestId('plate-settings').querySelectorAll('input[inputmode="decimal"]').length

  it('all filled: 0 value fields on the main screen, plain header and sub line; opening shows them all (2 thicknesses x 3 + 5 remnant + 1 square-up + 2 thicknesses x 3 machine = 18)', () => {
    mount(full())
    expect(fields()).toBe(0)
    expect(screen.getByTestId('advanced-toggle').textContent).toBe('Advanced settings')
    expect(screen.getByTestId('advanced-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByTestId('plate-settings').textContent).toContain('Filled with suggested values. Open to change them.')
    expect(screen.getByText('Nesting mode')).toBeTruthy()
    fireEvent.click(screen.getByTestId('advanced-toggle'))
    expect(fields()).toBe(18)
    expect(screen.getByTestId('plate-settings').textContent).not.toContain('Filled with suggested values')
  })

  it('the fill button, its tip and its note are gone', () => {
    mount(full())
    expect(screen.queryByTestId('fill-suggested')).toBeNull()
    expect(screen.queryByTestId('fill-note')).toBeNull()
    expect(screen.queryByText('Fill suggested values')).toBeNull()
  })

  it('machine-only gap (4.5 mm, no legacy value): warning in the fields, count in the header, stays closed', () => {
    mount(full([{ t: 4.5 }]))
    expect(screen.getByTestId('advanced-toggle').textContent).toBe('Advanced settings · 3 values need input')
    expect(screen.getByTestId('advanced-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(fields()).toBe(0)
    fireEvent.click(screen.getByTestId('advanced-toggle'))
    expect(screen.getByTestId('cut-feed-4.5-warn').textContent).toBe('No legacy value for 4.5 mm: type one')
  })

  it('a kerf the table lacks opens the section by itself, with the warnings; margin and spacing say Needs kerf first (18 mm: 16 mm has its CPP-D-122 kerf)', () => {
    const a = full([{ t: 18 }])
    a.cfg.byThickness[18] = { marginMm: null, spacingMm: null, kerfMm: null }
    mount(a, { kerfs: [] })
    expect(screen.getByTestId('advanced-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('kerf-18-warn').textContent).toBe('No kerf in the kerf table for 18 mm: type one')
    expect(screen.getByTestId('margin-18-warn').textContent).toBe('Needs kerf first')
    expect(screen.getByTestId('spacing-18-warn').textContent).toBe('Needs kerf first')
    expect(screen.getByTestId('advanced-toggle').textContent).toBe('Advanced settings · 6 values need input') // + 3 machine values: no legacy row for 18 mm
    expect(screen.queryByTestId('kerf-12-warn')).toBeNull()
  })

  it('kerf table failed: its own line; while it loads: spinner text, no warning, section closed', () => {
    const a = full([{ t: 16 }])
    a.cfg.byThickness[16] = { marginMm: null, spacingMm: null, kerfMm: null }
    const { unmount } = mount(a, { kerfs: 'error', kerfError: true })
    expect(screen.getByTestId('kerf-16-warn').textContent).toBe('Kerf table could not be loaded: type one')
    unmount()
    mount(a, { kerfLoading: true })
    expect(screen.getByTestId('advanced-toggle').textContent).toContain('Loading kerf values…')
    expect(screen.getByTestId('advanced-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('kerf-16-warn')).toBeNull()
  })

  it('the user can close it; it does not open again until a new gap appears', () => {
    const a = full([{ t: 16 }])
    a.cfg.byThickness[16] = { marginMm: null, spacingMm: null, kerfMm: null }
    const { rerender } = mount(a, { kerfs: [] })
    fireEvent.click(screen.getByTestId('advanced-toggle'))
    expect(screen.getByTestId('advanced-toggle').getAttribute('aria-expanded')).toBe('false')
    rerender(<PlateSetup groups={a.groups} cfg={{ ...a.cfg }} machine={a.machine} kerfError={false} kerfs={[]} onSquare={() => {}} onThickness={() => {}} onStock={() => {}} onMachine={() => {}} onRemnant={() => {}} />)
    expect(screen.getByTestId('advanced-toggle').getAttribute('aria-expanded')).toBe('false')
  })
})
