import type { NestInput, NestPart } from '../plate-nester'

// CPP-ST-033: seeded synthetic nest groups (boxes only, CPP-D-12) for the mode comparison and the byte-for-byte checks.
const lcg = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
const rect = (l: number, w: number) => [{ x: 0, y: 0, r: 0 }, { x: l, y: 0, r: 0 }, { x: l, y: w, r: 0 }, { x: 0, y: w, r: 0 }]
export const boxPart = (mark: string, l: number, w: number, qty: number): NestPart => ({ mark, qty, netAreaM2: (l * w) / 1e6, outer: rect(l, w) })
const base = { grade: 'HY370', thicknessMm: 12, spacingMm: 10, marginMm: 10, kerfMm: 3 }

function random(seed: number, marks: number, minSide: number, maxSide: number, maxQty: number): NestPart[] {
  const r = lcg(seed)
  return Array.from({ length: marks }, (_, i) => boxPart(`M${i + 1}`, Math.round(minSide + r() * (maxSide - minSide)), Math.round(minSide + r() * (maxSide - minSide)), 1 + Math.floor(r() * maxQty)))
}

export const NEST_GROUPS: { name: string; input: NestInput }[] = [
  { name: 'one size, few big parts', input: { ...base, stock: [{ widthMm: 1500, lengthMm: 6000 }], parts: random(11, 5, 300, 1400, 4) } },
  { name: 'one size, many small parts', input: { ...base, stock: [{ widthMm: 1500, lengthMm: 6000 }], parts: random(12, 14, 80, 600, 12) } },
  { name: 'two sizes, mixed parts', input: { ...base, stock: [{ widthMm: 1500, lengthMm: 6000 }, { widthMm: 2000, lengthMm: 8000 }], parts: random(13, 9, 150, 1200, 6) } },
  { name: 'three sizes, own margin on one', input: { ...base, stock: [{ widthMm: 1250, lengthMm: 2500 }, { widthMm: 1500, lengthMm: 6000, marginMm: 20 }, { widthMm: 2000, lengthMm: 8000 }], parts: random(14, 12, 100, 1000, 8) } },
  { name: 'one part kind', input: { ...base, stock: [{ widthMm: 1500, lengthMm: 6000 }], parts: [boxPart('P1', 420, 380, 40)] } },
  { name: 'a mark too big for one size', input: { ...base, stock: [{ widthMm: 1250, lengthMm: 2500 }, { widthMm: 1500, lengthMm: 6000 }], parts: [boxPart('B1', 4000, 1000, 1), ...random(15, 6, 200, 900, 5)] } },
  { name: 'strips and squares', input: { ...base, stock: [{ widthMm: 1500, lengthMm: 6000 }], parts: [boxPart('S1', 400, 700, 8), boxPart('S2', 300, 300, 6), boxPart('S3', 1200, 150, 5)] } },
  { name: 'thin kerf, wide spacing', input: { ...base, spacingMm: 40, kerfMm: 2, stock: [{ widthMm: 2000, lengthMm: 8000 }, { widthMm: 1500, lengthMm: 6000 }], parts: random(16, 10, 200, 1500, 5) } },
]
