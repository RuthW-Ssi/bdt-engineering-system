import type { CapabilityPlan } from '../../api/machine-capability'
import { planNotReady } from '../machineCapability/capabilityRules'

/** After reserve: a warning line when no CNC could take the order today (never blocks), else null. */
export function readyToast(plan: CapabilityPlan | null | undefined): string | null {
  if (!plan || plan.total === 0 || plan.ready > 0) return null
  return `No CNC ready for ${plan.technology ?? 'this technology'} today. You can still reserve; the issue step checks again.`
}

/** DRAFT / RESERVED Cutting Order: which machines would pass the capability check today. A warning only, it never blocks. */
export function CapabilityPlanBanner({ plan }: { plan?: CapabilityPlan | null }) {
  if (!plan || plan.total === 0) return null
  const bad = planNotReady(plan.items)
  if (bad.length === 0) return null
  const none = plan.ready === 0
  return (
    <div role="status" aria-label="Capability plan" style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 4, fontSize: 13, background: none ? '#FDE7E9' : '#FFF4E0', color: none ? '#C8202A' : '#B26A00', border: `1px solid ${none ? '#F5B5BA' : '#F2D199'}` }}>
      <div style={{ fontWeight: 600 }}>{none ? 'No CNC ready' : `${plan.ready} of ${plan.total} CNC ready`}{plan.technology ? ` for ${plan.technology}` : ''} today</div>
      <ul style={{ margin: '4px 0 0 16px', listStyle: 'disc' }}>
        {bad.map(m => <li key={m.machine_id}>{m.code}: {m.reasons.map(r => r.message).join('; ') || 'not ready'}</li>)}
      </ul>
      <div style={{ marginTop: 4, color: '#616161' }}>For planning only. The check runs again when the plate is issued.</div>
    </div>
  )
}
