import type { PlateNestPlate, PlateNestResult } from '../../api/cutting-plan-plate-test'
import { markKey } from '../../components/cuttingPlanTest/plate-qty'
import { machineTime } from '../../components/cuttingPlanTest/plate-setup'
import type { Machine, MachineTime } from '../../components/cuttingPlanTest/plate-setup'
import { footprint, placedShape } from './plateView'
import type { Geometry } from './plateView'
import { plannedPath } from './platePath'
import type { PlannedPath } from './platePath'
import type { PlateLeftover } from './plateRemnant'

// CPP-ST-007 AC2: the planned path and machine time of one plate, shared by the plate view and the result table rows.

/** The planned torch path of one plate, built from the same pieces the plate view draws. Null when it cannot be worked out. */
export function platePathOf(plate: PlateNestPlate, result: PlateNestResult, geometry: Map<string, Geometry>, leftover: PlateLeftover | null): PlannedPath | null {
  try {
    const parts = new Map(result.parts.map(p => [markKey(p.mark), p]))
    const turned = new Map<string, Geometry>() // turned geometry, once per mark
    const pieces = plate.placements.map(q => {
      const key = markKey(q.mark)
      const part = parts.get(key)
      if (!part) throw new Error(`no box for ${q.mark}`)
      const g = geometry.get(key)
      const ok = g && g.outer.length >= 2 ? g : null
      const s = placedShape(q, part, ok ?? { outer: [], inner: [], holes: [] })
      const box = s.box
      let geo = ok
      if (ok && s.tag) { const tk = `${key}${s.tag}`; if (!turned.has(tk)) turned.set(tk, s.geometry); geo = turned.get(tk)! }
      const { w, h } = footprint(box, s.rotation)
      return { x: q.x, y: q.y, w, h, rotation: s.rotation, box, geometry: geo }
    })
    const path = plannedPath(pieces, leftover?.cuts ?? [])
    return Number.isFinite(path.cutMm) && Number.isFinite(path.rapidMm) ? path : null
  } catch {
    return null
  }
}

export interface PlateMachine { cutMm: number; rapidMm: number; pierces: number; rapids: number; time: MachineTime | null }

/** Lengths, pierces and machine time of one plate; time is null when a machine value is empty. Null when there is no path. */
export function plateMachine(path: PlannedPath | null, m: Machine | undefined, marks: string[] | null): PlateMachine | null {
  if (!path) return null
  return { cutMm: path.cutMm, rapidMm: path.rapidMm, pierces: path.pierces, rapids: path.rapids.length, time: machineTime(path, m, marks) }
}

/** Sum of rows, each plate value x its repeat. Null when any row cannot be worked out; totalMin null when any time is null. */
export function sumMachine(rows: { pm: PlateMachine | null; repeat: number }[]): { cutMm: number; rapidMm: number; pierces: number; totalMin: number | null } | null {
  const out = { cutMm: 0, rapidMm: 0, pierces: 0, totalMin: 0 as number | null }
  for (const { pm, repeat } of rows) {
    if (!pm) return null
    out.cutMm += pm.cutMm * repeat
    out.rapidMm += pm.rapidMm * repeat
    out.pierces += pm.pierces * repeat
    out.totalMin = out.totalMin != null && pm.time ? out.totalMin + pm.time.totalMin * repeat : null
  }
  return out
}
