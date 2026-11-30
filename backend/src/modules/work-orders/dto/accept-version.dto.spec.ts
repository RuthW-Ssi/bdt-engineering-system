import 'reflect-metadata' // @Type() needs it; the Nest app loads it via @nestjs/core
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { AcceptVersionDto } from './accept-version.dto'

// Same options as the global ValidationPipe in main.ts (whitelist + transform).
async function errorsOf(body: object): Promise<string[]> {
  const errs = await validate(plainToInstance(AcceptVersionDto, body), { whitelist: true })
  const flat = (e: (typeof errs)[number], path = ''): string[] => {
    const here = path ? `${path}.${e.property}` : e.property
    return [...Object.keys(e.constraints ?? {}).map((c) => `${here}:${c}`), ...(e.children ?? []).flatMap((c) => flat(c, here))]
  }
  return errs.flatMap((e) => flat(e))
}

// Security review 2026-11-30 F-3: bound qty_by_wo so a bad request is a 400, not a slow lookup or a Decimal overflow 500.
describe('AcceptVersionDto qty_by_wo bounds', () => {
  it('accepts a normal accept body', async () => {
    expect(await errorsOf({ bom_assembly_id: 100, target_assembly_id: 200, qty_by_wo: [{ work_order_id: 1, qty: 8 }] })).toEqual([])
  })

  it('rejects a qty above 99,999,999 (qty_planned is Decimal(12,3))', async () => {
    expect(await errorsOf({ bom_assembly_id: 100, qty_by_wo: [{ work_order_id: 1, qty: 1e13 }] })).toContain('qty_by_wo.0.qty:max')
  })

  it('rejects more than 200 entries', async () => {
    const qty_by_wo = Array.from({ length: 201 }, (_, i) => ({ work_order_id: i + 1, qty: 1 }))
    expect(await errorsOf({ bom_assembly_id: 100, qty_by_wo })).toContain('qty_by_wo:arrayMaxSize')
  })
})
