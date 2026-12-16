import 'reflect-metadata'
import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { PERMISSION_KEY } from '../../common/decorators/permission.decorator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { CostDashboardsController, CostPurchasesController } from './cost-dashboards.controller'
import { DashboardMonthQueryDto, PlantQueryDto } from './dto/dashboards.dto'
import { CostsController } from './costs.controller'
import { CostCenterImportDto } from './dto/cost-center-import.dto'

describe('cost dashboards controllers', () => {
  const routes: [Function, string][] = [
    [CostDashboardsController, 'completeness'], [CostDashboardsController, 'production'],
    [CostDashboardsController, 'portfolio'], [CostPurchasesController, 'purchases'], [CostDashboardsController, 'plant'],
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

  it('plant: cost_center defaults to 811, must be 3–6 digits; month validated', async () => {
    const pm: ArgumentMetadata = { type: 'query', metatype: PlantQueryDto }
    await expect(pipe.transform({}, pm)).resolves.toMatchObject({ cost_center: '811' })
    await expect(pipe.transform({ cost_center: '327', month: '2026-11' }, pm)).resolves.toMatchObject({ cost_center: '327', month: '2026-11' })
    await expect(pipe.transform({ cost_center: '81' }, pm)).rejects.toBeInstanceOf(BadRequestException)
    await expect(pipe.transform({ cost_center: "811' OR 1=1" }, pm)).rejects.toBeInstanceOf(BadRequestException)
    await expect(pipe.transform({ month: '2026-13' }, pm)).rejects.toBeInstanceOf(BadRequestException)
    const svc = { plant: jest.fn() }
    new CostDashboardsController(svc as never).plant({ cost_center: '811', month: '2026-11' })
    expect(svc.plant).toHaveBeenCalledWith('811', '2026-11')
  })

  it('cost-center import: JWT + costs:create, DTO, .xlsx/.xlsm only', async () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CostsController)).toEqual([JwtAuthGuard, PermissionGuard])
    expect(Reflect.getMetadata(PERMISSION_KEY, CostsController.prototype.uploadCostCenter)).toEqual({ module: 'costs', action: 'create' })
    const bm: ArgumentMetadata = { type: 'body', metatype: CostCenterImportDto }
    await expect(pipe.transform({ cost_center: '811' }, bm)).resolves.toMatchObject({ cost_center: '811' })
    await expect(pipe.transform({}, bm)).rejects.toBeInstanceOf(BadRequestException)
    await expect(pipe.transform({ cost_center: 'abc' }, bm)).rejects.toBeInstanceOf(BadRequestException)
    const svc = { stageCostCenter: jest.fn() }
    const c = new CostsController(svc as never)
    const user = { sub: 5 } as never
    expect(() => c.uploadCostCenter({ cost_center: '811' }, user)).toThrow(BadRequestException)
    expect(() => c.uploadCostCenter({ cost_center: '811' }, user, { originalname: 'x.csv', buffer: Buffer.from('') })).toThrow(BadRequestException)
    c.uploadCostCenter({ cost_center: '811' }, user, { originalname: 'cc.xlsx', buffer: Buffer.from('') })
    expect(svc.stageCostCenter).toHaveBeenCalledWith(expect.objectContaining({ originalname: 'cc.xlsx' }), '811', 5)
  })
})
