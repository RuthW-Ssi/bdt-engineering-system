import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { JunctionMismatchModal } from './JunctionMismatchModal'

function renderModal(asm: string[], parts: string[]) {
  const onCancel = vi.fn()
  const onEnterManually = vi.fn()
  render(<JunctionMismatchModal mismatch={{ unmatchedAssemblyMarks: asm, unmatchedPartMarks: parts }} onCancel={onCancel} onEnterManually={onEnterManually} />)
  return { onCancel, onEnterManually }
}

describe('JunctionMismatchModal (2026-12-10)', () => {
  it('parts only: title, hint, Cancel and Enter parts manually — never Upload anyway', () => {
    const { onCancel, onEnterManually } = renderModal([], ['p10', 'p11'])
    expect(screen.getByText("Can't upload: 2 parts not in the Part List")).toBeInTheDocument()
    expect(screen.getByText('Saving without them leaves assemblies with missing parts.')).toBeInTheDocument()
    expect(screen.queryByText('Upload anyway')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Enter parts manually'))
    fireEvent.click(screen.getByText('Cancel'))
    expect(onEnterManually).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
  it('singular title for one part', () => {
    renderModal([], ['p10'])
    expect(screen.getByText("Can't upload: 1 part not in the Part List")).toBeInTheDocument()
  })
  it('any unmatched assembly: Cancel only, the parts are listed for information', () => {
    renderModal(['Z1', 'Z2'], ['p10'])
    expect(screen.getByText("Can't upload: 2 assemblies not in the Assembly List")).toBeInTheDocument()
    expect(screen.getByText('Assembly marks in the Assembly Part List but not in the Assembly List')).toBeInTheDocument()
    expect(screen.getByText('Z1, Z2')).toBeInTheDocument()
    expect(screen.getByText('p10')).toBeInTheDocument()
    expect(screen.getByText('Fix the files and upload again.')).toBeInTheDocument()
    expect(screen.queryByText('Enter parts manually')).not.toBeInTheDocument()
    expect(screen.queryByText('Upload anyway')).not.toBeInTheDocument()
    expect(screen.getByText('Cancel')).toBeInTheDocument()
  })
  it('long lists are cut at 20 with a count', () => {
    renderModal([], Array.from({ length: 23 }, (_, i) => `p${i}`))
    expect(screen.getByText('(+3 more)', { exact: false })).toBeInTheDocument()
  })
})
