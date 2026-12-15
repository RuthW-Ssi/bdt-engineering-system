import { useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Loader2, Package } from 'lucide-react'
import { toast } from 'sonner'
import { useDispatchDetail, useDispatchDiff, useRenameCandidates, useDispatchRenames, useUndoRename } from '../hooks/useBomDispatches'
import { usePermission } from '../hooks/usePermission'
import { getErrorMessage } from '../lib/getErrorMessage'
import { DiffWarningBanner } from '../components/bom/DiffWarningBanner'
import { DiffAggregateCard } from '../components/bom/DiffAggregateCard'
import { DiffHierarchyView } from '../components/bom/DiffHierarchyView'
import { DiffExportButtons } from '../components/bom/DiffExportButtons'
import { DiffBimComparePanel } from '../components/bom/DiffBimComparePanel'
import { RenamePairDialog } from '../components/bom/RenamePairDialog'
import { RenameHistory } from '../components/bom/RenameHistory'
import { uploadLabel } from '../lib/bom/markRev'
import { buildAssemblyStatusMap } from '../lib/bom/diffBimMatch'
import type { DispatchDiffDto, RenameKind, RenamePairDto, RenameEventDto } from '../api/dispatches'
import { useAllProjects } from '../hooks/useProjects'
import { useProgressStages } from '../hooks/useProjectProgress'

// ─── BomDispatchDetail ──────────────────────────────────────────────────────

export function BomDispatchDetail() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const dispatchId = id ? parseInt(id) : undefined
  const { data: detail, isLoading, isError } = useDispatchDetail(dispatchId, { skipGlobalErrorToast: true })
  const { data: diff, isLoading: isDiffLoading, isError: isDiffError } = useDispatchDiff(dispatchId)
  const [selectedMark, setSelectedMark] = useState<string | null>(null)

  // Pair a removed row / undo a confirmed pair / History (2026-10-21)
  const { data: candidates } = useRenameCandidates(dispatchId)
  const { data: renameList } = useDispatchRenames(dispatchId)
  const undo = useUndoRename(dispatchId ?? 0)
  const canPair = usePermission('boms', 'update') && !!candidates?.latest
  // only rows the backend offers as disappeared get a pair button
  const pairable = { ASSEMBLY: new Set((candidates?.assemblies ?? []).map(a => a.mark)), PART: new Set((candidates?.parts ?? []).map(p => p.mark)) }
  const [pairing, setPairing] = useState<{ kind: RenameKind; mark: string } | null>(null)
  const onUndo = async (r: RenamePairDto) => {
    if (!window.confirm(`ยกเลิกการจับคู่ ${r.from_mark} → ${r.to_mark} ?\nข้อมูลที่ย้ายไปตอนจับคู่จะถูกคืน`)) return
    try { await undo.mutateAsync(r.id); toast.success('ยกเลิกคู่แล้ว') } catch (e) { toast.error(getErrorMessage(e, 'ยกเลิกคู่ไม่สำเร็จ')) }
  }

  // First upload of the zone: nothing to compare (diff 204 → null). Tao 2026-10-28: never show an
  // empty diff page — go to the BOM page's Tree tab for this dispatch (replace, so Back doesn't loop).
  // The URL carries project/zone so the BOM page opens this dispatch's zone, not the last-picked one.
  if (detail && !isDiffLoading && !isDiffError && diff === null) {
    const q = new URLSearchParams({ project_id: String(detail.project_id), zone_id: String(detail.zone_id) })
    if (detail.sub_zone_id != null) q.set('sub_zone_id', String(detail.sub_zone_id))
    return <Navigate to={`/bom?${q}`} replace state={{ selectDispatch: detail.id, tab: 'tree' }} />
  }

  if (isLoading) {
    return (
      <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)' }}>
        <div className="bg-white flex items-center gap-3 border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
          <button onClick={() => navigate('/bom')} className="flex items-center justify-center rounded hover:bg-chrome-50" style={{ width: 32, height: 32, color: '#8E8E8E' }}>
            <ArrowLeft size={16} />
          </button>
          <span style={{ fontSize: 16, fontWeight: 600, color: '#C2C2C2' }}>Loading...</span>
        </div>
        <div className="flex items-center justify-center gap-2 flex-1" style={{ color: '#8E8E8E', fontSize: 13 }}>
          <Loader2 size={20} className="animate-spin" />Loading data...
        </div>
      </div>
    )
  }

  if (isError || !detail) {
    return (
      <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)' }}>
        <div className="bg-white flex items-center gap-3 border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
          <button onClick={() => navigate('/bom')} className="flex items-center justify-center rounded hover:bg-chrome-50" style={{ width: 32, height: 32, color: '#8E8E8E' }}>
            <ArrowLeft size={16} />
          </button>
          <span style={{ fontSize: 16, fontWeight: 600, color: '#C8202A' }}>Not found</span>
        </div>
        <div className="flex flex-col items-center justify-center gap-3 flex-1" style={{ color: '#8E8E8E' }}>
          <Package size={40} style={{ opacity: 0.2 }} />
          <div style={{ fontSize: 14 }}>Dispatch #{id} not found</div>
          <button onClick={() => navigate('/bom')} style={{ fontSize: 13, color: '#0C447C', textDecoration: 'underline' }}>Back to BOM</button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      {/* Header */}
      <div className="bg-white flex items-center gap-3 border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <button onClick={() => navigate('/bom')} className="flex items-center justify-center rounded hover:bg-chrome-50" style={{ width: 32, height: 32, color: '#8E8E8E' }}>
          <ArrowLeft size={16} />
        </button>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <span style={{ fontSize: 16, fontWeight: 600, color: '#1F1F1F' }}>{detail.zone.code}</span>
          {detail.sub_zone && (
            <>
              <span style={{ color: '#C2C2C2' }}>/</span>
              <span style={{ fontSize: 15, fontWeight: 500, color: '#555' }}>{detail.sub_zone.code || detail.sub_zone.name}</span>
            </>
          )}
          {/* the two versions compared, "v.5 → v.6" (2026-11-24, Tao); pre-shop keeps the BOM page's amber tag */}
          {diff && (
            <span style={{
              borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 600, marginLeft: 4,
              ...(detail.source === 'PRE_SHOP'
                ? { background: '#FAEEDA', border: '1px solid #F0D9B5', color: '#854F0B' }
                : { background: '#EFF6FF', border: '1px solid #BFDBFE', color: '#1D4ED8' }),
            }}>
              {/* a first full shop compared with the last pre-shop names that side — the two count differently */}
              {`${detail.source !== 'PRE_SHOP' && diff.prev_source === 'PRE_SHOP' ? 'Pre-shop ' : ''}${uploadLabel(diff.prev_no)} → ${uploadLabel(diff.curr_no)}`}
            </span>
          )}
        </div>
        <span data-testid="nc-file-count" className="text-chrome-600" style={{ fontSize: 12, flexShrink: 0 }}>
          {`NC1 files: ${detail.nc_file_count ? detail.nc_file_count : '–'}`}
        </span>
      </div>

      {/* Content — no overflow here: the diff table (left column) scrolls
          internally so the 3D panel (right column) stays pinned and gets a
          real bounded height (needed for the WebGL viewport to render at
          all — confirmed via a real "Framebuffer is incomplete: zero size"
          warning when this wrapper was overflowY:'auto', which left the
          grid's height unbounded). */}
      <div className="flex flex-col flex-1" style={{ minHeight: 0, padding: '20px 24px 24px', background: '#F9FAFB' }}>
        <CompareContent
          isDiffLoading={isDiffLoading}
          isDiffError={isDiffError}
          diff={diff ?? null}
          dispatchId={dispatchId!}
          projectId={detail.project_id}
          selectedMark={selectedMark}
          onSelectMark={setSelectedMark}
          renames={renameList?.pairs}
          history={renameList?.history ?? []}
          canPair={canPair}
          pairable={pairable}
          onPair={(kind, mark) => setPairing({ kind, mark })}
          onUndo={onUndo}
        />
      </div>

      {pairing && <RenamePairDialog dispatchId={dispatchId!} only={pairing} onClose={() => setPairing(null)} />}
    </div>
  )
}

// ─── Compare content ────────────────────────────────────────────────────────

function CompareContent({
  isDiffLoading, isDiffError, diff, dispatchId, projectId, selectedMark, onSelectMark,
  renames, history, canPair, pairable, onPair, onUndo,
}: {
  isDiffLoading: boolean
  isDiffError: boolean
  diff: DispatchDiffDto | null | undefined
  dispatchId: number
  projectId: number
  selectedMark: string | null
  onSelectMark: (mark: string) => void
  renames: RenamePairDto[] | undefined
  history: RenameEventDto[]
  canPair: boolean
  pairable: Record<RenameKind, ReadonlySet<string>>
  onPair: (kind: RenameKind, mark: string) => void
  onUndo: (r: RenamePairDto) => void
}) {
  // The project's code, so the rename history can name its fab stages.
  const { data: allProjects } = useAllProjects()
  useProgressStages(allProjects?.find(p => p.id === projectId)?.project_code)
  if (isDiffLoading) {
    return (
      <div className="flex items-center justify-center gap-2 flex-1" style={{ color: '#8E8E8E', fontSize: 13 }}>
        <Loader2 size={18} className="animate-spin" />Loading diff data...
      </div>
    )
  }

  if (isDiffError) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 flex-1" style={{ color: '#C8202A', fontSize: 13 }}>
        <Package size={32} style={{ opacity: 0.3 }} />
        Unable to load diff data
      </div>
    )
  }

  if (!diff) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 flex-1" style={{ color: '#8E8E8E', fontSize: 13 }}>
        <Package size={32} style={{ opacity: 0.2 }} />
        No previous version
      </div>
    )
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 480px', gap: 16, flex: 1, minHeight: 0 }}>
      <div style={{ overflowY: 'auto', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <DiffWarningBanner warning={diff.warning} />

        <DiffAggregateCard aggregate={diff.aggregate} />

        <div style={{ background: 'white', border: '1px solid #E5E7EB', borderRadius: 12, flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid #F0F0F0' }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: '#1F1F1F' }}>Detailed Changes</span>
            <DiffExportButtons />
          </div>

          <DiffHierarchyView
            assembly_diff={diff.assembly_diff}
            part_diff={diff.part_diff}
            junction_diff={diff.junction_diff}
            selectedMark={selectedMark}
            onSelectRow={onSelectMark}
            renames={renames}
            canPair={canPair}
            pairable={pairable}
            onPair={onPair}
            onUndo={onUndo}
          />
        </div>

        <RenameHistory history={history} />
      </div>

      <DiffBimComparePanel
        dispatchId={dispatchId}
        projectId={projectId}
        statusByMark={buildAssemblyStatusMap(diff.assembly_diff)}
        focusMark={selectedMark}
      />
    </div>
  )
}
