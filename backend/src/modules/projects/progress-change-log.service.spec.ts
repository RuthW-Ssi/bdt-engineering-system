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

  it('null row (no progress yet) diffs against field-kind defaults, not against null wholesale', () => {
    // fab stage/pcs default to 0, payment_status defaults to "Not Disbursed"
    expect(svc.computeDiff(null, { 'stage:1': 0 })).toEqual([]) // matches default, no-op
    expect(svc.computeDiff(null, { 'stage:1': 10 })).toEqual([{ field: 'stage:1', old: 0, new: 10 }])
    expect(svc.computeDiff(null, { payment_status: 'Not Disbursed' })).toEqual([])
    expect(svc.computeDiff(null, { payment_status: 'Paid' })).toEqual([{ field: 'payment_status', old: 'Not Disbursed', new: 'Paid' }])
  })

  it('explicit null on a nullable field (date/weight) is a real change, not a no-op', () => {
    const current = { plan_load_date: new Date('2026-07-01') }
    expect(svc.computeDiff(current, { plan_load_date: null })).toEqual([{ field: 'plan_load_date', old: '2026-07-01', new: null }])
  })

  it('dates normalize to YYYY-MM-DD regardless of Date vs string input, so equal dates never false-diff', () => {
    const current = { plan_load_date: new Date('2026-07-01T00:00:00.000Z') }
    expect(svc.computeDiff(current, { plan_load_date: new Date('2026-07-01') })).toEqual([])
  })

  it('multiple changed fields all appear, unchanged fields do not', () => {
    const diff = svc.computeDiff({ 'stage:1': 50, 'stage:2': 10, payment_status: 'Not Disbursed' }, { 'stage:1': 80, 'stage:2': 10, payment_status: 'Paid' })
    expect(diff).toEqual([
      { field: 'stage:1', old: 50, new: 80 },
      { field: 'payment_status', old: 'Not Disbursed', new: 'Paid' },
    ])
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

  it('parses each field kind back to its typed value', () => {
    expect(svc.coerceForWrite('stage:1', '80')).toBe(80)
    expect(svc.coerceForWrite('loaded_pcs', '4')).toBe(4)
    expect(svc.coerceForWrite('payment_status', 'Paid')).toBe('Paid')
    expect(svc.coerceForWrite('plan_load_date', '2026-07-01')).toEqual(new Date('2026-07-01'))
  })

  it('null stored value stays null (clears the field on rollback)', () => {
    expect(svc.coerceForWrite('plan_load_date', null)).toBeNull()
  })
})

describe('ProgressChangeLogService — stage fields', () => {
  const svc = new ProgressChangeLogService({} as any)

  it('a stage value over no row diffs against 0', () => {
    expect(svc.computeDiff(null, { 'stage:3': 50 })).toEqual([{ field: 'stage:3', old: 0, new: 50 }])
  })

  it('a stage value missing from the current view counts as 0', () => {
    expect(svc.computeDiff({ loaded_pcs: 1 }, { 'stage:3': 0 })).toEqual([])
    expect(svc.computeDiff({ 'stage:3': 50 }, { 'stage:3': 50 })).toEqual([])
  })

  it('an old fixed-column name is no longer an auditable field', () => {
    expect(svc.computeDiff({ cut: 10 }, { cut: 90 })).toEqual([])
  })

  it('coerces a stored stage value back to a clamped percent', () => {
    expect(svc.coerceForWrite('stage:5', '140')).toBe(100)
    expect(svc.coerceForWrite('stage:5', '40')).toBe(40)
  })
})

describe('ProgressChangeLogService — view with stage values but no fixed row', () => {
  const svc = new ProgressChangeLogService({} as any)
  it('a fixed field missing from the view diffs against its default, not null', () => {
    expect(svc.computeDiff({ 'stage:3': 50 }, { payment_status: 'Not Disbursed', loaded_pcs: 0, plan_load_date: null })).toEqual([])
    expect(svc.computeDiff({ 'stage:3': 50 }, { loaded_pcs: 2 })).toEqual([{ field: 'loaded_pcs', old: 0, new: 2 }])
  })
})
