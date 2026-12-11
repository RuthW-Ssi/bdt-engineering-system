import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Upload, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { FileDropzone } from '../components/bom/FileDropzone'
import { FilePreviewItem } from '../components/bom/FilePreviewItem'
import { useProjectSelection } from '../hooks/useProjectSelection'
import { useProjectZones } from '../hooks/useProjectZones'
import { useSubZones } from '../hooks/useSubZones'
import { useUploadBomWithPreview, useZoneUploadMode } from '../hooks/useBomDispatches'
import { useRenameStep } from '../hooks/useRenameStep'
import { JunctionMismatchModal } from '../components/bom/JunctionMismatchModal'
import { ManualPartsDialog } from '../components/bom/ManualPartsDialog'
import { RenamePairDialog } from '../components/bom/RenamePairDialog'
import { RevReviewDialog, type RenameChoice } from '../components/bom/RevReviewDialog'
import { InfoTip } from '../components/bom/InfoTip'
import { classifyFilename, REQUIRED_MAIN_TYPES, REQUIRED_ACC_TYPES, separateReadiness, sharedPartListNote } from '../lib/bom/filenameClassifier'
import type { DocType } from '../lib/bom/filenameClassifier'
import type { FileRejection } from '../components/bom/FileDropzone'
import type { DispatchDetailDto, KeepChoice, ManualPartInput, RevEdit } from '../api/dispatches'
import { addNcFiles, ncNoPartOf } from '../lib/bom/ncFiles'
import { usePermission } from '../hooks/usePermission'
import { usePreshopCurrent, useSavePreshop } from '../hooks/useBomPreshop'
import { PreshopEditor } from '../components/bom/preshop/PreshopEditor'
import { PreshopConflictDialog } from '../components/bom/preshop/PreshopConflictDialog'
import { EMPTY_STATE, fromSaved } from '../lib/bomPreshop'
import type { PreshopAssembly, PreshopCurrent, PreshopStale } from '../api/bomPreshop'

const REQUIRED_BOM_TYPES: DocType[] = ['ASSEMBLY_LIST', 'ASSEMBLY_PART_LIST', 'PART_LIST']
const NC_FORMATS = ['.nc1']

interface FileEntry {
  file: File
  detectedType: DocType | null
  error?: string
}

const MAIN_TYPE_MAP: Partial<Record<DocType, DocType>> = {
  ASSEMBLY_LIST: 'MAIN_ASSEMBLY_LIST',
  ASSEMBLY_PART_LIST: 'MAIN_ASSEMBLY_PART_LIST',
  PART_LIST: 'MAIN_PART_LIST',
}

const ACC_TYPE_MAP: Partial<Record<DocType, DocType>> = {
  ASSEMBLY_LIST: 'ACC_ASSEMBLY_LIST',
  ASSEMBLY_PART_LIST: 'ACC_ASSEMBLY_PART_LIST',
  PART_LIST: 'ACC_PART_LIST',
}

// A Dispatch Note is optional and goes in through the same picker as the
// Tekla lists (2026-10-26) — one per dropzone, at most. A duplicate is
// rejected with a toast instead of the usual inline "already exists" row.
const DISPATCH_NOTE_TYPES: DocType[] = ['DISPATCH_NOTE', 'MAIN_DISPATCH_NOTE', 'ACC_DISPATCH_NOTE']

function makeFileHandlers(
  files: FileEntry[],
  setFiles: React.Dispatch<React.SetStateAction<FileEntry[]>>,
  typeMap?: Partial<Record<DocType, DocType>>,
  requiredKeyword?: 'MAIN' | 'ACC',
) {
  // The slot this dropzone belongs to (for separate mode) — null for the combined picker.
  const ownDnType: DocType | null = requiredKeyword === 'MAIN' ? 'MAIN_DISPATCH_NOTE' : requiredKeyword === 'ACC' ? 'ACC_DISPATCH_NOTE' : null
  const otherDnType: DocType | null = requiredKeyword === 'MAIN' ? 'ACC_DISPATCH_NOTE' : requiredKeyword === 'ACC' ? 'MAIN_DISPATCH_NOTE' : null
  const otherSlotLabel = requiredKeyword === 'MAIN' ? 'Acc' : 'Main'

  const onFilesAdded = (accepted: File[], rejected: FileRejection[]) => {
    const newEntries: FileEntry[] = []
    const typesSoFar = files.filter(e => !e.error).map(e => e.detectedType)
    accepted.forEach(file => {
      const raw = classifyFilename(file.name)

      if (raw && DISPATCH_NOTE_TYPES.includes(raw)) {
        // Named for the OTHER slot (e.g. an "ACC Dispatch Note" dropped in the MAIN box) — wrong box.
        if (otherDnType && raw === otherDnType) {
          newEntries.push({ file, detectedType: null, error: `ไฟล์นี้เป็น Dispatch Note ของ ${otherSlotLabel} — ใส่ในช่อง ${otherSlotLabel}` })
          return
        }
        // Combined picker: any MAIN/ACC naming collapses to the plain type.
        // Slotted picker: unprefixed or already-this-slot → this slot's type.
        const detectedType = ownDnType ?? 'DISPATCH_NOTE'
        if (typesSoFar.includes(detectedType)) {
          toast.error('ใส่ Dispatch Note ได้ไฟล์เดียว')
          return
        }
        typesSoFar.push(detectedType)
        newEntries.push({ file, detectedType })
        return
      }

      if (requiredKeyword && !file.name.toUpperCase().includes(requiredKeyword)) {
        newEntries.push({ file, detectedType: null, error: `Filename must contain "${requiredKeyword}"` })
        return
      }
      const detectedType = raw && typeMap ? (typeMap[raw] ?? raw) : raw
      if (detectedType && typesSoFar.includes(detectedType)) {
        newEntries.push({ file, detectedType, error: `A file of type "${detectedType}" already exists` })
        return
      }
      if (detectedType) typesSoFar.push(detectedType)
      newEntries.push({ file, detectedType })
    })
    const rejectedEntries: FileEntry[] = rejected.map(r => ({ file: r.file, detectedType: null, error: r.reason }))
    setFiles(prev => [...prev, ...newEntries, ...rejectedEntries])
  }

  const removeFile = (index: number) => setFiles(prev => prev.filter((_, i) => i !== index))

  const updateType = (index: number, type: DocType) => {
    setFiles(prev => prev.map((entry, i) => {
      if (i !== index) return entry
      const otherTypes = prev.filter((_, j) => j !== i && !prev[j].error).map(e => e.detectedType)
      if (otherTypes.includes(type)) return { ...entry, detectedType: type, error: `A file of type "${type}" already exists` }
      return { ...entry, detectedType: type, error: undefined }
    }))
  }

  return { onFilesAdded, removeFile, updateType }
}

export function BomUpload() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { activeProject, projects, selectProject } = useProjectSelection(searchParams, setSearchParams)

  // The BOM page passes its project/zone so the upload opens on the same zone (2026-10-28).
  const [zoneId, setZoneId] = useState(() => searchParams.get('zone_id') ?? '')
  const [subZoneId, setSubZoneId] = useState(() => searchParams.get('sub_zone_id') ?? '')
  const [uploadMode, setUploadMode] = useState<'combined' | 'separate'>('combined')
  const [files, setFiles] = useState<FileEntry[]>([])
  const [mainFiles, setMainFiles] = useState<FileEntry[]>([])
  const [accFiles, setAccFiles] = useState<FileEntry[]>([])
  const [ncFiles, setNcFiles] = useState<File[]>([])
  // BDT-D-03: NC files the server found no part for (NC_NO_PART) — listed until removed
  const [ncBlock, setNcBlock] = useState<{ message: string; files: string[] } | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  // BOM Type (2026-11-23, wiki features/bom-preshop-upload-plan): Full shop =
  // the real BOM upload below; Pre-shop = Dispatch Note + Part List editor.
  const [chosenBomType, setBomType] = useState<'full' | 'preshop'>(() => (searchParams.get('type') === 'preshop' ? 'preshop' : 'full'))

  const { data: zonesData } = useProjectZones(activeProject?.id)
  const zones = zonesData ?? []
  const { data: subZonesData } = useSubZones(zoneId ? parseInt(zoneId) : null)
  const subZones = subZonesData ?? []

  const { data: zoneMode, isLoading: zoneModeLoading } = useZoneUploadMode(
    activeProject?.id ?? null,
    zoneId ? parseInt(zoneId) : null,
    subZoneId ? parseInt(subZoneId) : null,
  )

  // One type per zone for its whole life, set by its first Full shop or pre-shop (2026-11-25, Tao)
  const isModeLocked = !!zoneMode?.mode
  const hasFullShop = !!zoneMode?.hasFullShop
  // Opened from the BOM page's Update BOM: the project / zone / sub-zone stay fixed (2026-11-24, Tao)
  const isUpdate = searchParams.get('update') === '1'
  const lockedSelect = { background: '#F5F5F5', color: '#555', cursor: 'not-allowed' } as const
  const effectiveMode = isModeLocked ? zoneMode!.mode! : uploadMode
  // A zone with a real BOM takes Full shop only — the server refuses a pre-shop there too (2026-11-24, Tao)
  const bomType: 'full' | 'preshop' = hasFullShop ? 'full' : chosenBomType

  const uploadFlow = useUploadBomWithPreview()
  const preshopScope = activeProject && zoneId
    ? { project_id: activeProject.id, zone_id: Number(zoneId), sub_zone_id: subZoneId ? Number(subZoneId) : null }
    : null
  const preshopCurrent = usePreshopCurrent(bomType === 'preshop' ? preshopScope : null)
  const savePreshop = useSavePreshop()
  const [conflict, setConflict] = useState<{ current: PreshopCurrent; assemblies: PreshopAssembly[] } | null>(null)
  const renameStep = useRenameStep()

  const combined = makeFileHandlers(files, setFiles)
  const main = makeFileHandlers(mainFiles, setMainFiles, MAIN_TYPE_MAP, 'MAIN')
  const acc = makeFileHandlers(accFiles, setAccFiles, ACC_TYPE_MAP, 'ACC')

  const handleZoneChange = (val: string) => {
    setZoneId(val)
    setSubZoneId('')
    setFiles([])
    setMainFiles([])
    setAccFiles([])
    setNcFiles([])
  }

  // Clear zone-scoped state only when the project actually *changes* — see
  // BomList.tsx's identical guard for why a value-comparison ref (not a
  // boolean) is required under React StrictMode's dev-only double-invoke.
  // Baselined on the URL's project so the zone passed in survives the project
  // still loading (activeProject is undefined until the projects list arrives).
  const lastProjectIdRef = useRef(activeProject?.id ?? (Number(searchParams.get('project_id')) || undefined))
  useEffect(() => {
    const id = activeProject?.id
    if (id === undefined || lastProjectIdRef.current === id) return
    lastProjectIdRef.current = id
    handleZoneChange('')
    setSearchParams(prev => {
      const p = new URLSearchParams(prev)
      p.delete('zone_id')
      p.delete('sub_zone_id')
      return p
    }, { replace: true })
  }, [activeProject?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Validation
  const validCombined = files.filter(e => !e.error && e.detectedType)
  const validMain = mainFiles.filter(e => !e.error && e.detectedType)
  const validAcc = accFiles.filter(e => !e.error && e.detectedType)

  const hasAllCombined = REQUIRED_BOM_TYPES.every(t => validCombined.map(e => e.detectedType).includes(t))
  // one Part List is shared by MAIN and ACC, two = each its own (2026-11-23, Tao)
  const mainTypes = validMain.map(e => e.detectedType), accTypes = validAcc.map(e => e.detectedType)
  const separate = separateReadiness(mainTypes, accTypes)

  // A DN picked for a slot with none of that slot's own lists is almost
  // certainly a mistake (wrong zone, or the lists were forgotten) — block
  // submit and flag it under that box rather than silently sending an
  // orphan Dispatch Note.
  const mainDnOrphan = mainFiles.some(e => !e.error && e.detectedType === 'MAIN_DISPATCH_NOTE')
    && !REQUIRED_MAIN_TYPES.some(t => validMain.map(e => e.detectedType).includes(t))
  const accDnOrphan = accFiles.some(e => !e.error && e.detectedType === 'ACC_DISPATCH_NOTE')
    && !REQUIRED_ACC_TYPES.some(t => validAcc.map(e => e.detectedType).includes(t))

  const bomReady = effectiveMode === 'combined' ? hasAllCombined : separate.ready
  const canWrite = usePermission('boms', 'create')
  const canPair = usePermission('boms', 'update') // pairing renamed marks overwrites progress/paint
  const canSubmit = canWrite && !!zoneId && bomReady && !mainDnOrphan && !accDnOrphan
    && !uploadFlow.uploadMutation.isPending && !uploadFlow.isPreviewing

  const handleSavePreshop = async (assemblies: PreshopAssembly[], overwrite = false) => {
    if (!preshopScope) return
    try {
      // base_revision: the revision this editor started from — the server refuses (409) if someone saved since
      const res = await savePreshop.mutateAsync({ ...preshopScope, assemblies, base_revision: preshopCurrent.data?.revision ?? null, upload_mode: effectiveMode, ...(overwrite && { overwrite: true }) })
      setConflict(null)
      toast.success(`Pre-shop saved (rev ${res.revision})`)
      // the BOM page remembers its own project — pass the one just saved so the new rev is on screen
      const q = new URLSearchParams({ project_id: String(preshopScope.project_id), zone_id: String(preshopScope.zone_id), ...(preshopScope.sub_zone_id != null && { sub_zone_id: String(preshopScope.sub_zone_id) }) })
      navigate(`/bom?${q}`, { state: { selectDispatch: res.dispatch_id } })
    } catch (err: unknown) {
      const res = (err as { response?: { status?: number; data?: Partial<PreshopStale> & { message?: string | string[] } } })?.response
      if (res?.status === 409 && res.data?.code === 'PRESHOP_STALE' && res.data.current) {
        setConflict({ current: res.data.current, assemblies })
        return
      }
      const msg = res?.data?.message
      toast.error(Array.isArray(msg) ? msg.join(', ') : (msg ?? 'Save pre-shop failed — please try again'))
    }
  }

  const handleUploadError = (err: unknown) => {
    const noPart = ncNoPartOf(err)
    if (noPart) setNcBlock(noPart)
    const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message
    toast.error(Array.isArray(msg) ? msg.join(', ') : (msg ?? 'BOM upload failed — please try again'))
    setProgress(null)
  }

  // WO BOM-Version Hold (Sprint 20, T10): surface WOs the upload put on hold,
  // mirroring UpdateBomModal.tsx's handleUploadSuccess (same condition, same copy).
  const handleUploadSuccess = async (res: DispatchDetailDto & { renamesSaved?: boolean }) => {
    if (res.hold_summary && res.hold_summary.held_wo_count > 0) {
      toast.warning(`${res.hold_summary.held_wo_count} WO(s) held due to spec change`)
    }
    // missing marks and parts are decided in the Rev review (2026-11-23); only if pairing them failed, offer it again here
    if (res.renamesSaved === false && await renameStep.afterUpload(res.id)) return
    navigate(`/bom/dispatch/${res.id}/paint`)
  }

  const handleSubmit = async () => {
    if (!activeProject || !canSubmit) return
    setProgress(0)

    const formData = new FormData()
    formData.append('project_id', String(activeProject.id))
    formData.append('zone_id', zoneId)
    formData.append('upload_mode', effectiveMode)
    if (subZoneId) formData.append('sub_zone_id', subZoneId)

    const allValid = effectiveMode === 'combined' ? validCombined : [...validMain, ...validAcc]
    allValid.forEach(e => {
      formData.append('bom_files', e.file)
      formData.append('doc_types', e.detectedType!)
    })
    ncFiles.forEach(f => formData.append('nc_files', f))

    try {
      const res = await uploadFlow.submit(formData, pct => setProgress(pct))
      if (res == null) { setProgress(null); return }
      await handleUploadSuccess(res)
    } catch (err: unknown) {
      handleUploadError(err)
    }
  }

  // Enter parts manually (2026-12-10): a 400 keeps the dialog open with its edits; blocked again → the modal is back
  const handleSubmitManual = async (rows: ManualPartInput[]) => {
    try {
      const res = await uploadFlow.submitManual(rows)
      setManualOpen(false)
      if (res == null) return
      await handleUploadSuccess(res)
    } catch (err: unknown) {
      handleUploadError(err)
    }
  }

  const handleConfirmReview = async (revs: RevEdit[], renames: RenameChoice[], keep: KeepChoice) => {
    try {
      const res = await uploadFlow.confirmReview(revs, renames, keep)
      if (res == null) return
      await handleUploadSuccess(res)
    } catch (err: unknown) {
      handleUploadError(err)
    }
  }

  // NC Files column — beside BOM Files (combined) or under MAIN | ACC (separate)
  const ncSection = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      <div>
        <label style={{ fontSize: 12, fontWeight: 600, color: '#555', display: 'block', marginBottom: 6 }}>
          NC Files
          <span style={{ fontSize: 11, fontWeight: 400, color: '#8E8E8E', marginLeft: 6 }}>
            .nc1 files from Tekla (canonical source for qty + dimensions)
          </span>
        </label>
        <FileDropzone
          maxFiles={1500}
          currentCount={ncFiles.length}
          acceptedFormats={NC_FORMATS}
          hint=".nc1 · max 20 MB / file · up to 1500 files"
          onFilesAdded={(accepted) => { setNcBlock(null); setNcFiles(prev => addNcFiles(prev, accepted)) }}
          disabled={false}
        />
      </div>

      {ncBlock && (
        <div role="alert" style={{ padding: '8px 12px', background: 'var(--color-ssi-50)', color: 'var(--color-ssi-800)', borderRadius: 6, fontSize: 12 }}>
          <div>{ncBlock.message}</div>
          <button type="button" onClick={() => { setNcFiles(prev => prev.filter(f => !ncBlock.files.includes(f.name))); setNcBlock(null) }}
            style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: 'var(--color-ssi-800)', background: 'white', border: '1px solid var(--color-ssi-800)', borderRadius: 4, padding: '3px 10px', cursor: 'pointer' }}>Remove these files</button>
        </div>
      )}

      {ncFiles.length > 0 && (
        <div>
          <div className="flex items-center justify-between" style={{ marginBottom: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: '#8E8E8E' }}>NC FILES ({ncFiles.length})</span>
            {/* remove every NC file at once (Tao 2026-11-23) */}
            <button type="button" onClick={() => { setNcBlock(null); setNcFiles([]) }} style={{ fontSize: 11.5, color: 'var(--color-ssi-600)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>Clear all</button>
          </div>
          <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid #E0E0E0', borderRadius: 6, padding: '6px', background: '#FAFAFA' }}>
            {ncFiles.map((f, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', background: 'white', borderRadius: 4, border: '1px solid #ECECEC', fontSize: 12, flexShrink: 0 }}>
                <span style={{ color: '#333', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                <button onClick={() => setNcFiles(prev => prev.filter((_, j) => j !== i))} style={{ fontSize: 11, color: '#8E8E8E', background: 'none', border: 'none', cursor: 'pointer', marginLeft: 8, flexShrink: 0 }}>✕</button>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>
  )

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflowY: 'auto' }}>
      {/* Header */}
      <div className="bg-white flex items-center gap-3 border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <button
          onClick={() => navigate('/bom')}
          className="flex items-center justify-center rounded hover:bg-chrome-50"
          style={{ width: 32, height: 32, color: '#8E8E8E' }}
        >
          <ArrowLeft size={16} />
        </button>
        <span style={{ fontSize: 16, fontWeight: 600, color: '#1F1F1F' }}>{isUpdate ? 'Update BOM' : 'Upload BOM'}</span>
      </div>

      {/* Form */}
      <div style={{ maxWidth: 1240, width: '100%', margin: '0 auto', padding: '32px 24px', display: 'flex', flexDirection: 'column', gap: 20 }}>

        {/* Project */}
        <div>
          <label style={{ fontSize: 12, fontWeight: 600, color: '#555', display: 'block', marginBottom: 6 }}>
            Project <span style={{ color: '#C8202A' }}>*</span>
          </label>
          <select
            disabled={isUpdate}
            style={{ width: '100%', height: 36, padding: '0 10px', fontSize: 13, border: '1px solid #E0E0E0', borderRadius: 6, background: 'white', ...(isUpdate && lockedSelect) }}
            value={activeProject?.id ?? ''}
            onChange={e => {
              const project = projects.find(p => p.id === Number(e.target.value))
              if (project) selectProject(project)
            }}
          >
            {projects.length === 0
              ? <option value="" disabled>No projects found</option>
              : projects.map(p => <option key={p.id} value={p.id}>{p.project_code} — {p.name}</option>)
            }
          </select>
        </div>

        {/* Zone */}
        <div>
          <label style={{ fontSize: 12, fontWeight: 600, color: '#555', display: 'block', marginBottom: 6 }}>
            Zone <span style={{ color: '#C8202A' }}>*</span>
          </label>
          <select
            disabled={!activeProject || isUpdate}
            style={{ width: '100%', height: 36, padding: '0 10px', fontSize: 13, border: `1px solid ${zoneId && !isUpdate ? '#C8202A' : '#E0E0E0'}`, borderRadius: 6, background: activeProject ? 'white' : '#F5F5F5', ...(isUpdate && lockedSelect) }}
            value={zoneId}
            onChange={e => handleZoneChange(e.target.value)}
          >
            <option value="">Select Zone...</option>
            {zones.map(z => <option key={z.id} value={z.id}>{z.code} — {z.label}</option>)}
          </select>
        </div>

        {/* Sub-zone */}
        <div>
          <label style={{ fontSize: 12, fontWeight: 600, color: '#555', display: 'block', marginBottom: 6 }}>
            Sub-zone
            <span style={{ fontSize: 11, fontWeight: 400, color: '#8E8E8E', marginLeft: 6 }}>
              {subZones.length === 0 && zoneId ? '(this zone has no sub-zones)' : '(optional)'}
            </span>
          </label>
          <select
            disabled={!zoneId || subZones.length === 0 || isUpdate}
            style={{ width: '100%', height: 36, padding: '0 10px', fontSize: 13, border: `1px solid ${subZoneId ? '#C8202A' : '#E0E0E0'}`, borderRadius: 6, background: zoneId && subZones.length > 0 ? 'white' : '#F5F5F5', opacity: !zoneId || subZones.length === 0 ? 0.5 : 1 }}
            value={subZoneId}
            onChange={e => setSubZoneId(e.target.value)}
          >
            <option value="">(None)</option>
            {subZones.map(sz => <option key={sz.id} value={sz.id}>{sz.code ? `${sz.code} — ` : ''}{sz.name}</option>)}
          </select>
        </div>

        {/* BOM Type + Upload Mode on one row */}
        {zoneId && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 48, rowGap: 16 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 8 }}>BOM Type</div>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {([['full', 'Full shop (BOM)'], ['preshop', 'Pre-shop']] as const).filter(([t]) => t === 'full' || !hasFullShop).map(([t, label]) => (
                <label key={t} style={{
                  display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '8px 16px', borderRadius: 8, fontSize: 13,
                  border: `1px solid ${bomType === t ? '#C8202A' : '#E0E0E0'}`, background: bomType === t ? '#FEF2F2' : 'white', color: '#1F1F1F',
                }}>
                  <input type="radio" name="bom-type" checked={bomType === t} onChange={() => setBomType(t)} style={{ accentColor: '#C8202A' }} />
                  {label}
                </label>
              ))}
            </div>
            {bomType === 'preshop' && (
              <div style={{ fontSize: 11.5, color: '#767676', marginTop: 6 }}>
                Pre-shop: ยังไม่มี BOM จริง · ใช้ Dispatch Note และ Part list (ถ้ามี) หรือกรอกเองทั้งหมด · บันทึกแต่ละครั้งเป็น rev ใหม่
              </div>
            )}
          </div>
        {/* Upload Mode Radio — Full shop and pre-shop (2026-11-25), beside BOM Type */}
        {!zoneModeLoading && (
          <div>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#555', display: 'block', marginBottom: 8 }}>
              BOM Upload Mode
              {isModeLocked && (
                <span style={{ fontSize: 11, fontWeight: 400, color: '#8E8E8E', marginLeft: 6 }}>
                  (locked — this zone is already {effectiveMode === 'combined' ? 'Combined' : 'Separate MAIN + ACC'})
                </span>
              )}
            </label>
            <div style={{ display: 'flex', gap: 12 }}>
              {(['combined', 'separate'] as const).map(mode => (
                <label
                  key={mode}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, cursor: isModeLocked ? 'default' : 'pointer',
                    padding: '8px 16px', borderRadius: 8, fontSize: 13,
                    border: `1px solid ${effectiveMode === mode ? '#C8202A' : '#E0E0E0'}`,
                    background: effectiveMode === mode ? '#FEF2F2' : 'white',
                    color: isModeLocked && effectiveMode !== mode ? '#CCC' : '#1F1F1F',
                    opacity: isModeLocked && effectiveMode !== mode ? 0.4 : 1,
                  }}
                >
                  <input
                    type="radio"
                    value={mode}
                    checked={effectiveMode === mode}
                    disabled={isModeLocked}
                    onChange={() => {
                      setUploadMode(mode)
                      setFiles([])
                      setMainFiles([])
                      setAccFiles([])
                    }}
                    style={{ accentColor: '#C8202A' }}
                  />
                  {mode === 'combined' ? 'Combined' : 'Separate Main + ACC'}
                </label>
              ))}
            </div>
          </div>
        )}
          </div>
        )}

        {/* Pre-shop editor */}
        {bomType === 'preshop' && zoneId && (
          preshopCurrent.isLoading
            ? <div className="flex items-center gap-2" style={{ fontSize: 13, color: '#8E8E8E' }}><Loader2 size={14} className="animate-spin" />Loading pre-shop…</div>
            : preshopCurrent.isError
            // an empty editor saved from here would replace the real current revision
            ? (
              <div className="flex items-center gap-3" style={{ fontSize: 13, color: '#A01A22', border: '1px solid #F3C7C9', background: '#FDF1F1', borderRadius: 8, padding: '8px 12px' }}>
                โหลด pre-shop ของ zone นี้ไม่ได้ — ลองใหม่อีกครั้ง
                <button type="button" onClick={() => preshopCurrent.refetch()} style={{ fontSize: 12.5, fontWeight: 600, color: '#C8202A', background: '#fff', border: '1px solid #E8A0A0', borderRadius: 6, padding: '3px 10px', cursor: 'pointer' }}>Retry</button>
              </div>
            )
            : (
              <>
                {preshopCurrent.data && (
                  <div style={{ fontSize: 12.5, color: '#555' }}>
                    Pre-shop rev {preshopCurrent.data.revision} · saved {new Date(preshopCurrent.data.uploaded_at).toLocaleString('en-GB')} — แก้ด้วยมือหรืออัปไฟล์ใหม่เพื่อเทียบกับค่าเดิม
                  </div>
                )}
                <PreshopEditor
                  key={`${zoneId}-${subZoneId}-${effectiveMode}-${preshopCurrent.data?.dispatch_id ?? 'new'}`}
                  initial={preshopCurrent.data ? fromSaved(preshopCurrent.data.assemblies) : EMPTY_STATE}
                  onSave={handleSavePreshop}
                  saving={savePreshop.isPending}
                  canWrite={canWrite}
                  uploadMode={effectiveMode}
                />
                <div>
                  <button onClick={() => navigate('/bom')} style={{ fontSize: 13, color: '#555', background: 'none', border: 'none', cursor: 'pointer' }}>Cancel</button>
                </div>
              </>
            )
        )}

        {bomType === 'full' && (<>
        {/* BOM Files + NC Files side by side (2026-11-23, Tao) — like Dispatch Note + Part list in Pre-shop */}
        {effectiveMode === 'combined' && (
          <div data-testid="bom-nc-row" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 20, alignItems: 'start' }}>
            <BomFileSection
            label="BOM Files"
            hint="Assembly List, Assembly Part List, Part List (3 files required)"
            maxFiles={3}
            files={files}
            allowedTypes={['ASSEMBLY_LIST', 'ASSEMBLY_PART_LIST', 'PART_LIST']}
            onFilesAdded={combined.onFilesAdded}
            onRemove={combined.removeFile}
            onTypeChange={combined.updateType}
          />
            {ncSection}
          </div>
        )}
        {effectiveMode === 'separate' && (
          <>
            <div data-testid="main-acc-row" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 20, alignItems: 'start' }}>
              <BomFileSection
              label="MAIN BOM Files"
              hint="MAIN Assembly List, MAIN Assembly Part List, MAIN Part List"
              maxFiles={3}
              files={mainFiles}
              allowedTypes={REQUIRED_MAIN_TYPES}
              dnInfoText={DN_SLOT_INFO_TEXT}
              dnOrphanMessage={mainDnOrphan ? 'ใส่ Dispatch Note ของ Main แล้ว แต่ไม่มีไฟล์ BOM ของ Main' : undefined}
              sharedNote={sharedPartListNote('MAIN', mainTypes, separate.sharedFrom)}
              onFilesAdded={main.onFilesAdded}
              onRemove={main.removeFile}
              onTypeChange={main.updateType}
            />
              <BomFileSection
              label="ACC BOM Files"
              hint="ACC Assembly List, ACC Assembly Part List, ACC Part List"
              maxFiles={3}
              files={accFiles}
              allowedTypes={REQUIRED_ACC_TYPES}
              dnInfoText={DN_SLOT_INFO_TEXT}
              dnOrphanMessage={accDnOrphan ? 'ใส่ Dispatch Note ของ Acc แล้ว แต่ไม่มีไฟล์ BOM ของ Acc' : undefined}
              sharedNote={sharedPartListNote('ACC', accTypes, separate.sharedFrom)}
              onFilesAdded={acc.onFilesAdded}
              onRemove={acc.removeFile}
              onTypeChange={acc.updateType}
            />
            </div>
            {ncSection}
          </>
        )}

        {/* Progress */}
        {progress !== null && (
          <div>
            <div style={{ height: 6, background: '#E0E0E0', borderRadius: 999, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${progress}%`, background: '#C8202A', transition: 'width 0.2s' }} />
            </div>
            <div style={{ fontSize: 12, color: '#8E8E8E', marginTop: 4, textAlign: 'right' }}>{progress}%</div>
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-between" style={{ paddingTop: 4 }}>
          <button onClick={() => navigate('/bom')} style={{ fontSize: 13, color: '#555', background: 'none', border: 'none', cursor: 'pointer' }}>
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="flex items-center gap-1.5 rounded-md text-white disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ height: 36, padding: '0 20px', fontSize: 13, fontWeight: 600, background: '#C8202A' }}
          >
            {uploadFlow.isPreviewing
              ? <><Loader2 size={14} className="animate-spin" />Checking...</>
              : uploadFlow.uploadMutation.isPending
                ? <><Loader2 size={14} className="animate-spin" />Uploading...</>
                : <><Upload size={14} />Upload</>}
          </button>
        </div>
        </>)}
      </div>

      {conflict && (
        <PreshopConflictDialog
          current={conflict.current}
          baseRevision={preshopCurrent.data?.revision ?? null}
          mine={conflict.assemblies}
          saving={savePreshop.isPending}
          onBack={() => setConflict(null)}
          onOverwrite={() => handleSavePreshop(conflict.assemblies, true)}
        />
      )}

      {uploadFlow.pendingMismatch && !manualOpen && (
        <JunctionMismatchModal
          mismatch={uploadFlow.pendingMismatch}
          onCancel={() => { uploadFlow.cancel(); setProgress(null) }}
          onEnterManually={() => setManualOpen(true)}
        />
      )}

      {uploadFlow.pendingMismatch && manualOpen && (
        <ManualPartsDialog
          rows={uploadFlow.pendingMismatch.manual_prefill}
          isBusy={uploadFlow.isPreviewing || uploadFlow.uploadMutation.isPending}
          onCancel={() => { setManualOpen(false); uploadFlow.cancel(); setProgress(null) }}
          onContinue={handleSubmitManual}
        />
      )}

      {uploadFlow.pendingReview && (
        <RevReviewDialog
          review={uploadFlow.pendingReview}
          isUploading={uploadFlow.uploadMutation.isPending}
          onCancel={() => { uploadFlow.cancel(); setProgress(null) }}
          onConfirm={handleConfirmReview}
          allowRename={canPair}
        />
      )}

      {renameStep.dispatchId != null && (
        <RenamePairDialog
          dispatchId={renameStep.dispatchId}
          partsOnly={renameStep.partsOnly}
          onClose={() => { const id = renameStep.dispatchId!; renameStep.close(); navigate(`/bom/dispatch/${id}/paint`) }}
        />
      )}
    </div>
  )
}

const DEFAULT_DN_INFO_TEXT = 'ใส่ไฟล์ Dispatch Note ปนมากับไฟล์พวกนี้ได้เลย ไม่บังคับ ใช้ดู Rev ของแต่ละ mark ถ้าไม่มีไฟล์นี้ ระบบจะเทียบกับ BOM ครั้งก่อนให้'
const DN_SLOT_INFO_TEXT = 'ช่อง Main ใส่ Dispatch Note ของ Main / ช่อง Acc ใส่ของ Acc'

interface BomFileSectionProps {
  label: string
  hint: string
  maxFiles: number
  files: FileEntry[]
  allowedTypes: DocType[]
  dnInfoText?: string
  dnOrphanMessage?: string
  /** this box borrows the other box's Part List */
  sharedNote?: string
  onFilesAdded: (accepted: File[], rejected: FileRejection[]) => void
  onRemove: (index: number) => void
  onTypeChange: (index: number, type: DocType) => void
}

function BomFileSection({ label, hint, maxFiles, files, allowedTypes, dnInfoText, dnOrphanMessage, sharedNote, onFilesAdded, onRemove, onTypeChange }: BomFileSectionProps) {
  const validCount = files.filter(e => !e.error).length
  // +1 slot: a Dispatch Note can be picked here too, on top of the required files — optional.
  const capacity = maxFiles + 1
  return (
    <div>
      <label style={{ fontSize: 12, fontWeight: 600, color: '#555', display: 'block', marginBottom: 6 }}>
        {label} <span style={{ color: '#C8202A' }}>*</span>
        <span style={{ fontSize: 11, fontWeight: 400, color: '#8E8E8E', marginLeft: 6 }}>{hint}</span>{' '}
        <InfoTip label="Dispatch Note ใช้ทำอะไร" text={dnInfoText ?? DEFAULT_DN_INFO_TEXT} />
      </label>
      <FileDropzone
        maxFiles={capacity}
        currentCount={validCount}
        hint={`${maxFiles} ไฟล์ + Dispatch Note (ไม่ใส่ก็ได้)`}
        onFilesAdded={onFilesAdded}
        disabled={validCount >= capacity}
      />
      {files.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          {files.map((entry, i) => (
            <FilePreviewItem
              key={i}
              file={entry.file}
              detectedType={entry.detectedType}
              error={entry.error}
              allowedTypes={allowedTypes}
              onRemove={() => onRemove(i)}
              onTypeChange={type => onTypeChange(i, type)}
            />
          ))}
        </div>
      )}
      {dnOrphanMessage && (
        <div style={{ fontSize: 12, color: '#EF4444', marginTop: 6 }}>{dnOrphanMessage}</div>
      )}
      {sharedNote && <div style={{ fontSize: 12, color: '#555', marginTop: 6 }}>{sharedNote}</div>}
    </div>
  )
}
