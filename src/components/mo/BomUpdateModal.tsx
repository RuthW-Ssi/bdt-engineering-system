import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { ackBomUpdates, bomUpdatesKey, getBomUpdates, type BomDecision, type BomPartChange, type BomUpdateInfo, type BomUpdates, type RoutingOp } from '../../api/mo'
import { acceptNewVersion, removeWoMark, type WoStatus } from '../../api/wo'
import { useWos } from '../../hooks/useWo'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { PART_FIELD, type PartChange } from '../../lib/moHistory'
import { Change, MoHistoryCard, PartsTable } from './MoHistoryTimeline'
import { QcBreakdownFields, qcBreakdownValid, EMPTY_QC_BREAKDOWN, type QcBreakdown } from '../wo/QcBreakdownFields'
import { RemoveMarkModal } from '../wo/WoMarksTable'
import { WoStatusPill } from '../wo/WoStatusPill'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md §4): the
// MO page's BOM update modal. Needs a decision = marks on open WOs whose BOM
// row was changed or dropped — one card per old row (the WOs that move
// together on Accept, apply_to_other_wos), Remove per WO. For information =
// the MO's own BOM update History rows + marks on DONE WOs (decision 15).
// Decisions go one mark at a time through the existing WO endpoints; the
// modal refetches after each.

interface Group { key: number; first: BomDecision; wos: BomDecision[] }

/** Decisions of the same old row — the WOs one Accept moves together. */
function groupDecisions(ds: BomDecision[]): Group[] {
  const map = new Map<number, Group>()
  for (const d of ds) {
    const g = map.get(d.bom_assembly_id)
    if (g) g.wos.push(d)
    else map.set(d.bom_assembly_id, { key: d.bom_assembly_id, first: d, wos: [d] })
  }
  return [...map.values()]
}

/** The newest information row (latest time, then highest id) — the ack goes up to it (ruling 19). */
const newestInfo = (info: BomUpdateInfo[]) =>
  info.reduce<BomUpdateInfo | undefined>((m, r) => (!m || Date.parse(r.at) > Date.parse(m.at) || (r.at === m.at && r.id > m.id) ? r : m), undefined)

/** The backend diff's part change → the History tab's part row. */
const toPartChange = (p: BomPartChange): PartChange => ({
  action: p.action,
  part_mark: p.part_mark,
  changes: p.changes.map(c => ({ field: PART_FIELD[c.field] ?? c.field, from: c.from, to: c.to })),
  part: p.part && { part_mark: p.part.part_mark, profile: p.part.profile, grade: p.part.grade, length_mm: String(p.part.length_mm), per_set: String(p.part.qty), kg: String(p.part.unit_weight_kg) },
})

function MarkTitle({ d }: { d: BomDecision }) {
  const mono: React.CSSProperties = { fontFamily: 'var(--font-mono)', fontWeight: 800, fontSize: 14 }
  if (d.target_assembly_id == null) {
    return (
      <span className="flex items-center" style={{ gap: 8 }}>
        <span style={{ ...mono, color: 'var(--color-chrome-400)', textDecoration: 'line-through' }}>{d.old_mark}</span>
        <span style={{ fontSize: 11.5, fontWeight: 700, padding: '1px 8px', borderRadius: 999, background: 'var(--color-ssi-50)', color: 'var(--color-ssi-600)' }}>Removed from the BOM</span>
      </span>
    )
  }
  return d.new_mark && d.new_mark !== d.old_mark
    ? <span style={mono}><Change from={d.old_mark} to={d.new_mark} /></span>
    : <span style={{ ...mono, color: 'var(--color-chrome-900)' }}>{d.old_mark}</span>
}

function Changes({ d }: { d: BomDecision }) {
  // the rename is the card title already
  const fields = d.fields.filter(f => f.field !== 'ชื่อ mark')
  return (
    <>
      {fields.length > 0 && (
        <div className="flex" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          {fields.map((f, i) => (
            <span key={i} style={{ fontSize: 12, padding: '2px 8px', borderRadius: 6, background: '#fff', border: '1px solid var(--color-chrome-100)' }}>
              <span style={{ color: 'var(--color-chrome-600)' }}>{f.field} </span><Change from={f.from} to={f.to} />
            </span>
          ))}
        </div>
      )}
      {d.parts.length > 0 && <PartsTable parts={d.parts.map(toPartChange)} />}
    </>
  )
}

const btn = (bg: string, disabled = false): React.CSSProperties => ({
  height: 30, padding: '0 14px', fontSize: 12.5, fontWeight: 700, borderRadius: 6, border: 'none',
  background: disabled ? 'var(--color-chrome-200)' : bg, color: '#fff', cursor: disabled ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap',
})

export function BomUpdateModal({ moId, canWrite, operations = [], onClose }: {
  moId: number
  canWrite: boolean
  operations?: RoutingOp[]
  onClose: () => void
}) {
  const qc = useQueryClient()
  const { data, isLoading, isError } = useQuery({ queryKey: bomUpdatesKey(moId), queryFn: () => getBomUpdates(moId) })
  // a WO's operation (list rows carry `sequence`) — the BOM qty total is per operation
  const { data: wos } = useWos({ mo_id: moId })
  const seqOf = useMemo(() => new Map((wos ?? []).map(w => [w.id, w.sequence])), [wos])
  const opName = (woId: number) => {
    const seq = seqOf.get(woId)
    const op = operations.find(o => o.sequence === seq)
    return op ? `${op.op_code} ${op.name}` : seq != null ? `Op ${seq}` : ''
  }
  const [accepting, setAccepting] = useState<Group | null>(null)
  const [removing, setRemoving] = useState<BomDecision | null>(null)
  const [removePending, setRemovePending] = useState(false)

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['mo'] })
    qc.invalidateQueries({ queryKey: ['wo'] })
  }
  const ack = useMutation({
    mutationFn: (seenHistoryId?: number) => ackBomUpdates(moId, seenHistoryId),
    onSuccess: (next: BomUpdates) => {
      qc.setQueryData(bomUpdatesKey(moId), next)
      qc.invalidateQueries({ queryKey: ['mo', 'list'] })
      qc.invalidateQueries({ queryKey: ['mo', 'history', moId] })
      toast.success('Accepted')
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Accept failed.')),
  })

  async function submitRemove(body: { reason: string; qty_qc_passed?: number; qty_rework?: number; qty_renew?: number }) {
    if (!removing) return
    setRemovePending(true)
    try {
      await removeWoMark(removing.work_order_id, { bom_assembly_id: removing.bom_assembly_id, ...body, cascade: false })
      toast.success(`${removing.old_mark} removed from ${removing.wo_code}`)
      setRemoving(null)
      refresh()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Remove failed.'))
    } finally {
      setRemovePending(false)
    }
  }

  const groups = groupDecisions(data?.decisions ?? [])
  const info = data?.info ?? []
  const doneInfo = data?.done_wo_info ?? []
  const h3: React.CSSProperties = { fontSize: 13, fontWeight: 800, color: 'var(--color-chrome-900)', margin: '4px 0 8px' }
  const muted: React.CSSProperties = { fontSize: 12.5, color: 'var(--color-chrome-400)', padding: '6px 0 10px' }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)' }}>
      <div role="dialog" aria-label="BOM update" style={{ background: 'var(--color-chrome-50)', borderRadius: 10, width: 880, maxWidth: '95vw', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
        <div className="flex items-center" style={{ padding: '14px 20px', background: '#fff', borderBottom: '1px solid var(--color-chrome-100)', borderRadius: '10px 10px 0 0' }}>
          <h2 style={{ fontSize: 16, fontWeight: 800, flex: 1 }}>BOM update</h2>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-chrome-600)', display: 'flex' }}><X size={18} /></button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '14px 20px' }}>
          {isLoading ? (
            <div className="flex justify-center" style={{ padding: 30 }}><Loader2 size={20} className="animate-spin" style={{ color: 'var(--color-chrome-200)' }} /></div>
          ) : isError || !data ? (
            <div style={{ ...muted, color: 'var(--color-ssi-600)' }}>Couldn't load the BOM updates — try again</div>
          ) : (
            <>
              <h3 style={h3}>Needs a decision <span style={{ color: 'var(--color-chrome-400)', fontWeight: 600 }}>({groups.length})</span></h3>
              {groups.length === 0 && <div style={muted}>Nothing to decide</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
                {groups.map(g => (
                  <div key={g.key} style={{ background: '#fff', border: '1px solid var(--color-chrome-100)', borderRadius: 10, padding: '10px 14px' }}>
                    <div className="flex items-center" style={{ gap: 10 }}>
                      <MarkTitle d={g.first} />
                      {g.first.new_qty != null && <span style={{ fontSize: 12, color: 'var(--color-chrome-600)' }}>BOM qty {g.first.new_qty}</span>}
                      <div style={{ flex: 1 }} />
                      {canWrite && g.first.target_assembly_id != null && (
                        // waits for the WO list: the qty total is per operation
                        <button type="button" disabled={!wos} onClick={() => setAccepting(g)} aria-label={`Accept BOM change for ${g.first.new_mark ?? g.first.old_mark}`}
                          style={btn('var(--color-green-800)', !wos)}>Accept</button>
                      )}
                    </div>
                    <Changes d={g.first} />
                    <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 8, fontSize: 12.5 }}>
                      <tbody>
                        {g.wos.map(d => (
                          <tr key={d.work_order_mark_id} style={{ borderTop: '1px solid var(--color-chrome-100)' }}>
                            <td style={{ padding: '6px 4px', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{d.wo_code}</td>
                            <td style={{ padding: '6px 4px', color: 'var(--color-chrome-600)' }}>{opName(d.work_order_id)}</td>
                            <td style={{ padding: '6px 4px' }}><WoStatusPill status={d.wo_status as WoStatus} /></td>
                            <td style={{ padding: '6px 4px', color: 'var(--color-chrome-800)' }}>Done {d.qty_done} / {d.qty_planned}</td>
                            <td style={{ padding: '6px 4px', textAlign: 'right' }}>
                              {canWrite && (
                                <span className="flex items-center justify-end" style={{ gap: 8 }}>
                                  {d.is_last_mark && <span style={{ fontSize: 11.5, color: 'var(--color-molten-600)' }}>Last mark — cancel the WO instead</span>}
                                  <button type="button" disabled={d.is_last_mark} onClick={() => setRemoving(d)}
                                    style={{ ...btn('#fff', false), border: `1px solid ${d.is_last_mark ? 'var(--color-chrome-100)' : 'var(--color-ssi-200)'}`, color: d.is_last_mark ? 'var(--color-chrome-200)' : 'var(--color-ssi-600)', cursor: d.is_last_mark ? 'not-allowed' : 'pointer' }}>
                                    Remove from WO
                                  </button>
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>

              <h3 style={h3}>For information</h3>
              {info.length === 0 && doneInfo.length === 0 && <div style={muted}>No new BOM updates</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {doneInfo.map(d => (
                  <div key={`done-${d.work_order_mark_id}`} style={{ background: '#fff', border: '1px solid var(--color-chrome-100)', borderRadius: 10, padding: '10px 14px' }}>
                    <div className="flex items-center" style={{ gap: 10 }}>
                      <MarkTitle d={d} />
                      <span style={{ fontSize: 12, color: 'var(--color-chrome-600)' }}>on <b style={{ fontFamily: 'var(--font-mono)' }}>{d.wo_code}</b> (Done) — information only, rework is a new WO</span>
                    </div>
                    <Changes d={d} />
                  </div>
                ))}
                {info.map((r, i) => <MoHistoryCard key={i} reason={r.text} who={r.by} when={r.at} />)}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end" style={{ gap: 8, padding: '12px 20px', background: '#fff', borderTop: '1px solid var(--color-chrome-100)', borderRadius: '0 0 10px 10px' }}>
          {canWrite && info.length > 0 && (
            <button type="button" onClick={() => ack.mutate(newestInfo(info)?.id)} disabled={ack.isPending} aria-label="Accept updates" style={btn('var(--color-green-800)', ack.isPending)}>
              {ack.isPending ? 'Saving…' : 'Accept'}
            </button>
          )}
          <button type="button" onClick={onClose} style={{ height: 30, padding: '0 14px', fontSize: 12.5, border: '1px solid var(--color-chrome-200)', borderRadius: 6, background: '#fff', cursor: 'pointer' }}>Close</button>
        </div>
      </div>

      {accepting && (
        <AcceptDialog group={accepting} seqOf={seqOf} opName={opName} onClose={() => setAccepting(null)}
          onDone={() => { setAccepting(null); refresh() }} />
      )}
      {removing && (
        <RemoveMarkModal
          mark={{ qty_done: removing.qty_done, bom_assembly: { assembly_mark: `${removing.old_mark} · ${removing.wo_code}` } }}
          isPending={removePending}
          onClose={() => setRemoving(null)}
          onSubmit={submitRemove}
        />
      )}
    </div>
  )
}

/** Accept one changed row on every open WO holding it. Each WO keeps its qty
 *  (decision 14); when the WOs of one operation — with those already on the
 *  target row (ruling 21) — together exceed the new BOM qty, a qty per WO is
 *  asked and any total above it blocks Save. */
interface QtyRow { work_order_id: number; wo_code: string; qty_planned: number; qty_done: number; op: number; onTarget: boolean }

function AcceptDialog({ group, seqOf, opName, onClose, onDone }: {
  group: Group
  seqOf: Map<number, number>
  opName: (woId: number) => string
  onClose: () => void
  onDone: () => void
}) {
  const d0 = group.first
  const newQty = d0.new_qty
  const opOf = (woId: number) => seqOf.get(woId) ?? -1
  // the WOs moved by the accept, then the WOs of the same operation already on the target row
  const rows: QtyRow[] = group.wos.map(w => ({ work_order_id: w.work_order_id, wo_code: w.wo_code, qty_planned: w.qty_planned, qty_done: w.qty_done, op: opOf(w.work_order_id), onTarget: false }))
  for (const w of group.wos) {
    for (const t of w.on_target ?? []) {
      if (!rows.some(r => r.work_order_id === t.work_order_id)) rows.push({ ...t, op: opOf(w.work_order_id), onTarget: true })
    }
  }
  const [qty, setQty] = useState<Record<number, string>>(() => Object.fromEntries(rows.map(w => [w.work_order_id, String(w.qty_planned)])))
  const [note, setNote] = useState('')
  const [breakdown, setBreakdown] = useState<QcBreakdown>(EMPTY_QC_BREAKDOWN)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const entered = (w: QtyRow) => Number(qty[w.work_order_id] || 0)
  const sumOp = (op: number, get: (w: QtyRow) => number) => rows.filter(w => w.op === op).reduce((s, w) => s + get(w), 0)
  const ops = [...new Set(rows.map(w => w.op))]
  // the server's pool total (op_total_planned) — never less than what's listed
  const opTotal = (op: number) => Math.max(sumOp(op, w => w.qty_planned), ...group.wos.filter(w => opOf(w.work_order_id) === op).map(w => w.op_total_planned ?? 0))
  const hidden = (op: number) => opTotal(op) - sumOp(op, w => w.qty_planned)
  // ask per-WO qty only when keeping every WO's qty would exceed the new BOM qty
  const askQty = newQty != null && ops.some(op => opTotal(op) > newQty)
  const over = newQty != null && ops.some(op => sumOp(op, entered) + hidden(op) > newQty)
  const badInput = rows.some(w => qty[w.work_order_id] === '' || !Number.isInteger(entered(w)) || entered(w) < 1)
  // 0 is not a quantity: a WO that no longer makes this mark uses Remove from WO (QA dry run 2026-11-27)
  const zeroQty = rows.some(w => qty[w.work_order_id] !== '' && entered(w) === 0)
  const maxFor = (w: QtyRow) => newQty == null ? undefined : Math.max(1, newQty - hidden(w.op) - (sumOp(w.op, entered) - entered(w)))
  // the server asks one QC breakdown, for the WO the accept is sent from; a WO
  // already on the target row can't go below its Done here (final review T6)
  const belowDone = group.wos.filter(w => w.qty_done > Number(qty[w.work_order_id] || 0))
  const targetBelowDone = rows.filter(w => w.onTarget && w.qty_done > entered(w))
  const primary = belowDone[0] ?? group.wos[0]
  const needsBreakdown = belowDone.length > 0
  const canSave = !over && !badInput && belowDone.length <= 1 && targetBelowDone.length === 0 && (!needsBreakdown || qcBreakdownValid(breakdown, primary.qty_done))

  async function save() {
    if (!canSave || d0.target_assembly_id == null) return
    setError(null)
    setPending(true)
    const changed = rows.filter(w => entered(w) !== w.qty_planned).map(w => ({ work_order_id: w.work_order_id, qty: entered(w) }))
    const qcNum = (s: string) => (needsBreakdown && s !== '' ? Number(s) : undefined)
    try {
      await acceptNewVersion(primary.work_order_id, {
        bom_assembly_id: d0.bom_assembly_id,
        target_assembly_id: d0.target_assembly_id,
        apply_to_other_wos: true,
        qty_by_wo: changed.length ? changed : undefined,
        note: note.trim() || undefined,
        qty_qc_passed: qcNum(breakdown.qty_qc_passed),
        qty_rework: qcNum(breakdown.qty_rework),
        qty_renew: qcNum(breakdown.qty_renew),
      })
      toast.success(`${d0.new_mark ?? d0.old_mark} accepted`)
      onDone()
    } catch (err) {
      setError(getErrorMessage(err, 'Accept failed.'))
    } finally {
      setPending(false)
    }
  }

  const title = `Accept BOM change · ${d0.new_mark ?? d0.old_mark}`
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)' }}>
      <div role="dialog" aria-label={title} style={{ background: '#fff', borderRadius: 8, padding: '22px 26px', width: 500 }}>
        <h2 style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>{title}</h2>
        <p style={{ fontSize: 12, color: 'var(--color-chrome-400)', marginBottom: 12 }}>
          {group.wos.length === 1 ? `${d0.wo_code} takes the new BOM data.` : `${group.wos.map(w => w.wo_code).join(', ')} take the new BOM data.`}
          {!askQty && ' Each WO keeps its quantity.'}
        </p>
        {askQty && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 12.5, color: 'var(--color-molten-600)', marginBottom: 6 }}>Total is above the new BOM qty ({newQty}) — enter the quantity for each WO.</div>
            {rows.map(w => {
              const max = maxFor(w)
              const tooMuch = max != null && entered(w) > max
              return (
                <label key={w.work_order_id} className="flex items-center" style={{ gap: 10, fontSize: 12.5, marginBottom: 6 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, width: 130 }}>{w.wo_code}</span>
                  <span style={{ color: 'var(--color-chrome-400)', flex: 1 }}>{w.onTarget ? 'already on the new BOM row' : opName(w.work_order_id)} · now {w.qty_planned} · done {w.qty_done}</span>
                  <input type="number" min={1} step={1} max={max} aria-label={`${w.wo_code} quantity`} value={qty[w.work_order_id]}
                    onChange={e => setQty(q => ({ ...q, [w.work_order_id]: e.target.value }))}
                    style={{ width: 80, padding: '5px 8px', fontSize: 13, borderRadius: 4, border: `1px solid ${tooMuch ? 'var(--color-ssi-600)' : 'var(--color-chrome-200)'}` }} />
                </label>
              )
            })}
            {over && <div style={{ fontSize: 11.5, color: 'var(--color-ssi-600)' }}>Total must not be above {newQty}</div>}
            {zeroQty && <div style={{ fontSize: 11.5, color: 'var(--color-ssi-600)' }}>Quantity must be at least 1 — to take this mark off a WO, close this and use Remove from WO</div>}
          </div>
        )}
        {targetBelowDone.map(w => <div key={w.work_order_id} style={{ fontSize: 11.5, color: 'var(--color-ssi-600)', marginBottom: 6 }}>{w.wo_code} is below its Done ({w.qty_done}) — change it on that WO first</div>)}
        {belowDone.length > 1 && <div style={{ fontSize: 11.5, color: 'var(--color-ssi-600)', marginBottom: 6 }}>Only one WO can go below its Done quantity per accept</div>}
        {needsBreakdown && belowDone.length === 1 && (
          <>
            <div style={{ fontSize: 12, color: 'var(--color-chrome-600)', marginTop: 4 }}>{primary.wo_code}: Done {primary.qty_done} is above the new quantity</div>
            <QcBreakdownFields value={breakdown} onChange={setBreakdown} max={primary.qty_done} />
          </>
        )}
        <label style={{ fontSize: 12, color: 'var(--color-chrome-600)', display: 'block', margin: '10px 0 4px' }}>Note</label>
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="Optional note…"
          style={{ width: '100%', padding: '8px 10px', fontSize: 13, border: '1px solid var(--color-chrome-200)', borderRadius: 4, resize: 'vertical' }} />
        {error && <div style={{ background: 'var(--color-ssi-50)', color: 'var(--color-ssi-600)', fontSize: 12.5, padding: '7px 10px', borderRadius: 6, marginTop: 10 }}>{error}</div>}
        <div className="flex justify-end gap-2" style={{ marginTop: 16 }}>
          <button type="button" onClick={onClose} style={{ padding: '7px 16px', fontSize: 13, border: '1px solid var(--color-chrome-200)', borderRadius: 4, background: '#fff', cursor: 'pointer' }}>Close</button>
          <button type="button" onClick={save} disabled={pending || !canSave}
            style={{ padding: '7px 16px', fontSize: 13, fontWeight: 600, borderRadius: 4, border: 'none', background: 'var(--color-green-800)', color: '#fff', cursor: pending || !canSave ? 'not-allowed' : 'pointer', opacity: pending || !canSave ? 0.6 : 1 }}>
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
