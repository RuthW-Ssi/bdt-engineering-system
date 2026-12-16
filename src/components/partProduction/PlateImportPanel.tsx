import { useRef, useState } from 'react'
import { Download, Upload, Loader2, CheckCircle2 } from 'lucide-react'
import { toast } from 'sonner'
import { downloadPlateTemplate, type PlateImportResult } from '../../api/pp-plates'
import { useImportPlates } from '../../hooks/usePpPlates'
import { usePermission } from '../../hooks/usePermission'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { card } from '../costs/costFormat'

const btn = { height: 32, padding: '0 12px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff', cursor: 'pointer' } as const

// Pick file → dry run (nothing saved) → per-row errors → commit. All-or-nothing on the server.
export function PlateImportPanel() {
  const canCreate = usePermission('part-production', 'create')
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<PlateImportResult | null>(null)
  const imp = useImportPlates()

  async function run(dryRun: boolean, f = file) {
    if (!f) return
    try {
      const r = await imp.mutateAsync({ file: f, dryRun })
      setResult(r)
      if (!dryRun) {
        toast.success(`นำเข้าแล้ว — เพิ่ม ${r.created_count}, อัปเดต ${r.updated_count}, ข้าม ${r.skipped_count}`)
        setFile(null)
      }
    } catch (e) {
      toast.error(getErrorMessage(e, 'นำเข้าไม่สำเร็จ'))
    }
  }

  function onPick(list: FileList | null) {
    const f = list?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (!f) return
    setFile(f)
    setResult(null)
    void run(true, f)
  }

  const errors = result?.errors ?? []
  const warnings = result?.warnings ?? []
  const canCommit = canCreate && !!file && !!result?.dry_run && errors.length === 0

  return (
    <div style={card} data-testid="plate-import-panel">
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>นำเข้าสต็อกเหล็กแผ่นจาก Excel</div>
      <div style={{ fontSize: 12, color: '#8E8E8E', marginBottom: 12 }}>
        ตรวจไฟล์ก่อน (dry run) ยังไม่บันทึก — ถ้ามีแถวผิดแม้แต่แถวเดียวจะนำเข้าไม่ได้ · แผ่นที่ว่าง (AVAILABLE) ถูกอัปเดต แผ่นสถานะอื่นถูกข้าม · แผ่นที่ไม่อยู่ในไฟล์ไม่ถูกตัดออก
      </div>
      <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => downloadPlateTemplate().catch(e => toast.error(getErrorMessage(e, 'ดาวน์โหลดไม่สำเร็จ')))} className="flex items-center gap-1.5" style={btn}>
          <Download size={14} />Template
        </button>
        {canCreate && (
          <>
            <input ref={fileRef} type="file" accept=".xlsx" hidden data-testid="plate-file" onChange={e => onPick(e.target.files)} />
            <button onClick={() => fileRef.current?.click()} disabled={imp.isPending} className="flex items-center gap-1.5 text-white"
              style={{ ...btn, padding: '0 14px', fontWeight: 600, background: '#C8202A', border: 'none' }}>
              {imp.isPending ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}เลือกไฟล์ .xlsx
            </button>
          </>
        )}
      </div>

      {result && (
        <div style={{ marginTop: 14, borderTop: '1px solid #F0F0F0', paddingTop: 12 }}>
          <div style={{ fontSize: 13 }}>
            {result.dry_run ? 'ตรวจไฟล์' : 'นำเข้าแล้ว'} <b>{file?.name ?? ''}</b> — {result.row_count} แถว ·
            เพิ่ม {result.created_count} · อัปเดต {result.updated_count} · ข้าม {result.skipped_count}{result.dry_run ? ` · ไม่เปลี่ยน ${result.unchanged_count}` : ''} ·{' '}
            <span style={{ color: errors.length ? '#C8202A' : '#1E7F4F' }}>{errors.length} ข้อผิดพลาด</span>
          </div>
          {(errors.length > 0 || warnings.length > 0) && (
            <ul style={{ fontSize: 12, margin: '8px 0', paddingLeft: 18, maxHeight: 200, overflowY: 'auto' }} data-testid="plate-import-issues">
              {errors.map((er, i) => <li key={`e${i}`} style={{ color: '#C8202A' }}>{er.row ? `แถว ${er.row}: ` : ''}{er.field ? `${er.field} — ` : ''}{er.message}</li>)}
              {warnings.map((er, i) => <li key={`w${i}`} style={{ color: '#A15C00' }}>{er.row ? `แถว ${er.row}: ` : ''}{er.message}</li>)}
            </ul>
          )}
          <div className="flex items-center" style={{ gap: 8, marginTop: 8 }}>
            {canCommit && (
              <button onClick={() => run(false)} disabled={imp.isPending} className="flex items-center gap-1.5 text-white"
                style={{ ...btn, padding: '0 14px', fontWeight: 600, background: '#1E7F4F', border: 'none' }}>
                <CheckCircle2 size={14} />ยืนยันนำเข้า
              </button>
            )}
            {errors.length > 0 && <span style={{ fontSize: 12, color: '#8E8E8E' }}>แก้ไฟล์แล้วเลือกใหม่</span>}
          </div>
        </div>
      )}
    </div>
  )
}
