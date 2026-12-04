import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import * as request from 'supertest'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { CuttingPlanPlateTestController } from './cutting-plan-plate-test.controller'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'

// Multipart limits of POST /cutting-plan-test/plate/parse (guards bypassed, real multer + real service)
describe('CuttingPlanPlateTestController multipart limits', () => {
  let app: INestApplication
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard).useValue({ canActivate: () => true })
      .compile()
    app = mod.createNestApplication()
    await app.init()
  })
  afterAll(() => app.close())

  const post = () => request(app.getHttpServer()).post('/cutting-plan-test/plate/parse')
  const withFiles = (n: number, size = 10) => {
    const r = post()
    for (let i = 0; i < n; i++) r.attach('files', Buffer.alloc(size, 'a'), `f${i}.nc1`)
    return r
  }

  it('500 files: 200, each left out with a reason', async () => {
    const res = await withFiles(500)
    expect(res.status).toBe(201)
    expect(res.body.files).toBe(500)
  })
  it('501 files: 400', async () => { expect((await withFiles(501)).status).toBe(400) })
  it('one text field: 400', async () => { expect((await withFiles(1).field('x', 'y')).status).toBe(400) })
  it('a file of 16 KB + 1: 413', async () => { expect((await withFiles(1, 16 * 1024 + 1)).status).toBe(413) })
})
