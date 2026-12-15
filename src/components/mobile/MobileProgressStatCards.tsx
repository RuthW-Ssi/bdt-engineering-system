import { useState } from 'react'
import type { ProgressPhaseDef, ProgressRollupTotals, ScheduleProgress } from '../../api/projectProgress'
import { livePhaseList, phaseColorOf } from '../progress/statusMeta'
import { ScheduleTabBody } from '../progress/SchedulePlanVsActualCard'
import { PlanDateBarChart } from '../progress/PlanDateBarChart'
import { HeldKgNotes } from '../progress/PhasePctList'
import { useIsCustomer } from '../../hooks/useIsCustomer'

// Takes any ProgressRollupTotals — project-wide `overview.total`
// (MobileZoneList) or a single zone's rollup out of `overview.zones`
// (MobileAssemblyList) — both share this shape, and each phase's
// plan_breakdown on it is already scoped correctly either way (project-wide
// vs that one zone) since the backend computes it as part of the same rollup.
//
// `schedule` is optional and project-wide only (MobileZoneList passes
// `overview.schedule_progress`; MobileAssemblyList's per-zone call omits
// it, since a single zone doesn't get its own schedule window) — the
// Schedule tab only appears when it's present.
export function MobileProgressStatCards({ total, schedule, phases }: { total: ProgressRollupTotals; schedule?: ScheduleProgress; phases: ProgressPhaseDef[] }) {
  const dated = livePhaseList(phases).filter(p => p.has_dates)
  const [planTab, setPlanTab] = useState<'schedule' | number>(schedule ? 'schedule' : dated[0]?.id ?? 'schedule')
  const planPhase = dated.find(p => p.id === planTab)
  // Customers: no weights and no plan-date/schedule charts (both stripped
  // server-side) — same cards desktop's OverviewPanel hides for them.
  const customer = useIsCustomer()
  return (
    <>
      <div className={customer ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-3'}>
        {!customer && (
        <div className="bg-white border border-chrome-100 rounded-xl p-4">
          <div className="text-[11px] font-bold uppercase tracking-wide text-chrome-400">Total Weight</div>
          <div className="font-mono text-[22px] font-bold text-chrome-900 mt-1.5">{((total.total_weight_kg ?? 0) / 1000).toFixed(1)} t</div>
          <HeldKgNotes phases={phases} rollups={total.phases} />
        </div>
        )}
        <div className="bg-white border border-chrome-100 rounded-xl p-4">
          <div className="text-[11px] font-bold uppercase tracking-wide text-chrome-400">Assemblies</div>
          <div className="font-mono text-[22px] font-bold text-chrome-900 mt-1.5">{total.assembly_count}</div>
        </div>
      </div>

      <div className="bg-white border border-chrome-100 rounded-xl p-4">
        <div className="text-[11px] font-bold uppercase tracking-wide text-chrome-400">Done</div>
        <div className="font-mono text-[22px] font-bold mt-1.5" style={{ color: '#2E9E5F' }}>{total.buckets.done}</div>
        <div className="text-[11.5px] text-chrome-400 mt-1.5">
          <span className="font-mono" style={{ color: '#4A85C4' }}>{total.buckets.in_progress}</span> in progress ·{' '}
          <span className="font-mono">{total.buckets.notstart}</span> not started
        </div>
      </div>

      {!customer && (
      <div className="bg-white border border-chrome-100 rounded-xl p-4">
        {/* One tab per phase that has plan dates (plus Schedule when given);
            the per-phase % lives in the zone / assembly rows and the 3D pills. */}
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{ background: planPhase ? phaseColorOf(planPhase, 'dark') : 'var(--color-chrome-400)' }}
            />
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-chrome-400">
              {planPhase ? `${planPhase.name} Plan` : 'Schedule'}
            </span>
          </div>
          <div className="flex gap-0.5 bg-chrome-50 border border-chrome-100 rounded-lg p-0.5 overflow-x-auto no-scrollbar">
            {([...(schedule ? ['schedule' as const] : []), ...dated.map(p => p.id)] as ('schedule' | number)[]).map(t => (
              <button
                key={t}
                onClick={() => setPlanTab(t)}
                className="text-[11px] font-bold px-3 py-1 rounded-md whitespace-nowrap"
                style={{ background: planTab === t ? '#C8202A' : 'transparent', color: planTab === t ? 'white' : '#8E8E8E' }}
              >
                {t === 'schedule' ? 'Schedule' : phases.find(p => p.id === t)?.name}
              </button>
            ))}
          </div>
        </div>
        {!planPhase && schedule ? (
          <ScheduleTabBody schedule={schedule} phases={phases} />
        ) : (
          <PlanDateBarChart
            rows={total.phases.find(x => x.phase_id === planTab)?.plan_breakdown ?? []}
            barsHeight={64} groupGap={10} groupMinWidth={26} barMaxWidth={10} labelHeight={40} dateFontSize={8} legendFontSize={9}
          />
        )}
      </div>
      )}
    </>
  )
}
