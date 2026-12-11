import { nestPlates, NestInput, PlateNestResult } from './plate-nester'

// CP-Plate-Test mode 3 'experimental' (Tao 2026-12-11: "เพิ่ม mode ที่ 3 เข้ามาเป็น mode ทดลองโดยห้ามไปยุ่งกับของเดิม", "most part ดีอยู่แล้ว
// อย่าไปยุ่ง ... แค่เอาไปทำต่อใน mode 3 ให้ดีกว่าเดิม"). The one entry point of mode 3: work to beat Smart Production goes here, never into
// modes 1 and 2. For now it is the Most parts pipeline as it is (notch blocks + true-shape pass). POC: no tests yet.
export async function nestExperimental(input: NestInput, opts: { shapeBudget?: number } = {}): Promise<PlateNestResult> {
  return nestPlates(input, { ...opts, mode: 'most-parts' })
}
