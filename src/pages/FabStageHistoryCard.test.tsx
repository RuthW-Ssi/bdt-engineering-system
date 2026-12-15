import { render, fireEvent, screen } from '@testing-library/react'
import { FabStageHistoryCard } from './ProjectProgressHistory'

const changes = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, at: '2026-12-08T06:00:00Z', by: 'Tao', action: 'add', stage: null, old: null, new: `S${i + 1}` }))
vi.mock('../hooks/useProjectProgress', () => ({
  useFabStageHistory: () => ({ data: changes, isLoading: false }),
  useProgressHistory: () => ({}), useProgressHistoryBatch: () => ({}), useRollbackProgressBatch: () => ({}), useStageLabels: () => undefined,
}))

// Review M8: a long stage history shows the latest 20 first.
it('shows the latest 20 changes and a button for the rest', () => {
  render(<FabStageHistoryCard code="0X999" />)
  expect(screen.getAllByText(/Added stage/)).toHaveLength(20)
  fireEvent.click(screen.getByRole('button', { name: 'Show all 25' }))
  expect(screen.getAllByText(/Added stage/)).toHaveLength(25)
})
