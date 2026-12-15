import { vi } from 'vitest'
import { rollbackProgressBatch } from './projectProgress'

const post = vi.fn()
vi.mock('./client', () => ({ apiClient: { post: (...a: unknown[]) => post(...a) } }))

// 2026-12-03 — a `null` body went out as JSON "null", which the backend's
// JSON parser rejects (400 "Unexpected token 'n'"), so Rollback never worked.
describe('rollbackProgressBatch', () => {
  beforeEach(() => post.mockReset().mockResolvedValue({ data: { conflicts: [], newBatchId: 1 } }))

  it('sends an empty object body, not null', async () => {
    await rollbackProgressBatch('0X220', 7, false)
    expect(post).toHaveBeenCalledWith('/projects/0X220/progress/history/7/rollback', {}, { params: undefined })
  })

  it('passes force=true as a query param', async () => {
    await rollbackProgressBatch('0X220', 7, true)
    expect(post).toHaveBeenCalledWith('/projects/0X220/progress/history/7/rollback', {}, { params: { force: 'true' } })
  })
})
