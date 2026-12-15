import { ProgressChangeLogService } from './progress-change-log.service'

/* eslint-disable @typescript-eslint/no-explicit-any */
function makeTx(overrides: Record<string, unknown> = {}) {
  return {
    progress_change_batch: { create: jest.fn().mockResolvedValue({ id: 1 }) },
    progress_change_entry: { createMany: jest.fn() },
    ...overrides,
  } as unknown as any
}

describe('ProgressChangeLogService.computeDiff', () => {
  const svc = new ProgressChangeLogService({} as any)

  it('omitted (undefined) fields produce no entry', () => {
    expect(svc.computeDiff({ 'stage:1': 50 }, { 'stage:1': undefined })).toEqual([])
  })

  it('a value equal to current produces no entry', () => {
    expect(svc.computeDiff({ 'stage:1': 50 }, { 'stage:1': 50 })).toEqual([])
  })

  it('a genuinely different value produces one normalized entry', () => {
    expect(svc.computeDiff({ 'stage:1': 50 }, { 'stage:1': 80 })).toEqual([{ field: 'stage:1', old: 50, new: 80 }])
  })

  it('null row (no progress yet) diffs against the stage default, not against null wholesale', () => {
    expect(svc.computeDiff(null, { 'stage:1': 0 })).toEqual([]) // matches default, no-op
    expect(svc.computeDiff(null, { 'stage:1': 10 })).toEqual([{ field: 'stage:1', old: 0, new: 10 }])
  })

  it('explicit null on a date is a real change, not a no-op', () => {
    const current = { 'phase:3:plan': new Date('2026-07-01') }
    expect(svc.computeDiff(current, { 'phase:3:plan': null })).toEqual([{ field: 'phase:3:plan', old: '2026-07-01', new: null }])
  })

  it('dates normalize to YYYY-MM-DD regardless of Date vs string input, so equal dates never false-diff', () => {
    const current = { 'phase:3:plan': new Date('2026-07-01T00:00:00.000Z') }
    expect(svc.computeDiff(current, { 'phase:3:plan': new Date('2026-07-01') })).toEqual([])
  })

  it('multiple changed fields all appear, unchanged fields do not', () => {
    const diff = svc.computeDiff({ 'stage:1': 50, 'stage:2': 10 }, { 'stage:1': 80, 'stage:2': 10, 'phase:1:actual': new Date('2026-12-01') })
    expect(diff).toEqual([
      { field: 'stage:1', old: 50, new: 80 },
      { field: 'phase:1:actual', old: null, new: '2026-12-01' },
    ])
  })

  it('kg diffs at 3 decimals; a status diffs against its first value when no row exists', () => {
    const types = new Map<number, any>([
      [7, { input_type: 'kg', status_values: [], status_done: null, phase_id: 2 }],
      [8, { input_type: 'status', status_values: ['Open', 'Done'], status_done: 'Done', phase_id: 2 }],
    ])
    expect(svc.computeDiff({ 'stage:7': 10.0004 }, { 'stage:7': 10 }, types)).toEqual([])
    expect(svc.computeDiff(null, { 'stage:7': 12.34567 }, types)).toEqual([{ field: 'stage:7', old: 0, new: 12.346 }])
    expect(svc.computeDiff(null, { 'stage:8': 'Open' }, types)).toEqual([])
    expect(svc.computeDiff(null, { 'stage:8': 'Done' }, types)).toEqual([{ field: 'stage:8', old: 'Open', new: 'Done' }])
  })
})

describe('ProgressChangeLogService.logBatch', () => {
  const svc = new ProgressChangeLogService({} as any)

  it('skips creating a batch entirely when every row has an empty diff', async () => {
    const tx = makeTx()
    const result = await svc.logBatch(tx, {
      projectId: 1, source: 'import', userId: 1,
      rows: [{ assemblyId: 1, diff: [] }, { assemblyId: 2, diff: [] }],
    })
    expect(result.batchId).toBeNull()
    expect(tx.progress_change_batch.create).not.toHaveBeenCalled()
  })

  it('creates a batch + entries only for rows with a non-empty diff', async () => {
    const tx = makeTx()
    const result = await svc.logBatch(tx, {
      projectId: 1, source: 'manual_edit', userId: 7,
      rows: [
        { assemblyId: 1, diff: [{ field: 'stage:1', old: 0, new: 50 }] },
        { assemblyId: 2, diff: [] },
      ],
    })
    expect(result.batchId).toBe(1)
    expect(tx.progress_change_batch.create).toHaveBeenCalledWith({
      data: { project_id: 1, source: 'manual_edit', file_name: null, rolled_back_batch_id: null, create_uid: 7 },
    })
    const createManyArg = tx.progress_change_entry.createMany.mock.calls[0][0]
    expect(createManyArg.data).toEqual([{ batch_id: 1, assembly_id: 1, field: 'stage:1', old_value: '0', new_value: '50' }])
  })

  it('alwaysCreateBatch forces a batch row even with zero entries (rollback tracking requirement)', async () => {
    const tx = makeTx()
    const result = await svc.logBatch(tx, {
      projectId: 1, source: 'rollback', rolledBackBatchId: 3, userId: 1,
      rows: [{ assemblyId: 1, diff: [] }],
      alwaysCreateBatch: true,
    })
    expect(result.batchId).toBe(1)
    expect(tx.progress_change_batch.create).toHaveBeenCalledWith({
      data: { project_id: 1, source: 'rollback', file_name: null, rolled_back_batch_id: 3, create_uid: 1 },
    })
    expect(tx.progress_change_entry.createMany).not.toHaveBeenCalled()
  })
})

describe('ProgressChangeLogService.coerceForWrite', () => {
  const svc = new ProgressChangeLogService({} as any)
  const types = new Map<number, any>([
    [1, { input_type: 'pct', status_values: [], status_done: null, phase_id: 1 }],
    [2, { input_type: 'pcs', status_values: [], status_done: null, phase_id: 3 }],
    [3, { input_type: 'kg', status_values: [], status_done: null, phase_id: 2 }],
    [4, { input_type: 'status', status_values: ['Open', 'Done'], status_done: 'Done', phase_id: 4 }],
  ])

  it('parses each field kind back to its typed value', () => {
    expect(svc.coerceForWrite('stage:1', '80', types)).toBe(80)
    expect(svc.coerceForWrite('stage:2', '4', types)).toBe(4)
    expect(svc.coerceForWrite('stage:3', '12.5', types)).toBe(12.5)
    expect(svc.coerceForWrite('stage:4', 'Done', types)).toBe('Done')
    expect(svc.coerceForWrite('phase:3:plan', '2026-07-01')).toEqual(new Date('2026-07-01'))
  })

  it('clamps a percent to 0..100', () => {
    expect(svc.coerceForWrite('stage:1', '140', types)).toBe(100)
  })

  it('a null stored value clears a date and a status, and is 0 for numbers', () => {
    expect(svc.coerceForWrite('phase:3:plan', null)).toBeNull()
    expect(svc.coerceForWrite('stage:4', null, types)).toBeNull()
    expect(svc.coerceForWrite('stage:3', null, types)).toBe(0)
  })
})

describe('ProgressChangeLogService — only config fields are auditable', () => {
  const svc = new ProgressChangeLogService({} as any)
  it('an old fixed-column name is not an auditable field', () => {
    expect(svc.computeDiff({ cut: 10 }, { cut: 90 })).toEqual([])
    expect(svc.computeDiff(null, { payment_status: 'Paid' })).toEqual([])
  })
})
