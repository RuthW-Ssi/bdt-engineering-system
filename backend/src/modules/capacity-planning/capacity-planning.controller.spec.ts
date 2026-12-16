import 'reflect-metadata'
import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { PERMISSION_KEY } from '../../common/decorators/permission.decorator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { ALL_MODULES, ALWAYS_VIEW_MODULES, CUSTOMER_VIEW_MODULES } from '../../common/permissions/permission-modules'
import { CapacityPlanningController } from './capacity-planning.controller'
import { CreateScenarioDto, PutCapacityDto, PutDecisionsDto, UpdateDemandLineDto } from './dto/capacity-planning.dto'

/* eslint-disable @typescript-eslint/no-explicit-any */
const EXPECTED: Record<string, string> = {
  stages: 'view', params: 'view', vendors: 'view', createVendor: 'update', updateVendor: 'update',
  list: 'view', create: 'create', copy: 'create', get: 'view', update: 'update', deleteScenario: 'delete',
  approve: 'delete', archive: 'delete', importDemand: 'create', demand: 'view', createLine: 'create', updateLine: 'update',
  deleteLine: 'delete', capacity: 'view', putCapacity: 'update', load: 'view', decisions: 'view', putDecisions: 'update',
  autoSuggest: 'update', outsource: 'view', compare: 'view', history: 'view',
}

describe('CapacityPlanningController', () => {
  it('class has JWT + permission guards', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CapacityPlanningController)).toEqual([JwtAuthGuard, PermissionGuard])
  })
  it('every route carries @RequiresPermission(capacity-planning, …) as planned; approve / archive need delete', () => {
    const methods = Object.getOwnPropertyNames(CapacityPlanningController.prototype).filter(m => m !== 'constructor')
    expect(methods.sort()).toEqual(Object.keys(EXPECTED).sort())
    for (const m of methods) {
      expect([m, Reflect.getMetadata(PERMISSION_KEY, (CapacityPlanningController.prototype as any)[m])]).toEqual([m, { module: 'capacity-planning', action: EXPECTED[m] }])
    }
  })
  it('capacity-planning is a gated module: not always-view, not for customers', () => {
    expect(ALL_MODULES).toContain('capacity-planning')
    expect(ALWAYS_VIEW_MODULES).not.toContain('capacity-planning')
    expect(CUSTOMER_VIEW_MODULES).not.toContain('capacity-planning')
  })
})

describe('DTO validation (as main.ts)', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true })
  const body = (metatype: any): ArgumentMetadata => ({ type: 'body', metatype })
  const bad = (v: unknown, t: any) => expect(pipe.transform(v, body(t))).rejects.toBeInstanceOf(BadRequestException)

  it('capacity row without basis / source_ref, or RATE without factors → 400', async () => {
    await bad({ rows: [{ stage_id: 1, method: 'DIRECT', direct_ton: 100 }] }, PutCapacityDto)
    await bad({ rows: [{ stage_id: 1, method: 'DIRECT', direct_ton: 100, basis: 'ACTUAL', source_ref: '  ' }] }, PutCapacityDto)
    await bad({ rows: [{ stage_id: 1, method: 'RATE', rate_kg_h: 900, basis: 'ACTUAL', source_ref: 'x' }] }, PutCapacityDto)
    await bad({ rows: [{ stage_id: 1, method: 'DIRECT', direct_ton: 1, basis: 'GUESS', source_ref: 'x' }] }, PutCapacityDto)
    const ok = await pipe.transform({ rows: [{ stage_id: 1, method: 'DIRECT', direct_ton: 130, basis: 'QUOTE', source_ref: 'CapEx 2027 p.3' }, { stage_id: 2, remove: true }] }, body(PutCapacityDto))
    expect(ok.rows).toHaveLength(2)
  })
  it('decision pct 0–100, preset from the list, period ALL or YYYY-MM', async () => {
    await bad({ rows: [{ line_id: 1, stage_id: 1, inhouse_pct: 101 }] }, PutDecisionsDto)
    await bad({ rows: [{ line_id: 1, stage_id: 1, inhouse_pct: 50, period: '2027-13' }] }, PutDecisionsDto)
    await bad({ presets: [{ line_id: 1, preset: 'HALF' }] }, PutDecisionsDto)
    await expect(pipe.transform({ presets: [{ line_id: 1, preset: 'KIT_OUT' }] }, body(PutDecisionsDto))).resolves.toBeTruthy()
  })
  it('scenario: year required, plant code format, offset 0–12; line: stage profile from the list', async () => {
    await bad({ name: 'x' }, CreateScenarioDto)
    await bad({ name: 'x', year: 2027, plant: 'bif!' }, CreateScenarioDto)
    await bad({ name: 'x', year: 2027, prod_offset_months: 13 }, CreateScenarioDto)
    await bad({ stage_profile: 'BU' }, UpdateDemandLineDto)
    const ok = await pipe.transform({ name: ' S1 ', year: 2027, unknown_field: 1 }, body(CreateScenarioDto))
    expect(ok).toEqual(expect.objectContaining({ name: 'S1', year: 2027 }))
    expect(ok.unknown_field).toBeUndefined()
  })
})
