import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LEVELS, mcapApi, TRIGGERS, uploadTestPhoto, type CapabilityTest, type Level, type Technology, type Trigger } from '../api/machine-capability'
import { apiErrorText } from '../components/partProduction/kitLabels'
import { buildMeasurements, capabilityErrorText, emptyDraft, limitText, submitError, type ReadingDraft } from '../components/machineCapability/capabilityRules'
import { ResultPill } from '../components/machineCapability/ResultPill'

// Phone page (390px): record a capability test. The operator types the measured numbers and takes a photo; the SYSTEM
// decides PASS / LIMITED / FAIL — there is no result input on this page.
export function CapabilityTestForm() {
  const [params] = useSearchParams()
  const qc = useQueryClient()
  const [machineId, setMachineId] = useState(params.get('machine_id') ?? '')
  const [level, setLevel] = useState<Level>((params.get('level') as Level) || 'QUICK')
  const [technology, setTechnology] = useState<Technology | ''>((params.get('technology') as Technology) || '')
  const [thick, setThick] = useState(params.get('thick_mm') ?? '')
  const [trigger, setTrigger] = useState<Trigger>('SHIFT_START')
  const [loaded, setLoaded] = useState(false)
  const [draft, setDraft] = useState<ReadingDraft>({})
  const [photo, setPhoto] = useState<File | null>(null)
  const [done, setDone] = useState<CapabilityTest | null>(null)

  const board = useQuery({ queryKey: ['mcap', 'board'], queryFn: mcapApi.board })
  const machine = (board.data?.items ?? []).find(m => String(m.machine_id) === machineId)
  const thickNum = Number(thick)
  const canLoad = !!machine && !!technology && thickNum > 0

  const form = useQuery({
    queryKey: ['mcap', 'form', machineId, level, technology, thick],
    queryFn: () => mcapApi.form({ machine_id: Number(machineId), level, technology: technology as Technology, thick_mm: thickNum }),
    enabled: loaded && canLoad,
  })
  const criteria = form.data?.criteria ?? []
  const rows = Object.keys(draft).length ? draft : emptyDraft(criteria)
  const blocker = form.data ? submitError(criteria, rows, !!photo) : 'Load the form first'

  const submit = useMutation({
    mutationFn: async () => {
      const { measurements, error } = buildMeasurements(criteria, rows)
      if (error || !photo) throw new Error(error ?? 'Photo required')
      const photo_key = await uploadTestPhoto(photo)
      return mcapApi.createTest({ machine_id: Number(machineId), level, technology: technology as Technology, thick_mm: thickNum, trigger, photo_key, measurements })
    },
    onSuccess: t => { setDone(t); qc.invalidateQueries({ queryKey: ['mcap'] }) },
  })

  if (done) return <Submitted t={done} onAgain={() => { setDone(null); setDraft({}); setPhoto(null); setLoaded(false) }} />

  const setCell = (cid: number, i: number, k: 'nominal' | 'measured', v: string) => {
    const next = { ...rows, [cid]: rows[cid].map((r, j) => (j === i ? { ...r, [k]: v } : r)) }
    setDraft(next)
  }
  const field = 'w-full rounded border px-3 py-3 text-base'

  return (
    <div className="mx-auto max-w-md p-4 space-y-4">
      <h1 className="text-xl font-semibold">Capability test</h1>
      <label className="block text-base"><span className="block mb-1">Machine</span>
        <select aria-label="Machine" className={field} value={machineId} onChange={e => { setMachineId(e.target.value); setTechnology(''); setLoaded(false); setDraft({}) }}>
          <option value="">Select machine</option>
          {(board.data?.items ?? []).filter(m => m.configured).map(m => <option key={m.machine_id} value={m.machine_id}>{m.code} {m.name}</option>)}
        </select>
      </label>
      <label className="block text-base"><span className="block mb-1">Technology</span>
        <select aria-label="Technology" className={field} value={technology} onChange={e => { setTechnology(e.target.value as Technology); setLoaded(false); setDraft({}) }}>
          <option value="">Select technology</option>
          {(machine?.technologies ?? []).map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-base"><span className="block mb-1">Level</span>
          <select aria-label="Level" className={field} value={level} onChange={e => { setLevel(e.target.value as Level); setLoaded(false); setDraft({}) }}>
            {LEVELS.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
        </label>
        <label className="block text-base"><span className="block mb-1">Plate thickness (mm)</span>
          <input aria-label="Thickness" type="number" inputMode="decimal" className={field} value={thick} onChange={e => { setThick(e.target.value); setLoaded(false); setDraft({}) }} />
        </label>
      </div>
      <label className="block text-base"><span className="block mb-1">Reason for the test</span>
        <select aria-label="Trigger" className={field} value={trigger} onChange={e => setTrigger(e.target.value as Trigger)}>
          {TRIGGERS.map(t => <option key={t} value={t}>{t.replace('_', ' ').toLowerCase()}</option>)}
        </select>
      </label>
      {!loaded && <button type="button" className="w-full rounded bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40" disabled={!canLoad} onClick={() => setLoaded(true)}>Load form</button>}

      {loaded && form.isLoading && <div className="text-base">Loading...</div>}
      {loaded && form.isError && <div role="alert" className="text-base text-red-600">{apiErrorText(form.error, 'Could not load the form')}</div>}

      {form.data && (
        <>
          {criteria.map(c => (
            <section key={c.criterion_id} className="rounded border p-3 space-y-2" aria-label={c.metric}>
              <div className="flex justify-between text-base"><span className="font-semibold">{c.metric} ({c.unit})</span><span className="text-sm text-gray-500">{limitText(c)}</span></div>
              {rows[c.criterion_id]?.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="w-6 text-gray-500">#{i + 1}</span>
                  {c.needs_nominal && <input aria-label={`${c.metric} #${i + 1} nominal`} placeholder="Nominal" type="number" inputMode="decimal" className="w-1/2 rounded border px-2 py-3 text-base" value={r.nominal} onChange={e => setCell(c.criterion_id, i, 'nominal', e.target.value)} />}
                  <input aria-label={`${c.metric} #${i + 1} measured`} placeholder="Measured" type="number" inputMode="decimal" className="flex-1 rounded border px-2 py-3 text-base" value={r.measured} onChange={e => setCell(c.criterion_id, i, 'measured', e.target.value)} />
                </div>
              ))}
            </section>
          ))}
          <label className="block text-base"><span className="block mb-1">Photo of the test piece (required)</span>
            <input aria-label="Photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="w-full text-base" onChange={e => setPhoto(e.target.files?.[0] ?? null)} />
          </label>
          {blocker && <div className="text-sm text-amber-800">{blocker}</div>}
          {submit.isError && <div role="alert" className="text-base text-red-600">{capabilityErrorText(submit.error, (submit.error as Error)?.message || 'Could not save the test')}</div>}
          <button type="button" className="w-full rounded bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40" disabled={!!blocker || submit.isPending} onClick={() => submit.mutate()}>
            {submit.isPending ? 'Saving...' : 'Submit test'}
          </button>
          <div className="text-sm text-gray-500">The system decides the result from your numbers.</div>
        </>
      )}
    </div>
  )
}

function Submitted({ t, onAgain }: { t: CapabilityTest; onAgain: () => void }) {
  return (
    <div className="mx-auto max-w-md p-4 space-y-4">
      <h1 className="text-xl font-semibold">{t.code} saved</h1>
      <div className="text-base">System result: <ResultPill result={t.effective_result} /></div>
      {t.qc_status === 'PENDING' && <div className="text-base text-amber-800">QC (someone else) should re-measure this test. A weekly or monthly test does not count until QC has re-measured it; until then the machine's weekly/monthly status stays as it was. QC can only lower the result, never raise it.</div>}
      {t.suspect && <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-base text-amber-900">Flagged as suspect ({t.suspect}): the readings repeat the previous tests.</div>}
      {t.label && <div><div className="text-base mb-1">Write this code on the test piece and stick the label:</div><img src={t.label.qr} alt={`QR ${t.code}`} style={{ width: 160, height: 160 }} /></div>}
      <Link className="block text-base text-blue-600 underline" to={`/machine-capability/tests/${t.id}`}>Open test</Link>
      <button type="button" className="w-full rounded border py-4 text-lg font-semibold" onClick={onAgain}>New test</button>
    </div>
  )
}
