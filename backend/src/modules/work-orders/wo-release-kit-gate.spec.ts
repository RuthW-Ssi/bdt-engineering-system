import { ConflictException } from '@nestjs/common'
import { WorkOrdersService } from './work-orders.service'

// Part Production P2 — the kit gate hook in transition('release'): runs inside the tx before the status claim,
// attaches kit_gate to the response only when the gate ran, and a 409 from the gate leaves the WO untouched.
function setup(gate: { checkRelease: jest.Mock } | undefined) {
  const wo: any = { id: 1, status: 'NOT_STARTED' }
  const order: string[] = []
  const prisma: any = {
    work_order: {
      findUnique: jest.fn(async () => wo),
      updateMany: jest.fn(async ({ where, data }: any) => {
        order.push('claim')
        if (wo.status !== where.status) return { count: 0 }
        Object.assign(wo, data)
        return { count: 1 }
      }),
    },
    work_order_event: { create: jest.fn() },
  }
  prisma.$transaction = jest.fn(async (cb: any) => cb(prisma))
  if (gate) gate.checkRelease.mockImplementation(async () => { order.push('gate'); return (gate as any).result?.() ?? null })
  const svc = new WorkOrdersService(prisma, {} as any, {} as any, undefined, undefined, gate as any)
  jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 1, wo_code: 'WO-1' } as any)
  return { svc, prisma, wo, order }
}

describe('WorkOrdersService.transition(release) — kit gate hook', () => {
  it('no KitGateService (unit wiring) → unchanged behaviour', async () => {
    const { svc, wo } = setup(undefined)
    expect(await svc.transition(1, 'release', {}, 'tester')).toEqual({ id: 1, wo_code: 'WO-1' })
    expect(wo.status).toBe('RELEASED')
  })

  it('gate OFF (null) → response exactly as before; gate called with tx, reason, actor, before the claim', async () => {
    const gate = { checkRelease: jest.fn() }
    const { svc, prisma, order } = setup(gate)
    const out = await svc.transition(1, 'release', { kit_override_reason: 'long enough reason' }, 'tester', { sub: 3, role: 'user' })
    expect(out).toEqual({ id: 1, wo_code: 'WO-1' })
    expect(gate.checkRelease).toHaveBeenCalledWith(prisma, 1, { override_reason: 'long enough reason', user: { sub: 3, role: 'user' }, userName: 'tester' })
    expect(order).toEqual(['gate', 'claim'])
  })

  it('WARN outcome → kit_gate in the response', async () => {
    const gate: any = { checkRelease: jest.fn(), result: () => ({ mode: 'WARN', stage: 'BU', result: 'WARN', marks: [], shortages: [{ assembly_mark: 'A1', need: 2, issued: 1, released: 0 }], overridden: false, override_reason: null }) }
    const { svc } = setup(gate)
    expect(await svc.transition(1, 'release', {}, 'tester', { sub: 3, role: 'user' })).toEqual({
      id: 1, wo_code: 'WO-1',
      kit_gate: { mode: 'WARN', stage: 'BU', result: 'WARN', shortages: [{ assembly_mark: 'A1', need: 2, issued: 1, released: 0 }], overridden: false, override_reason: null },
    })
  })

  it('BLOCK 409 from the gate → status not claimed', async () => {
    const gate: any = { checkRelease: jest.fn(), result: () => { throw new ConflictException({ code: 'KIT_GATE' }) } }
    const { svc, wo, order } = setup(gate)
    await expect(svc.transition(1, 'release', {}, 'tester')).rejects.toBeInstanceOf(ConflictException)
    expect(order).toEqual(['gate'])
    expect(wo.status).toBe('NOT_STARTED')
  })

  it('other actions never call the gate', async () => {
    const gate = { checkRelease: jest.fn() }
    const { svc, wo } = setup(gate)
    wo.status = 'RELEASED'
    await svc.transition(1, 'hold', { reason: 'x' }, 'tester')
    expect(gate.checkRelease).not.toHaveBeenCalled()
  })
})
