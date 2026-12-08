import { useEffect, useMemo, useState } from 'react'
import { X, ArrowUp, ArrowDown, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useFabStages, usePreviewFabStages, useSaveFabStages } from '../../hooks/useProjectProgress'
import type { FabStageDef, FabStageInput } from '../../api/projectProgress'

// The project's fabrication stages (2026-12-08, wiki project-fab-stages-plan):
// name + weight + order, edited by admin / BCD, read-only for everyone else.
// Fab % recalculates at once on save — the yellow box warns which marks at
// 100% would drop first.

interface Props { projectCode: string; onClose: () => void }
interface Row { key: string; id?: number; name: string; weight: string }

let keySeq = 0
const nextKey = () => `r${++keySeq}`
const toRows = (stages: FabStageDef[]): Row[] =>
  stages.filter(s => s.active).sort((a, b) => a.seq - b.seq).map(s => ({ key: nextKey(), id: s.id, name: s.name, weight: String(s.weight) }))
const toInput = (rows: Row[]): FabStageInput[] =>
  rows.map(r => ({ ...(r.id != null ? { id: r.id } : {}), name: r.name.trim(), weight: Number(r.weight) || 0 }))

const cell: React.CSSProperties = {
  height: 34, border: '1px solid #DCDCDC', borderRadius: 7, padding: '0 10px', font: 'inherit', fontSize: 13, boxSizing: 'border-box', background: 'white',
}
const iconBtn: React.CSSProperties = {
  width: 34, height: 34, border: '1px solid #DCDCDC', borderRadius: 7, background: 'white', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#555',
}

export function FabStagesModal({ projectCode, onClose }: Props) {
  const { data, isLoading } = useFabStages(projectCode)
  const preview = usePreviewFabStages(projectCode)
  const save = useSaveFabStages(projectCode)
  // null = untouched: the editor shows the saved stages until the first edit.
  const [rows, setRows] = useState<Row[] | null>(null)
  const canEdit = !!data?.can_edit
  const saved = useMemo(() => toRows(data?.stages ?? []), [data])
  const list = rows ?? saved
  const total = list.reduce((sum, r) => sum + (Number(r.weight) || 0), 0)
  const names = list.map(r => r.name.trim().toLowerCase())
  const blankName = names.some(n => !n)
  const dupName = names.find((n, i) => n && names.indexOf(n) !== i)
  const valid = total === 100 && !blankName && !dupName
  const original = useMemo(() => JSON.stringify(toInput(toRows(data?.stages ?? []))), [data])
  const dirty = JSON.stringify(toInput(list)) !== original
  const removed = (data?.stages ?? []).filter(s => !s.active && !names.includes(s.name.trim().toLowerCase()))

  // Which marks at 100% would drop — re-asked 400 ms after the last edit.
  const previewMutate = preview.mutate
  const previewReset = preview.reset
  const body = JSON.stringify(toInput(list))
  useEffect(() => {
    if (!canEdit || !valid || !dirty) { previewReset(); return }
    const t = setTimeout(() => previewMutate(JSON.parse(body)), 400)
    return () => clearTimeout(t)
  }, [body, canEdit, valid, dirty, previewMutate, previewReset])

  const update = (i: number, patch: Partial<Row>) => setRows(list.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const move = (i: number, by: number) => {
    const j = i + by
    if (j < 0 || j >= list.length) return
    const next = list.slice();
    [next[i], next[j]] = [next[j], next[i]]
    setRows(next)
  }
  const splitEvenly = () => {
    if (!list.length) return
    const base = Math.floor(100 / list.length)
    const rest = 100 - base * list.length
    setRows(list.map((r, i) => ({ ...r, weight: String(base + (i < rest ? 1 : 0)) })))
  }
  const handleSave = () => {
    save.mutate(toInput(list), {
      onSuccess: () => { toast.success('Fabrication stages saved'); onClose() },
    })
  }

  const dropping = preview.data?.dropping ?? []
  const totalOk = total === 100

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget && !save.isPending) onClose() }}
    >
      <div style={{ background: 'white', borderRadius: 12, width: '100%', maxWidth: 720, maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 22px', borderBottom: '1px solid #EFEFEF' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Fabrication stages</div>
            <div style={{ fontSize: 12, color: '#6E6E6E', marginTop: 2 }}>
              {canEdit ? 'The steps this project goes through — the fab % is weighted by these.' : 'View only — admin / BCD can change the stages.'}
            </div>
          </div>
          <button onClick={onClose} disabled={save.isPending} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8E8E8E', padding: 6 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '14px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {isLoading || !data ? (
            <div style={{ padding: 24, textAlign: 'center', color: '#8E8E8E', fontSize: 13 }}>Loading…</div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr) 100px 76px 34px', gap: 8, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: '#6E6E6E' }}>
                <span>#</span><span>STAGE NAME</span><span>WEIGHT</span><span>ORDER</span><span />
              </div>
              {!list.length && (
                <div style={{ border: '1px dashed #C8C8C8', borderRadius: 8, padding: 16, fontSize: 13, color: '#6E6E6E', textAlign: 'center' }}>
                  No stages yet{canEdit ? ' — add the first one.' : '.'}
                </div>
              )}
              {list.map((r, i) => (
                <div key={r.key} style={{ display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr) 100px 76px 34px', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 12.5, color: '#6E6E6E', textAlign: 'center' }}>{i + 1}</span>
                  <input aria-label="Stage name" value={r.name} disabled={!canEdit} maxLength={60}
                    onChange={e => update(i, { name: e.target.value })} style={{ ...cell, minWidth: 0 }} />
                  <div style={{ position: 'relative' }}>
                    <input aria-label="Weight" value={r.weight} disabled={!canEdit} inputMode="numeric"
                      onChange={e => update(i, { weight: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })}
                      style={{ ...cell, width: '100%', textAlign: 'right', paddingRight: 24, fontFamily: 'IBM Plex Mono, ui-monospace, monospace' }} />
                    <span style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#8E8E8E' }}>%</span>
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button aria-label="Move up" disabled={!canEdit || i === 0} onClick={() => move(i, -1)} style={iconBtn}><ArrowUp size={14} /></button>
                    <button aria-label="Move down" disabled={!canEdit || i === list.length - 1} onClick={() => move(i, 1)} style={iconBtn}><ArrowDown size={14} /></button>
                  </div>
                  <button aria-label="Remove stage" disabled={!canEdit} onClick={() => setRows(list.filter((_, j) => j !== i))}
                    style={{ ...iconBtn, border: 'none', color: '#8E8E8E' }}><X size={15} /></button>
                </div>
              ))}

              {canEdit && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                  <button onClick={() => setRows([...list, { key: nextKey(), name: '', weight: '0' }])}
                    style={{ ...cell, display: 'inline-flex', alignItems: 'center', gap: 4, borderStyle: 'dashed', color: '#444', cursor: 'pointer' }}>
                    <Plus size={14} /> Add stage
                  </button>
                  <button onClick={splitEvenly} style={{ ...cell, color: '#444', cursor: 'pointer' }}>Split weight evenly</button>
                  <span style={{ flexGrow: 1 }} />
                  <span style={{
                    fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 13, fontWeight: 600, padding: '5px 10px', borderRadius: 7,
                    color: totalOk ? '#1E7B3C' : '#B42318', background: totalOk ? '#E7F5EC' : '#FDECEC',
                  }}>Total {total}%</span>
                </div>
              )}

              {canEdit && blankName && <div style={{ fontSize: 12, color: '#B42318' }}>Every stage needs a name.</div>}
              {canEdit && dupName && <div style={{ fontSize: 12, color: '#B42318' }}>Two stages have the same name.</div>}
              {canEdit && removed.length > 0 && (
                <div style={{ fontSize: 12, color: '#555' }}>
                  Removed earlier: <b>{removed.map(s => s.name).join(', ')}</b> — values are kept; add a stage with the same name to bring it back.
                </div>
              )}
              {dropping.length > 0 && (
                <div style={{ background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 8, padding: '9px 12px', fontSize: 12.5, color: '#92400E', lineHeight: 1.6 }}>
                  <b>{dropping.length} mark{dropping.length === 1 ? ' is' : 's are'} at 100% today</b> and will drop with this list until the new stages are filled:
                  <div style={{ maxHeight: 96, overflowY: 'auto', marginTop: 4, fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 11.5 }}>
                    {dropping.map(d => <div key={`${d.zone}-${d.mark}`}>• {d.zone} / {d.mark}: {d.from}% → {d.to}%</div>)}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 22px', borderTop: '1px solid #EFEFEF' }}>
          <button onClick={onClose} disabled={save.isPending}
            style={{ fontSize: 13, color: '#555', padding: '7px 16px', borderRadius: 7, border: '1px solid #E0E0E0', background: 'white', cursor: 'pointer' }}>
            {canEdit ? 'Cancel' : 'Close'}
          </button>
          {canEdit && (
            <button onClick={handleSave} disabled={!valid || !dirty || save.isPending}
              style={{
                fontSize: 13, fontWeight: 700, color: 'white', padding: '7px 18px', borderRadius: 7, border: 'none',
                background: valid && dirty ? '#C8202A' : '#E3A5A9', cursor: valid && dirty ? 'pointer' : 'default',
              }}>
              {save.isPending ? 'Saving…' : 'Save stages'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
