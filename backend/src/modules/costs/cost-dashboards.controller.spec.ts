import 'reflect-metadata'
import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { PERMISSION_KEY } from '../../common/decorators/permission.decorator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { CostDashboardsController, CostPurchasesController } from './cost-dashboards.controller'
import { DashboardMonthQueryDto } from './dto/dashboards.dto'

describe('cost dashboards controllers', () => {
  const routes: [Function, string][] = [
    [CostDashboardsController, 'completeness'], [CostDashboardsController, 'production'],
    [CostDashboardsController, 'portfolio'], [CostPurchasesController, 'purchases'],
  ]

  it.each(routes)('%p.%s requires JWT + costs:view', (ctrl, method) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, ctrl)).toEqual([JwtAuthGuard, PermissionGuard])
    expect(Reflect.getMetadata(PERMISSION_KEY, (ctrl as any).prototype[method])).toEqual({ module: 'costs', action: 'view' })
  })

  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true }) // as main.ts
  const meta: ArgumentMetadata = { type: 'query', metatype: DashboardMonthQueryDto }

  it('month=2026-13 → 400', async () => {
    await expect(pipe.transform({ month: '2026-13' }, meta)).rejects.toBeInstanceOf(BadRequestException)
    await expect(pipe.transform({ month: '2026-1' }, meta)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('month optional; 2026-11 accepted', async () => {
    await expect(pipe.transform({}, meta)).resolves.toEqual({})
    await expect(pipe.transform({ month: '2026-11' }, meta)).resolves.toEqual({ month: '2026-11' })
  })

  it('routes delegate to the service', async () => {
    const svc = { completeness: jest.fn(), production: jest.fn(), portfolio: jest.fn(), purchases: jest.fn() }
    const c = new CostDashboardsController(svc as never)
    c.completeness({ month: '2026-11' })
    c.production({})
    c.portfolio({ month: '2026-10' })
    new CostPurchasesController(svc as never).purchases('0X225')
    expect(svc.completeness).toHaveBeenCalledWith('2026-11')
    expect(svc.production).toHaveBeenCalledWith(undefined)
    expect(svc.portfolio).toHaveBeenCalledWith('2026-10')
    expect(svc.purchases).toHaveBeenCalledWith('0X225')
  })
})
