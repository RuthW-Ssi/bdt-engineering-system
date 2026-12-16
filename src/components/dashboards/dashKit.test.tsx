import { render, screen } from '@testing-library/react'
import { Bars, KpiCard, Lines, StackedBars, StatusChip } from './dashKit'
import { orDash } from './dashFormat'

describe('dashKit', () => {
  it('orDash renders null as "–" and keeps 0', () => {
    expect(orDash(null, String)).toBe('–')
    expect(orDash(undefined, String)).toBe('–')
    expect(orDash(0, String)).toBe('0')
  })

  it('StatusChip always carries text', () => {
    render(<StatusChip state="bad" text="ไม่มีงบ" />)
    expect(screen.getByText('ไม่มีงบ')).toHaveAttribute('data-state', 'bad')
  })

  it('KpiCard shows value, sub and question badge', () => {
    render(<KpiCard label="กำหนดการ" value="–" sub="SPI รอแผน baseline" q="4" status="na" />)
    expect(screen.getByText('–')).toBeInTheDocument()
    expect(screen.getByText('SPI รอแผน baseline')).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()
  })

  it('Bars with one null value draws n-1 rects and has an aria-label', () => {
    const { container } = render(<Bars ariaLabel="กราฟ" data={[{ label: 'a', value: 10 }, { label: 'b', value: null }, { label: 'c', value: 5 }]} />)
    expect(container.querySelectorAll('rect')).toHaveLength(2)
    expect(screen.getByRole('img', { name: 'กราฟ' })).toBeInTheDocument()
  })

  it('charts with no data say so instead of drawing', () => {
    const a = render(<Bars ariaLabel="x" data={[{ label: 'a', value: null }]} />)
    expect(a.getByText('ยังไม่มีข้อมูล')).toBeInTheDocument()
    a.unmount()
    const b = render(<Lines ariaLabel="y" labels={['1', '2']} series={[{ name: 's', color: '#000', points: [null, null] }]} />)
    expect(b.getByText('ยังไม่มีข้อมูล')).toBeInTheDocument()
    b.unmount()
    const c = render(<StackedBars ariaLabel="z" labels={['1']} stacks={[{ name: 's', color: '#000', values: [null] }]} />)
    expect(c.getByText('ยังไม่มีข้อมูล')).toBeInTheDocument()
  })

  it('Lines breaks the line at a null point', () => {
    const { container } = render(<Lines ariaLabel="l" labels={['1', '2', '3', '4', '5']} series={[{ name: 's', color: '#000', points: [1, 2, null, 3, 4] }]} />)
    expect(container.querySelectorAll('polyline')).toHaveLength(2)
    expect(container.querySelectorAll('circle')).toHaveLength(4)
  })

  it('StackedBars skips null parts', () => {
    const { container } = render(<StackedBars ariaLabel="s" labels={['a']} stacks={[{ name: 'x', color: '#111', values: [3] }, { name: 'y', color: '#222', values: [null] }]} />)
    expect(container.querySelectorAll('rect')).toHaveLength(1)
  })
})
