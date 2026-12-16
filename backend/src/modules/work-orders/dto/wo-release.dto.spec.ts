import 'reflect-metadata'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { WoReleaseDto } from './wo-transition.dto'

// Same options as the global ValidationPipe in main.ts (whitelist + transform: true → @Transform runs).
const check = async (body: object) => {
  const dto = plainToInstance(WoReleaseDto, body)
  return { dto, errors: (await validate(dto, { whitelist: true })).map(e => e.property) }
}

describe('WoReleaseDto.kit_override_reason', () => {
  it('is trimmed before @MinLength(10): a padded short reason is rejected', async () => {
    expect((await check({ kit_override_reason: '     short     ' })).errors).toEqual(['kit_override_reason'])
  })
  it('a real reason passes and reaches the service trimmed; absent is fine', async () => {
    const ok = await check({ kit_override_reason: '  erection tomorrow, plates on truck ' })
    expect(ok.errors).toEqual([])
    expect(ok.dto.kit_override_reason).toBe('erection tomorrow, plates on truck')
    expect((await check({})).errors).toEqual([])
  })
})
