import { ForbiddenException } from '@nestjs/common'
import { lastValueFrom, of } from 'rxjs'
import { CustomerScopeInterceptor } from './customer-scope.interceptor'
import { CUSTOMER_ACCESS_KEY, type CustomerAccessOptions } from './customer-accessible.decorator'
import { ProjectsController } from '../../modules/projects/projects.controller'

/* eslint-disable @typescript-eslint/no-explicit-any */

function run(opts: CustomerAccessOptions | undefined, method = 'GET', body: unknown = [{ title: 'Manual', write_date: 'x' }]) {
  const prisma = { res_users: { findUnique: jest.fn().mockResolvedValue({ user_type: 'customer', partner_id: 6 }) } }
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(opts) }
  const interceptor = new CustomerScopeInterceptor(reflector as never, {} as never, prisma as never)
  const req = { method, user: { sub: 36 }, params: {}, query: {}, headers: {} }
  const ctx = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => null,
    getClass: () => null,
  }
  return interceptor.intercept(ctx as never, { handle: () => of(body) }).then(lastValueFrom)
}

describe('CustomerScopeInterceptor — global routes (Document Center)', () => {
  it('lets a customer GET a global route without any project scope, dates stripped', async () => {
    await expect(run({ global: true })).resolves.toEqual([{ title: 'Manual' }])
  })

  it('still blocks writes on a global route', async () => {
    await expect(run({ global: true }, 'POST')).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('still requires a project scope on non-global routes', async () => {
    await expect(run({})).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('still default-denies routes without @CustomerAccessible', async () => {
    await expect(run(undefined)).rejects.toBeInstanceOf(ForbiddenException)
  })
})

// Progress stages: kg stage values are weights by another name; the history endpoints are not customer routes.
describe('CustomerScopeInterceptor — progress stages', () => {
  function runProject(body: unknown) {
    const prisma = {
      res_users: { findUnique: jest.fn().mockResolvedValue({ user_type: 'customer', partner_id: 6 }) },
      project: { findUnique: jest.fn().mockResolvedValue({ customer_id: 6 }) },
      project_fab_stage: { findMany: jest.fn().mockResolvedValue([{ id: 3 }]) },
    }
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue({}) }
    const interceptor = new CustomerScopeInterceptor(reflector as never, {} as never, prisma as never)
    const req = { method: 'GET', user: { sub: 36 }, params: { project_code: '0X220' }, query: {}, headers: {} }
    const ctx = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req }), getHandler: () => null, getClass: () => null }
    return interceptor.intercept(ctx as never, { handle: () => of(body) }).then(lastValueFrom).then(r => ({ r, prisma }))
  }

  it('strips the project\'s kg stage keys, phase dates, kg_over and held_kg from the response, keeps pct / pcs', async () => {
    const { r, prisma } = await runProject([{ mark: 'A', weight_kg: 5, 'stage:1': 40, 'stage:3': 80, 'stage:4': 2, 'phase:1:plan': 'x', kg_over: {}, held_kg: 3 }])
    expect(r).toEqual([{ mark: 'A', 'stage:1': 40, 'stage:4': 2 }])
    expect(prisma.project_fab_stage.findMany).toHaveBeenCalledWith({ where: { input_type: 'kg', project: { project_code: '0X220' } }, select: { id: true } })
  })

  it.each([
    'getProgressHistory', 'getProgressHistoryUsers', 'getProgressHistoryBatch', 'getAssemblyProgressHistory', 'rollbackProgressBatch', 'getProgressStageHistory',
  ])('%s is not @CustomerAccessible, so customers get 403', (name) => {
    const handler = (ProjectsController.prototype as any)[name]
    expect(handler).toBeDefined()
    expect(Reflect.getMetadata(CUSTOMER_ACCESS_KEY, handler)).toBeUndefined()
  })

  it('a history route (no @CustomerAccessible metadata) is denied to a customer', async () => {
    await expect(run(undefined)).rejects.toBeInstanceOf(ForbiddenException)
  })
})
