import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { ChevronDown, ChevronRight, Loader2, Play, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { getPlateBom, getPlateStoredNc, getPlateStoredNcZones, getPlateUsedSizes, nestPlateGroup, PLATE_NC_MAX_BYTES, PLATE_NC_MAX_FILES, readPlateNc } from '../../api/cutting-plan-plate-test'
import { getKerfs } from '../../api/cutting-plan'
import type { PlateParseResult, PlatePart } from '../../api/cutting-plan-plate-test'
import { applyBom, bomRevLabel, markKey } from './plate-qty'
import { applySquare, shownBox } from '../../lib/cuttingPlanTest/plateTurn'
import type { PlateQtyWarning } from './plate-qty'
import { clearResults, DEFAULT_MODE, emptyConfig, emptyMachineConfig, fillSuggested, groupKey, groupRequest, NEST_MODES, precheckGroup, qtyLines, rederiveFromTypedKerf, refusedText, runBlockers, settingsGaps, syncGroups, syncMachine } from './plate-setup'
import type { Change, KerfSource, MachineConfig, PlateConfig, RemnantPick, StockSize } from './plate-setup'
import type { PlateNestMode } from '../../api/cutting-plan-plate-test'
import { Fold } from './PlateFold'
import { MODE_TIP, PlateSetup } from './PlateSetup'
import type { UsedState } from './PlateSetup'
import { PlateResult } from './PlateResult'
import type { GroupRun } from './PlateResult'
import { FileDropzone } from '../bom/FileDropzone'
import type { FileRejection } from '../bom/FileDropzone'
import { InfoTip } from '../bom/InfoTip'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { useAllProjects } from '../../hooks/useProjects'
import { useProjectZones } from '../../hooks/useProjectZones'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): sibling of CP-Shape-Test for plates. Step 1 reads Tekla NC1 plate files into
// parts, grouped by grade + thickness. Nothing is saved: the result lives in this component only (no storage, no URL).
// CPP-ST-002 (CPP-D-22 a): the quantities come from the picked zone's BOM (latest revision, read only), not from a file.
const c = (name: string) => `var(--color-${name})`
const card = { background: 'white', border: `1px solid ${c('chrome-100')}`, borderRadius: 8, padding: '14px 16px' } as const
// Number helpers take whatever the API sent: null, undefined, NaN or Infinity (JSON turns Infinity into null) show "-".
type Num = number | null | undefined
const finite = (v: Num): v is number => typeof v === 'number' && Number.isFinite(v)
const n = (v: Num, dp = 0) => (finite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : '-')
const mm = (v: Num) => (finite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-')
const kg = (v: Num) => (!finite(v) ? '-' : v >= 1000 ? `${n(v / 1000, 2)} t` : `${n(v, 1)} kg`) // 19.0 kg, 1.25 t
// a sum with one missing value is unknown ("-"), not that value read as 0
const sum = (vs: Num[]) => vs.reduce<number>((s, v) => s + (finite(v) ? v : NaN), 0)
const plural = (v: Num, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`
const KB = PLATE_NC_MAX_BYTES / 1024
const LIMITS = `up to ${n(PLATE_NC_MAX_FILES)} files, ${KB} KB each`
const WARN_LINES = 8
const input = { height: 30, fontSize: 12, border: `1px solid ${c('chrome-200')}`, borderRadius: 4, background: 'white', padding: '0 6px', color: c('chrome-900') } as const
const gt = (g: { grade: string | null; thicknessMm: number | null }) => `${g.grade ?? 'no grade'} ${mm(g.thicknessMm)} mm`
// CPP-ST-040: the outline box (arcs included) from the parse; the header size only if an old reply has no box
// CPP-ST-035: the turned box when the part was squared up, else the NC1 outline box
const outerText = (p: PlatePart) => { const b = shownBox(p); return b ? `${mm(b.widthMm)} × ${mm(b.lengthMm)}` : `${mm(p.widthMm)} × ${mm(p.lengthMm)}` }
// largest diameter first; a slot (CPP-ST-038) after the round holes of its diameter: "Ø26 × 4 · Ø26 × 29 slot × 2"
const holesText = (p: PlatePart) => p.holes.length
  ? [...p.holes].sort((a, b) => b.diameterMm - a.diameterMm || (a.slotMm ?? -1) - (b.slotMm ?? -1))
    .map(h => (h.slotMm != null ? `Ø${mm(h.diameterMm)} × ${mm(h.slotMm)} slot × ${n(h.count)}` : `Ø${mm(h.diameterMm)} × ${n(h.count)}`)).join(' · ')
  : null

// CPP-ST-047: where the parts came from; the last action wins (a zone pick loads the stored files, a drop loads the dropped ones)
interface Run { source: 'stored' | 'drop'; dropped: number; result: PlateParseResult; leftOut: { file: string; reason: string }[] }
type Section = { key: string; title: string; lines: string[] }

// one molten box section: bold first line, then the items (8 at most, then "Show all")
function WarnSection({ s, showAll, onShowAll }: { s: Section; showAll: boolean; onShowAll: () => void }) {
  return (
    <div>
      <div style={{ fontWeight: 700 }}>{s.title}</div>
      {(showAll ? s.lines : s.lines.slice(0, WARN_LINES)).map((l, i) => <div key={i}>{l}</div>)}
      {s.lines.length > WARN_LINES && !showAll && (
        <button onClick={onShowAll} style={{ background: 'none', border: 'none', padding: 0, marginTop: 4, cursor: 'pointer', fontSize: 12, color: c('steel-800') }}>{`Show all ${n(s.lines.length)}`}</button>
      )}
    </div>
  )
}

const marks = (k: number) => `${n(k)} ${k === 1 ? 'mark' : 'marks'}`
function bomSections(ws: PlateQtyWarning[]): Section[] {
  const out: Section[] = []
  const add = (key: string, title: (k: number) => string, lines: string[]) => { if (lines.length) out.push({ key, title: title(lines.length), lines }) }
  add('qty', k => `Quantity differs: ${marks(k)} - BOM qty used`, ws.flatMap(w => w.kind === 'qty' ? [`${w.mark} - NC1 qty ${n(w.ncQty)}, BOM qty ${n(w.bomQty)}`] : []))
  add('noNc', k => `No NC file: ${marks(k)} - not nested`, ws.flatMap(w => w.kind === 'noNc' ? [`${w.mark} - ${n(w.bomQty)} pcs in the BOM`] : []))
  add('notInBom', k => `Not in the BOM: ${marks(k)} - NC1 qty kept`, ws.flatMap(w => w.kind === 'notInBom' ? [`${w.mark} - NC1 qty ${n(w.ncQty)}`] : []))
  add('gradeThickness', k => `Grade/thickness differs: ${marks(k)} - NC1 values used`, ws.flatMap(w => w.kind === 'gradeThickness' ? [`${w.mark} - NC1 ${gt(w.nc)}, BOM ${gt(w.bom)}`] : []))
  return out
}

/** CPP-ST-040: step 1 quantity warnings, from the used qty (qtyLines, the same lines the Run pre-check gives). */
function qtySections(groups: { grade: string | null; thicknessMm: number }[], parts: { grade: string | null; thicknessMm: number; mark: string; qty: number }[]): Section[] {
  const q = groups.map(g => qtyLines(g, parts))
  const overGroup = q.flatMap(x => (x.overGroup ? [x.overGroup] : []))
  const overMark = q.flatMap(x => x.overMark)
  const zero = q.flatMap(x => x.zero)
  const out: Section[] = []
  if (overGroup.length + overMark.length) {
    const k = [...(overMark.length ? [marks(overMark.length)] : []), ...(overGroup.length ? [`${n(overGroup.length)} ${overGroup.length === 1 ? 'group' : 'groups'}`] : [])].join(', ')
    out.push({ key: 'overLimit', title: `Over the limit: ${k} - not nested`, lines: [...overGroup, ...overMark] })
  }
  if (zero.length) out.push({ key: 'qtyZero', title: `Qty 0: ${marks(zero.length)} - not nested`, lines: zero })
  return out
}

type StoredState = null | { status: 'loading' } | { status: 'none' } | { status: 'loaded'; files: number; missing: string[] } | { status: 'error'; message: string }

export function PlateTestPanel() {
  const [run, setRun] = useState<Run | null>(null)
  const [stored, setStored] = useState<StoredState>(null)
  const pickSeq = useRef(0) // CPP-ST-047: counts zone picks; a reply of an older pick is dropped
  const dropSeq = useRef(-1) // the pick that was current at the last drop
  const [reading, setReading] = useState<number | null>(null) // files being read
  const [showAll, setShowAll] = useState<Record<string, boolean>>({})
  // the zone whose BOM sets the quantities; kept when new NC files are dropped
  const projects = useAllProjects()
  const [projectId, setProjectId] = useState<number | null>(null)
  const [zoneId, setZoneId] = useState<number | null>(null)
  const zones = useProjectZones(projectId ?? undefined)
  const picked = projectId != null && zoneId != null
  const ncZonesQ = useQuery({ queryKey: ['cp-plate-test', 'nc-zones', projectId], queryFn: () => getPlateStoredNcZones(projectId!), enabled: projectId != null })
  const ncZones = new Set(ncZonesQ.data?.zone_ids ?? [])
  const bomQ = useQuery({ queryKey: ['cp-plate-test', 'bom', projectId, zoneId], queryFn: () => getPlateBom(projectId!, zoneId!), enabled: picked })
  const bom = picked ? bomQ.data : undefined
  const bomRows = bom?.rows.length ? bom.rows : null // no BOM, or no plate in it: the NC1 quantities are used
  // step 2 + 3 (CPP-ST-003 / ST-004): page state only, nothing is saved
  const [cfg, setCfg] = useState<PlateConfig>(emptyConfig)
  const [machine, setMachine] = useState<MachineConfig>(emptyMachineConfig) // CPP-D-34 a: per thickness
  const [kerfs, setKerfs] = useState<KerfSource>(undefined)
  // the latest kerf table for newGroups: onFiles awaits the server, so its closure can hold kerfs from before they came
  const kerfsNow = useRef<KerfSource>(undefined)
  const kerfAsked = useRef(false)
  const [results, setResults] = useState<Record<string, GroupRun>>({})
  const [running, setRunning] = useState<{ i: number; of: number; current: string; waiting: string[] } | null>(null)
  // CPP-ST-037: "Use NC1 quantities" when no NC1 mark is in the zone's BOM; cleared on a project or zone change
  const [useNc, setUseNc] = useState(false)
  const [mode, setMode] = useState<PlateNestMode>(DEFAULT_MODE) // CPP-ST-032: not saved between visits
  const [warnOpen, setWarnOpen] = useState(false)
  const [partsOpen, setPartsOpen] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  const ver = useRef<Record<string, number>>({}) // bumped when a group's result is cleared, so a reply to an older run is dropped

  // the results a change clears (ST-004 AC7); a machine value change clears nothing
  function clear(change: Change, keys: string[]) {
    const left = clearResults(Object.fromEntries(keys.map(k => [k, 1])), change)
    for (const k of keys) if (!(k in left)) ver.current[k] = (ver.current[k] ?? 0) + 1
    setResults(prev => clearResults(prev, change))
  }
  // new groups get their pilot sizes and suggestions; the Plate tab kerf table is read once, when the first group appears
  function newGroups(gs: { grade: string | null; thicknessMm: number }[]) {
    // ST-060: the auto fill; only a group that is new gets pilot sizes (a size list the user emptied stays empty)
    setCfg(prev => fillSuggested(syncGroups(prev, gs), gs.filter(g => !(groupKey(g) in prev.stock)), kerfsNow.current).cfg)
    setMachine(prev => syncMachine(prev, gs))
    clear({ kind: 'parts' }, keys)
    if (gs.length && !kerfAsked.current) {
      kerfAsked.current = true
      getKerfs()
        .then(rows => { kerfsNow.current = rows; setKerfs(rows); setCfg(prev => fillSuggested(prev, [], rows).cfg) })
        .catch(() => { kerfsNow.current = 'error'; setKerfs('error') })
    }
  }

  async function onFiles(accepted: File[], rejected: FileRejection[]) {
    dropSeq.current = pickSeq.current
    // FileDropzone's size text is in MB; the limit here is KB
    const dropLeftOut = rejected.map(r => ({
      file: r.file.name,
      reason: r.reason.startsWith('File exceeds') ? `File exceeds ${KB} KB (${Math.ceil(r.file.size / 1024)} KB)` : r.reason,
    }))
    let dropped = rejected.length // plus the files the server counts: non-plate NC files are not counted
    const empty: PlateParseResult = { files: 0, parts: [], groups: [], warnings: [] }
    if (!accepted.length) { setRun({ source: 'drop', dropped, result: empty, leftOut: dropLeftOut }); setShowAll({}); newGroups([]); return }
    setReading(accepted.length)
    try {
      const result = await readPlateNc(accepted)
      dropped += result.files
      setRun({ source: 'drop', dropped, result, leftOut: [...dropLeftOut, ...result.warnings] })
      setShowAll({})
      newGroups(result.groups)
    } catch (e) {
      toast.error(isAxiosError(e) && e.response?.status === 413
        ? `Too many files or files too big: ${LIMITS}.`
        : getErrorMessage(e, 'Could not read the NC files'))
    } finally { setReading(null) }
  }

  // a new project or zone clears the results at once (ST-004 AC7); new BOM quantities arriving clear them again (effect below)
  function pickZone(p: number | null, z: number | null) {
    // CPP-ST-041 (CPP-D-44): another project = another job. Stock sizes, Use boxes, edge margins, spacing, kerf and machine
    // values go back to their start values (pilot sizes, suggestions, legacy machine values) and the Fill note goes. A zone
    // change in the same project keeps them; so does the first pick (no project before). Remnant and square-up values stay.
    if (projectId != null && p !== projectId) {
      const start = emptyConfig()
      // a remnant / square value the user emptied stays empty (its edited key is kept)
      const keepEdited = Object.fromEntries(Object.entries(cfg.edited).filter(([k]) => k.startsWith('remnant-') || k === 'square'))
      setCfg(prev => fillSuggested(syncGroups({ ...start, remnant: prev.remnant, squareMm: prev.squareMm, edited: keepEdited }, groups), groups, kerfsNow.current).cfg)
      setMachine(syncMachine(emptyMachineConfig(), groups))
    }
    setProjectId(p); setZoneId(z); setShowAll({}); setUseNc(false)
    clear({ kind: 'parts' }, keys)
    // CPP-ST-047 (CPP-D-83): the parts of the zone's stored NC1 files; a late reply never overwrites a newer pick or a drop
    const seq = ++pickSeq.current
    if (run?.source === 'stored') { setRun(null); newGroups([]) } // those parts belong to the old zone
    if (p == null || z == null) { setStored(null); return }
    setStored({ status: 'loading' })
    getPlateStoredNc(p, z).then(res => {
      if (seq !== pickSeq.current) return
      if (res.stored.files === 0) { setStored({ status: 'none' }); return }
      if (dropSeq.current !== seq) {
        setRun({ source: 'stored', dropped: res.files, result: res, leftOut: res.warnings })
        setShowAll({})
        newGroups(res.groups)
      }
      setStored({ status: 'loaded', files: res.stored.files, missing: res.stored.missing })
    }).catch(e => {
      if (seq === pickSeq.current) setStored({ status: 'error', message: getErrorMessage(e, 'unknown error') })
    })
  }

  const r = run?.result
  // the parts always come from the merge (no BOM rows: the NC1 quantities, no warnings); the groups too, but without BOM
  // rows they stay as the server made them (it also handles a missing or overflowed weight)
  // CPP-ST-035 (CPP-D-62 a): the one place parts are squared up, by the page value; everything below reads these parts
  const squared = useMemo(() => (r ? r.parts.map(p => applySquare(p, cfg.squareMm)) : []), [r, cfg.squareMm])
  const merged = useMemo(() => (r ? applyBom(squared, bomRows) : null), [r, squared, bomRows])
  const parts = merged?.parts ?? []
  // ST-005: the 2D view joins the nest placements with the NC1 geometry by markKey (marks are unique over the parse)
  const geometry = useMemo(() => new Map(squared.map(p => [markKey(p.mark), p.geometry])), [squared])
  const cutMm = useMemo(() => new Map(squared.filter(p => p.cutLengthMm != null).map(p => [markKey(p.mark), p.cutLengthMm as number])), [squared]) // CPP-ST-031: per piece, for Loss
  const turnDeg = useMemo(() => new Map(squared.flatMap(p => (p.turnDeg ? [[markKey(p.mark), p.turnDeg] as const] : []))), [squared])
  const groups = (bomRows ? merged?.groups : r?.groups) ?? []
  const pieces = sum(parts.map(p => p.qty))
  const weight = sum(groups.map(g => g.weightKg))
  const area = sum(groups.map(g => g.areaM2))
  const allRead = run ? parts.length === run.dropped : false
  const leftOut = run?.leftOut ?? []
  const sections: Section[] = [
    ...(leftOut.length ? [{ key: 'left', title: `Left out: ${n(leftOut.length)} of ${n(run?.dropped)} ${run?.dropped === 1 ? 'file' : 'files'}`, lines: leftOut.map(w => `${w.file} - ${w.reason}`) }] : []),
    ...(run?.source === 'stored' && stored?.status === 'loaded' && stored.missing.length ? [{ key: 'noStored', title: `No stored NC1 file: ${n(stored.missing.length)} plate ${stored.missing.length === 1 ? 'mark' : 'marks'} - not in the parts`, lines: stored.missing }] : []),
    ...qtySections(groups, parts),
    ...(parts.length ? bomSections(merged?.warnings ?? []) : []), // nothing to compare when no NC part was read
  ]
  const hasBom = bomRows != null && parts.length > 0
  const keys = groups.map(groupKey)
  // CPP-ST-037: BOM plate rows read, NC1 parts read, and not one mark matched: the zone is probably wrong
  const noMatch = !!merged?.noMatch
  const nNc = parts.length
  const noMatchText = nNc === 1
    ? `The NC1 mark is not in the BOM of zone ${bom ? `${bom.zone.code} · ${bom.zone.label}` : ''}. The zone may be wrong.`
    : `None of the ${n(nNc)} NC1 marks is in the BOM of zone ${bom ? `${bom.zone.code} · ${bom.zone.label}` : ''}. The zone may be wrong.`
  const blockers = [
    ...(picked && bomQ.isFetching ? ['Wait for the BOM quantities'] : []),
    ...(stored?.status === 'loading' ? ['Wait for the stored NC1 files'] : []),
    ...(noMatch && !useNc ? ['Check the zone, or tick Use NC1 quantities'] : []),
    ...(groups.length && kerfs === undefined ? ['Wait for the kerf table'] : []),
    ...runBlockers(groups, cfg),
  ]
  // layout C: Setup folds to one line and opens by itself when a group has no stock size or a nesting value is empty (ST-060)
  const gaps = settingsGaps(cfg, machine, groups.length > 0 && kerfs === undefined, true)
  const notReady = groups.filter(g => !(cfg.stock[groupKey(g)] ?? []).some(x => x.use)).length
  const missingNow = notReady + gaps.nest.length
  const prevMissing = useRef(0)
  useEffect(() => { if (missingNow > prevMissing.current) setSetupOpen(true); prevMissing.current = missingNow }, [missingNow])
  useEffect(() => { if (noMatch && !useNc) setWarnOpen(true) }, [noMatch, useNc])
  const warnCount = (noMatch ? 1 : 0) + sections.length + (blockers.length ? 1 : 0)
  const canRun = run != null && parts.length > 0
  const off = !canRun || blockers.length > 0 || running != null
  // other BOM quantities (another zone, or the same zone read again with new rows): the nested ones are out of date
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keys / clear are read at that moment on purpose
  useEffect(() => { clear({ kind: 'parts' }, keys) }, [bom])

  // CPP-ST-032: a mode change clears every result at once, like a margin change
  const onMode = (m: PlateNestMode) => { if (m !== mode) { setMode(m); clear({ kind: 'mode' }, keys) } }
  const onThickness = (t: number, field: 'marginMm' | 'spacingMm' | 'kerfMm', v: number | null) => {
    setCfg(p => {
      const next = { ...p, byThickness: { ...p.byThickness, [t]: { ...p.byThickness[t], [field]: v } }, edited: { ...p.edited, [`${({ spacingMm: 'spacing', kerfMm: 'kerf', marginMm: 'margin' } as const)[field]}-${t}`]: true as const } }
      // ST-060 AC5: a typed kerf fills the margin and spacing of that thickness (same rule as a kerf from the table)
      // L3 2026-12-11: at 16 mm a typed kerf also works out again a margin and spacing that were auto-filled from kerf 15
      return field === 'kerfMm' ? fillSuggested(rederiveFromTypedKerf(next, t), [], kerfs).cfg : next
    })
    clear({ kind: 'thickness', thicknessMm: t }, keys)
  }
  const onRemnant = (field: keyof PlateConfig['remnant'], v: number | null) => { setCfg(p => ({ ...p, remnant: { ...p.remnant, [field]: v }, edited: { ...p.edited, [`remnant-${field}`]: true } })); clear({ kind: 'remnant' }, keys) }
  // CPP-ST-035: the parts are squared up again by the new value (no new parse) and every nest result is cleared
  const onSquare = (v: number | null) => { setCfg(p => ({ ...p, squareMm: v, edited: { ...p.edited, square: true } })); clear({ kind: 'square' }, keys) }
  // CPP-ST-043 (CPP-D-47 b): sizes used in past Plate uploads, read once when step 2 first shows and kept for the page visit
  const qc = useQueryClient()
  const usedQ = useQuery({ queryKey: ['cp-plate-test', 'used-sizes'], queryFn: getPlateUsedSizes, enabled: parts.length > 0, staleTime: Infinity, gcTime: Infinity, refetchOnWindowFocus: false, retry: false })
  // CPP-D-121 b: the group's last result may carry one suggested longer size; it goes with the result, so a change to the group clears it
  const suggestions = Object.fromEntries(Object.entries(results).flatMap(([k, r]) => (r.result?.suggestion ? [[k, r.result.suggestion]] : [])))
  const usedSizes: UsedState = { status: usedQ.isError ? 'error' : usedQ.data ? 'ready' : 'loading', list: usedQ.data ?? [] }
  const onStock = (key: string, s: StockSize[]) => { setCfg(p => ({ ...p, stock: { ...p.stock, [key]: s } })); clear({ kind: 'group', key }, keys) }
  // CPP-ST-057: a pick change clears that group's result only
  const onPicks = (key: string, picks: RemnantPick[]) => { setCfg(p => ({ ...p, remnantPicks: { ...p.remnantPicks, [key]: picks } })); clear({ kind: 'group', key }, keys) }

  // one request per group, one after another (Cloud Run has 1 CPU); a 400 shows on its group and the others go on.
  // CPP-ST-036: a group over the limits (or with nothing to send) is not sent and says why; qty 0 marks are left out
  // with a note, the rest of their group runs.
  async function runNesting() {
    // the long "Sizes used before" must be in every request (CPP-D-117 a): if Run is pressed while that list is still loading, wait for it
    const used = usedQ.data ?? await qc.fetchQuery({ queryKey: ['cp-plate-test', 'used-sizes'], queryFn: getPlateUsedSizes, staleTime: Infinity }).catch(() => undefined)
    const all = groups.map(g => ({ g, k: groupKey(g), v: ver.current[groupKey(g)] ?? 0, pre: precheckGroup(g, parts) }))
    for (const { k, pre } of all) if (pre.blocked) setResults(p => ({ ...p, [k]: { blocked: pre.blocked!, notes: pre.notes } }))
    const list = all.filter(x => !x.pre.blocked).map(x => ({ ...x, req: groupRequest(x.g, cfg, parts, mode, used) }))
    const failed: { k: string; v: number; e: unknown; notes: string[] }[] = []
    for (let i = 0; i < list.length; i++) {
      const { g, k, v, req, pre } = list[i]
      setRunning({ i: i + 1, of: list.length, current: k, waiting: list.slice(i + 1).map(x => x.k) })
      try {
        const res = await nestPlateGroup(req)
        if ((ver.current[k] ?? 0) === v) setResults(p => ({ ...p, [k]: { result: res, notes: pre.notes } }))
      } catch (e) {
        if (isAxiosError(e) && e.response?.status === 400) { if ((ver.current[k] ?? 0) === v) setResults(p => ({ ...p, [k]: { error: refusedText(g, e.response?.data?.message), notes: pre.notes } })) }
        else failed.push({ k, v, e, notes: pre.notes })
      }
    }
    setRunning(null)
    if (failed.length && failed.length === list.length) toast.error(getErrorMessage(failed[0].e, 'Could not run nesting'))
    else for (const f of failed) if ((ver.current[f.k] ?? 0) === f.v) setResults(p => ({ ...p, [f.k]: { error: getErrorMessage(f.e, 'Could not run nesting'), notes: f.notes } }))
  }

  const th = { padding: '8px 10px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, whiteSpace: 'nowrap' } as const
  const td = { padding: '8px 10px' } as const
  const right = { ...td, textAlign: 'right' } as const
  // tipEnd: the tooltip opens leftwards, so it is not clipped at the right edge
  const cols: { h: string; tip?: string; right?: boolean; tipEnd?: boolean }[] = [
    { h: 'Mark' }, { h: 'Grade' }, { h: 'Thickness (mm)', right: true },
    { h: 'Outer size (mm)', tip: 'Outline box of the part, arcs included: the same box the nesting and the plate view use.', right: true },
    ...(hasBom
      ? [{ h: 'NC1 qty', tip: 'Quantity written in the NC1 file.', right: true }, { h: 'BOM qty', tip: 'Quantity in the BOM of the picked zone (latest revision). When the two differ, this one is nested.', right: true }]
      : [{ h: 'Pcs', tip: 'Quantity written in the NC1 file.', right: true }]),
    { h: 'Area (m²)', tip: 'Per piece: outline less cut-outs. Holes are not taken off.', right: true },
    { h: 'Weight (kg)', tip: 'Per piece. Holes are not taken off. The group line shows the total weight.', right: true },
    { h: 'Cut length (mm)', tip: 'Per piece: torch path round the outline and every hole.', right: true, tipEnd: true },
    { h: 'Holes (mm)', tip: 'Holes per piece, by diameter. Round holes drawn as two half-arcs are counted too.', tipEnd: true },
  ]

  const small = { fontSize: 12, color: c('chrome-600') } as const
  const molten = { color: c('molten-600') } as const
  // the mode's sub-text hangs off an InfoTip next to the label, outside it, so hovering or clicking the icon never picks the mode
  const radio = (m: (typeof NEST_MODES)[number]) => (
    <span key={m.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: m.ready ? c('chrome-900') : c('chrome-400'), cursor: m.ready ? 'pointer' : 'default' }}>
        <input type="radio" name="nesting-mode" value={m.id} checked={mode === m.id} disabled={!m.ready} onChange={() => { if (m.ready) onMode(m.id) }} style={{ accentColor: c('chrome-900') }} />
        {m.name}
      </label>
      <InfoTip label={`About ${m.name}`} text={m.tip ?? `${m.name}: ${m.sub}`} />
    </span>
  )
  const blockerLine = blockers.length ? `${blockers[0]}${blockers.length > 1 ? ` · and ${n(blockers.length - 1)} more` : ''}` : null
  const showDrop = !(stored?.status === 'loaded' && run?.source === 'stored')
  const setupSummary = (
    <>
      <span style={notReady ? molten : undefined}>{notReady ? `${n(notReady)} of ${n(groups.length)} ${groups.length === 1 ? 'group needs' : 'groups need'} stock sizes` : `${n(groups.length)} ${groups.length === 1 ? 'group' : 'groups'} ready`}</span>
      <span>·</span>
      {kerfs === undefined && groups.length > 0
        ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Loader2 size={12} className="animate-spin" />Loading kerf values…</span>
        : <span style={gaps.nest.length ? molten : undefined}>{gaps.nest.length ? `${n(gaps.nest.length)} ${gaps.nest.length === 1 ? 'value needs' : 'values need'} input` : 'Advanced settings filled'}</span>}
    </>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
      <div data-testid="plate-bom" style={{ ...card, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: c('chrome-600') }}>
            Project
            <select aria-label="Project" value={projectId ?? ''} onChange={e => pickZone(e.target.value ? Number(e.target.value) : null, null)} style={{ ...input, minWidth: 200, maxWidth: 240 }}>
              <option value="">Pick a project…</option>
              {(projects.data ?? []).map(p => <option key={p.id} value={p.id}>{`${p.project_code} · ${p.name}`}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: c('chrome-600') }}>
            Zone
            <select aria-label="Zone" value={zoneId ?? ''} disabled={projectId == null} onChange={e => pickZone(projectId, e.target.value ? Number(e.target.value) : null)} style={{ ...input, minWidth: 150, maxWidth: 190 }}>
              <option value="">{projectId == null ? 'Pick a project first' : 'Pick a zone…'}</option>
              {(zones.data ?? []).map(z => <option key={z.id} value={z.id}>{`${z.code} · ${z.label}${ncZones.has(z.id) ? ' · NC1 stored' : ''}`}</option>)}
            </select>
          </label>
          <div role="radiogroup" aria-label="Nesting mode" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span style={{ ...small, display: 'inline-flex', alignItems: 'center', gap: 4 }}>Mode<InfoTip label="About nesting mode" text={MODE_TIP} /></span>
            {NEST_MODES.map(radio)}
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12 }}>
            {blockerLine && <span id="run-reasons" data-testid="run-reason" style={{ fontSize: 12, color: c('molten-600') }}>{blockerLine}</span>}
            <button onClick={runNesting} disabled={off} aria-describedby={blockers.length ? 'run-reasons' : undefined}
              style={{ height: 32, padding: '0 14px', fontSize: 13, fontWeight: 600, background: c('ssi-600'), color: 'white', border: 'none', borderRadius: 6, cursor: off ? 'default' : 'pointer', opacity: off ? 0.4 : 1, display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
              {running ? <><Loader2 size={14} className="animate-spin" />{`Nesting ${running.i} of ${running.of}…`}</> : <><Play size={14} />Run nesting</>}
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div data-testid="plate-bom-status" style={{ ...small, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            {!picked ? 'No zone picked: the NC1 quantities are used.'
              : bomQ.isLoading ? <><Loader2 size={14} className="animate-spin" />Reading the BOM…</>
              : bomQ.isError ? <span style={molten}>{`Could not read the BOM: ${getErrorMessage(bomQ.error, 'unknown error')}. The NC1 quantities are used.`}</span>
              : !bom?.revisions.length ? <span style={molten}>No BOM for this zone. The NC1 quantities are used.</span>
              : !bom.rows.length ? <span style={molten}>{`${bomRevLabel(bom.revisions)} has no plate (PL / PLT) parts. The NC1 quantities are used.`}</span>
              : <>
                  <b style={{ color: c('chrome-900') }}>{bomRevLabel(bom.revisions)}</b>
                  {` · ${plural(bom.rows.length, 'plate mark')} · ${n(sum(bom.rows.map(x => x.qty)))} pcs`}
                  {bom.shapes.rows > 0 && ` · ${n(bom.shapes.rows)} shape ${bom.shapes.rows === 1 ? 'mark' : 'marks'} · ${n(bom.shapes.pieces)} pcs ignored`}
                  {bom.shapes.rows > 0 && <InfoTip label="About ignored shapes" text="Shapes are not plates; they are left out of this plan." />}
                </>}
            {stored && (
              <span data-testid="plate-stored-nc" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                {stored.status === 'loading' ? <><Loader2 size={14} className="animate-spin" />Reading the stored NC1 files…</>
                  : stored.status === 'none' ? <span style={molten}>No NC1 files are stored for this zone's BOM. Drop the NC1 files here.</span>
                  : stored.status === 'error' ? <span style={molten}>{`Could not read the stored NC1 files: ${stored.message}. Drop the NC1 files here.`}</span>
                  : run?.source === 'stored' ? ` · ${plural(stored.files, 'stored NC1 file')}`
                  : null}
              </span>
            )}
          </div>
          {warnCount > 0 && (
            <button type="button" data-testid="warnings-toggle" aria-expanded={warnOpen} onClick={() => setWarnOpen(o => !o)}
              style={{ marginLeft: 'auto', background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600, color: c('molten-600') }}>
              <TriangleAlert size={13} />{`${n(warnCount)} ${warnCount === 1 ? 'warning' : 'warnings'}`}{warnOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
          )}
        </div>
        {warnCount > 0 && warnOpen && (
          <div data-testid="plate-warnings" style={{ display: 'flex', flexDirection: 'column', gap: 8, background: c('molten-50'), border: `1px solid ${c('molten-100')}`, borderRadius: 8, padding: 12, fontSize: 12, color: c('molten-600') }}>
            {noMatch && (
              <div data-testid="plate-no-match" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 13, fontWeight: useNc ? 600 : 700, color: useNc ? c('chrome-600') : c('molten-600') }}>{noMatchText}</div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: c('chrome-900'), cursor: 'pointer', alignSelf: 'flex-start' }}>
                  <input data-testid="use-nc-qty" type="checkbox" checked={useNc} onChange={e => setUseNc(e.target.checked)} style={{ accentColor: c('chrome-900') }} />
                  Use NC1 quantities
                </label>
              </div>
            )}
            {blockers.length > 0 && <WarnSection s={{ key: 'blockers', title: 'Run is blocked', lines: blockers }} showAll={!!showAll.blockers} onShowAll={() => setShowAll(a => ({ ...a, blockers: true }))} />}
            {sections.map(sec => <WarnSection key={sec.key} s={sec} showAll={!!showAll[sec.key]} onShowAll={() => setShowAll(a => ({ ...a, [sec.key]: true }))} />)}
          </div>
        )}
        {showDrop && <FileDropzone acceptedFormats={['.nc1', '.nc']} maxFiles={PLATE_NC_MAX_FILES} maxSizeBytes={PLATE_NC_MAX_BYTES} disabled={reading != null || stored?.status === 'loading'}
          hint={`.nc1 or .nc plate files from Tekla · ${LIMITS} · dropping again replaces the list`} onFilesAdded={onFiles} />}
        {reading != null && (
          <div data-testid="plate-reading" style={{ display: 'flex', alignItems: 'center', gap: 6, ...small }}>
            <Loader2 size={14} className="animate-spin" />{`Reading ${plural(reading, 'file')}…`}
          </div>
        )}
        {!run && reading == null && <div style={small}>Each file becomes one row, grouped by grade and thickness.</div>}
        {run && !parts.length && <div style={small}>{leftOut.length ? 'No plate parts read. Open the warnings above.' : 'No plate files found.'}</div>}
      </div>

      {run && parts.length > 0 && r && (
        <>
          <Fold testId="plate-parts-fold" title="Parts" open={partsOpen} onToggle={() => setPartsOpen(o => !o)}
            summary={<span>{`${plural(parts.length, 'part')} · ${plural(groups.length, 'group')} · ${n(pieces)} pcs · ${finite(area) ? `${n(area, 2)} m²` : '-'}`}</span>}>
          <div data-testid="plate-totals" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
            {[
              { v: `${n(parts.length)} of ${n(run.dropped)}`, l: 'Files read', color: allRead ? c('green-800') : c('molten-600'), sub: r.nonPlate ? `${n(r.nonPlate)} non-plate ${r.nonPlate === 1 ? 'file' : 'files'} skipped` : undefined },
              { v: n(groups.length), l: 'Groups', tip: 'Grade + thickness. Each group is nested on its own plates.' },
              { v: n(parts.length), l: 'Parts' },
              { v: n(pieces), l: 'Pieces', tip: hasBom ? 'BOM quantity where the mark is in it, else the NC1 quantity.' : 'Quantity written in the NC1 files. Pick a zone with a BOM to set the real quantity.' },
              { v: kg(weight), l: 'Weight', tip: 'Plate area × NC1 unit weight (thickness × 7,850 kg/m³). Holes are not taken off, as in the Tekla Part List.' },
              { v: finite(area) ? `${n(area, 2)} m²` : '-', l: 'Area', tip: 'Plate outline less its cut-outs, all pieces. Holes are not taken off, as in the Tekla Part List.', tipEnd: true },
            ].map((t: { v: string; l: string; color?: string; tip?: string; tipEnd?: boolean; sub?: string }) => (
              <div key={t.l} style={card}>
                <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 700, color: t.color ?? c('chrome-900') }}>{t.v}</div>
                <div style={{ fontSize: 12, color: c('chrome-600'), display: 'flex', alignItems: 'center', gap: 4 }}>{t.l}{t.tip && <InfoTip label={`About ${t.l.toLowerCase()}`} text={t.tip} align={t.tipEnd ? 'end' : 'start'} />}</div>
                {t.sub && <div data-testid="plate-nonplate" style={{ fontSize: 12, color: c('chrome-600') }}>{t.sub}</div>}
              </div>
            ))}
          </div>
          <div data-testid="plate-parts">
            <div style={{ padding: '10px 12px', fontSize: 13, color: c('chrome-600') }}>
              <b style={{ color: c('chrome-900') }}>{plural(run.dropped, 'file')}</b>{` · ${plural(groups.length, 'group')} · ${plural(parts.length, 'part')} · ${n(pieces)} pcs`}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
                <thead>
                  <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
                    {cols.map(col => (
                      <th key={col.h} style={{ ...th, textAlign: col.right ? 'right' : 'left' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{col.h}{col.tip && <InfoTip label={`About ${col.h.toLowerCase()}`} text={col.tip} align={col.tipEnd ? 'end' : 'start'} />}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groups.flatMap(g => [
                    <tr key={`g-${groupKey(g)}`} data-testid={`group-${g.grade ?? 'none'}-${g.thicknessMm}`}>
                      <td colSpan={cols.length} style={{ padding: '14px 12px 6px', borderTop: `1px solid ${c('chrome-100')}`, background: c('chrome-50') }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: c('chrome-900') }}>{`${g.grade ?? 'No grade'} · ${mm(g.thicknessMm)} mm`}</span>
                        <span style={{ fontSize: 12, color: c('chrome-600'), marginLeft: 10 }}>{`${plural(g.parts, 'part')} · ${n(g.pieces)} pcs · ${kg(g.weightKg)}`}</span>
                      </td>
                    </tr>,
                    ...parts.filter(p => groupKey(p) === groupKey(g)).map(p => (
                      <tr key={`${p.mark}|${p.file}`} data-testid={`part-${p.mark}`} style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                        <td style={{ ...td, fontWeight: 600, whiteSpace: 'nowrap' }}>{p.mark}</td>
                        <td style={td}>{p.grade ?? <span style={{ color: c('chrome-400') }}>-</span>}</td>
                        <td style={right}>{mm(p.thicknessMm)}</td>
                        <td style={{ ...right, whiteSpace: 'nowrap' }}>
                          {outerText(p)}
                          {p.turnDeg ? <div data-testid="squared" style={{ fontSize: 11, color: c('chrome-600') }}>{`squared ${Math.abs(p.turnDeg).toFixed(1)}°`}</div> : null}
                        </td>
                        {hasBom ? (
                          <>
                            <td style={{ ...right, fontWeight: p.bomQty == null ? 600 : 400, color: p.bomQty == null ? c('chrome-900') : c('chrome-400') }}>{n(p.ncQty)}</td>
                            <td style={{ ...right, ...(p.bomQty == null ? { color: c('chrome-400') } : p.bomQty !== p.ncQty ? { color: c('molten-600'), fontWeight: 700 } : { color: c('chrome-900'), fontWeight: 600 }) }}>{p.bomQty == null ? '-' : n(p.bomQty)}</td>
                          </>
                        ) : <td style={right}>{n(p.qty)}</td>}
                        <td style={right}>{n(p.areaM2, 3)}</td>
                        <td style={right}>{n(p.weightKg, 2)}</td>
                        <td style={right}>{n(p.cutLengthMm)}</td>
                        <td style={{ ...td, maxWidth: 220 }}>{holesText(p) ?? <span style={{ color: c('chrome-400') }}>-</span>}</td>
                      </tr>
                    )),
                  ])}
                </tbody>
              </table>
            </div>
          </div>
          </Fold>

          <Fold testId="plate-setup-fold" title="Setup" open={setupOpen} onToggle={() => setSetupOpen(o => !o)} summary={setupSummary}>
            <PlateSetup mode={mode} showMode={false} groups={groups} cfg={cfg} machine={machine} kerfError={kerfs === 'error'} kerfLoading={groups.length > 0 && kerfs === undefined} onThickness={onThickness} onStock={onStock} onPicks={onPicks} onMachine={setMachine} onRemnant={onRemnant} onSquare={onSquare} kerfs={kerfs} usedSizes={usedSizes} suggestions={suggestions} />
          </Fold>

          <PlateResult mode={mode} cutMm={cutMm} groups={groups} results={results} running={running} geometry={geometry} turnDeg={turnDeg} machine={machine} />
        </>
      )}
    </div>
  )
}
