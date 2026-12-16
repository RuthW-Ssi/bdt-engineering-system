import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CostImportPanel } from './CostImportPanel'

const projectCosts = vi.fn()
vi.mock('../../hooks/useCosts', () => ({
  useCostBatches: () => ({ data: [] }),
  useProjectCosts: () => projectCosts(),
  usePostCostBatch: () => ({ mutateAsync: vi.fn() }),
  useRevertCostBatch: () => ({ mutateAsync: vi.fn() }),
  useUploadCostFile: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('../../hooks/useProjects', () => ({
  useAllProjects: () => ({ data: [{ id: 9, project_code: '0X999', name: 'No cost yet' }] }),
}))
vi.mock('../../hooks/usePermission', () => ({ usePermission: () => true }))
vi.mock('../ui/ConfirmDialog', () => ({ useConfirm: () => vi.fn() }))
vi.mock('./AliasCard', () => ({ AliasCard: () => null }))

describe('CostImportPanel project selector', () => {
  it('lists projects with no cost, without calling the cost list', () => {
    render(<CostImportPanel />)
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'PURCHASE' } })
    expect(screen.getByText('0X999 No cost yet')).toBeTruthy()
    expect(projectCosts).not.toHaveBeenCalled()
  })
})

describe('CostImportPanel PURCHASE source', () => {
  it('offers Oracle as the default source and Material Progress as the alternative', () => {
    render(<CostImportPanel />)
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'PURCHASE' } })
    const source = screen.getByLabelText('ชนิดไฟล์') as HTMLSelectElement
    expect(source.value).toBe('ORACLE')
    expect([...source.options].map(o => o.value)).toEqual(['ORACLE', 'MATERIAL_PROGRESS'])
    expect(screen.getAllByText('ยอดผูกพันจัดซื้อ (PO + PR)').length).toBeGreaterThan(0)
  })
})
