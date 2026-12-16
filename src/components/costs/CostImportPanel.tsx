import { useRef, useState } from 'react'
import { Download, Upload, Loader2, CheckCircle2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { downloadCostTemplate, type BatchKind, type PurchaseSource, type StagedBatch } from '../../api/costs'
import { useCostBatches, usePostCostBatch, useRevertCostBatch, useUploadCostFile } from '../../hooks/useCosts'
import { useAllProjects } from '../../hooks/useProjects'
import { usePermission } from '../../hooks/usePermission'
import { useConfirm } from '../ui/ConfirmDialog'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { AliasCard } from './AliasCard'
import { KIND_LABEL, STATUS_STYLE, card, fmtTHB, td, th } from './costFormat'

// Upload → check → post. Nothing counts in the reports until a batch is posted;
// a posted batch can be taken back out (revert) without deleting its rows.
export function CostImportPanel() {
  const canCreate = usePermission('costs', 'create')
  const canUpdate = usePermission('costs', 'update')
  const confirm = useConfirm()
  const [kind, setKind] = useState<BatchKind>('ACTUAL')
  const [staged, setStaged] = useState<StagedBatch | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const upload = useUploadCostFile()
  const post = usePostCostBatch()
  const revert = useRevertCostBatch()
  const { data: batches } = useCostBatches()
  const { data: projects } = useAllProjects()
  const [projectCode, setProjectCode] = useState('')
  const [source, setSource] = useState<PurchaseSource>('ORACLE')

  async function onFiles(list: FileList | null) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    try {
      setStaged(await upload.mutateAsync({ kind, files, projectCode, source }))
    } catch (e) {
      toast.error(getErrorMessage(e, 'อัปโหลดไม่สำเร็จ'))
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function doPost(id: number) {
    try {
      await post.mutateAsync(id)
      toast.success(`Post batch ${id} แล้ว — ตัวเลขเข้ารายงาน`)
      setStaged(null)
    } catch (e) {
      toast.error(getErrorMessage(e, 'Post ไม่สำเร็จ'))
    }
  }

  async function doRevert(id: number, status: string) {
    const ok = await confirm({
      title: status === 'POSTED' ? `ย้อน batch ${id}?` : `ทิ้ง batch ${id}?`,
      message: status === 'POSTED' ? 'ตัวเลขของ batch นี้จะออกจากรายงานทั้งหมด (ข้อมูลยังเก็บไว้ตรวจสอบ)' : 'batch นี้ยังไม่ได้ post จะถูกทิ้ง',
      variant: 'warning',
      confirmLabel: status === 'POSTED' ? 'ย้อน' : 'ทิ้ง',
    })
    if (!ok) return
    try {
      await revert.mutateAsync(id)
      if (staged?.id === id) setStaged(null)
    } catch (e) {
      toast.error(getErrorMessage(e, 'ย้อนไม่สำเร็จ'))
    }
  }

  return (
    <div className="flex flex-col" style={{ gap: 16 }}>
      <div style={card}>
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>นำเข้าต้นทุนจาก Excel</div>
        <div style={{ fontSize: 12, color: '#8E8E8E', marginBottom: 12 }}>
          ประมาณการ / งบประมาณ: อัปโหลดใหม่ = แทนฉบับเดิมของโครงการนั้น · ต้นทุนจริง: แต่ละไฟล์บวกสะสม (เช่น โหลดรายเดือน) · ผลผลิต: ใช้ไฟล์ Production Report ของโรงงานได้เลย อัปโหลดใหม่ = แทนเดือนเดิม · ยอดผูกพันจัดซื้อ: เลือกโครงการ แล้วอัปโหลดไฟล์ Oracle Budget Amount (PR + PO) หรือไฟล์ Material Progress (.xlsx/.xlsm) ของฝ่าย Supply Chain — เป็นยอดผูกพัน ไม่ใช่ต้นทุนจริง อัปโหลดใหม่ (ไม่ว่าไฟล์ชนิดไหน) = แทนฉบับเดิมของโครงการนั้น · เหล็กแผ่นที่ใช้: เลือกไฟล์ Material usage (.xlsm) จาก nesting ได้หลายไฟล์พร้อมกัน แผ่นเดิมอัปโหลดซ้ำ = ใช้ฉบับล่าสุด
        </div>
        <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => downloadCostTemplate().catch(e => toast.error(getErrorMessage(e, 'ดาวน์โหลดไม่สำเร็จ')))}
            className="flex items-center gap-1.5" style={{ height: 32, padding: '0 12px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff', cursor: 'pointer' }}>
            <Download size={14} />Template
          </button>
          {canCreate && (
            <>
              <select value={kind} onChange={e => setKind(e.target.value as BatchKind)}
                style={{ height: 32, padding: '0 10px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }}>
                {(['ACTUAL', 'BUDGET', 'ESTIMATE', 'PURCHASE', 'OUTPUT', 'USAGE'] as BatchKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
              {kind === 'PURCHASE' && (
                <select aria-label="ชนิดไฟล์" value={source} onChange={e => setSource(e.target.value as PurchaseSource)}
                  style={{ height: 32, padding: '0 10px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }}>
                  <option value="ORACLE">Oracle Budget Amount (PR + PO)</option>
                  <option value="MATERIAL_PROGRESS">Material Progress (Supply Chain)</option>
                </select>
              )}
              {kind === 'PURCHASE' && (
                <select aria-label="โครงการ" value={projectCode} onChange={e => setProjectCode(e.target.value)}
                  style={{ height: 32, padding: '0 10px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }}>
                  <option value="">เลือกโครงการ…</option>
                  {(projects ?? []).map(p => <option key={p.id} value={p.project_code}>{p.project_code} {p.name}</option>)}
                </select>
              )}
              <input ref={fileRef} type="file" accept={kind === 'USAGE' || kind === 'PURCHASE' ? '.xlsm,.xlsx' : '.xlsx,.xls'} multiple={kind === 'USAGE'} hidden onChange={e => onFiles(e.target.files)} />
              <button onClick={() => fileRef.current?.click()} disabled={upload.isPending || (kind === 'PURCHASE' && !projectCode)}
                className="flex items-center gap-1.5 text-white" style={{ height: 32, padding: '0 14px', fontSize: 13, fontWeight: 600, background: '#C8202A', border: 'none', borderRadius: 4, cursor: 'pointer' }}>
                {upload.isPending ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}{kind === 'USAGE' ? 'เลือกไฟล์ (หลายไฟล์ได้)' : 'อัปโหลดไฟล์'}
              </button>
            </>
          )}
        </div>

        {staged && (
          <div style={{ marginTop: 14, borderTop: '1px solid #F0F0F0', paddingTop: 12 }}>
            <div style={{ fontSize: 13 }}>
              Batch {staged.id} · {KIND_LABEL[staged.kind]} · <b>{staged.file_name}</b> — {staged.row_count} แถวถูกต้อง,{' '}
              <span style={{ color: staged.error_count ? '#C8202A' : '#1E7F4F' }}>{staged.error_count} แถวผิด</span> · รวม {fmtTHB(staged.total_amount)} {staged.kind === 'OUTPUT' || staged.kind === 'USAGE' ? 'กก.' : 'บาท'}
            </div>
            {staged.duplicate_of && (
              <div style={{ fontSize: 12, color: '#A15C00', marginTop: 6 }}>
                ไฟล์เดียวกันนี้เคยอัปโหลดแล้ว (batch {staged.duplicate_of.id}, {STATUS_STYLE[staged.duplicate_of.status].label}) — ระวังนับซ้ำ
              </div>
            )}
            {(staged.warnings ?? []).length > 0 && (
              <ul style={{ fontSize: 12, margin: '8px 0', paddingLeft: 18, maxHeight: 180, overflowY: 'auto', color: '#A15C00' }}>
                {staged.warnings!.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
            {staged.errors.length > 0 && (
              <ul style={{ fontSize: 12, margin: '8px 0', paddingLeft: 18, maxHeight: 180, overflowY: 'auto' }}>
                {staged.errors.map((er, i) => <li key={i} style={{ color: er.level === 'warn' ? '#A15C00' : '#C8202A' }}>{er.row ? `แถว ${er.row}: ` : ''}{er.message}</li>)}
              </ul>
            )}
            <div className="flex" style={{ gap: 8, marginTop: 8 }}>
              {canUpdate && staged.error_count === 0 && (
                <button onClick={() => doPost(staged.id)} disabled={post.isPending}
                  className="flex items-center gap-1.5 text-white" style={{ height: 32, padding: '0 14px', fontSize: 13, fontWeight: 600, background: '#1E7F4F', border: 'none', borderRadius: 4, cursor: 'pointer' }}>
                  <CheckCircle2 size={14} />Post เข้ารายงาน
                </button>
              )}
              {canUpdate && (
                <button onClick={() => doRevert(staged.id, 'STAGED')}
                  style={{ height: 32, padding: '0 12px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff', cursor: 'pointer' }}>
                  ทิ้ง batch นี้
                </button>
              )}
              {staged.error_count > 0 && <span style={{ fontSize: 12, color: '#8E8E8E', alignSelf: 'center' }}>แก้ไฟล์แล้วอัปโหลดใหม่</span>}
            </div>
          </div>
        )}
      </div>

      <AliasCard />

      <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
        <div style={{ fontSize: 14, fontWeight: 600, padding: '12px 16px' }}>ประวัติการนำเข้า</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: 'left' }}>#</th>
              <th style={{ ...th, textAlign: 'left' }}>ชนิด</th>
              <th style={{ ...th, textAlign: 'left' }}>ไฟล์</th>
              <th style={th}>แถว</th>
              <th style={th}>ผิด</th>
              <th style={th}>รวม</th>
              <th style={{ ...th, textAlign: 'left' }}>สถานะ</th>
              <th style={{ ...th, textAlign: 'left' }}>วันที่</th>
              <th style={th}></th>
            </tr>
          </thead>
          <tbody>
            {(batches ?? []).map(b => {
              const st = STATUS_STYLE[b.status]
              return (
                <tr key={b.id}>
                  <td style={{ ...td, textAlign: 'left' }}>{b.id}</td>
                  <td style={{ ...td, textAlign: 'left' }}>{KIND_LABEL[b.kind]}</td>
                  <td style={{ ...td, textAlign: 'left', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.file_name}</td>
                  <td style={td}>{b.row_count}</td>
                  <td style={{ ...td, color: b.error_count ? '#C8202A' : undefined }}>{b.error_count}</td>
                  <td style={td}>{fmtTHB(b.total_amount)}{b.kind === 'OUTPUT' || b.kind === 'USAGE' ? ' กก.' : ''}</td>
                  <td style={{ ...td, textAlign: 'left' }}>
                    <span style={{ background: st.bg, color: st.fg, borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 600 }}>{st.label}</span>
                  </td>
                  <td style={{ ...td, textAlign: 'left', color: '#8E8E8E' }}>{new Date(b.posted_at ?? b.create_date).toLocaleDateString('th-TH')}</td>
                  <td style={td}>
                    {canUpdate && b.status !== 'REVERTED' && (
                      <button title={b.status === 'POSTED' ? 'ย้อน' : 'ทิ้ง'} onClick={() => doRevert(b.id, b.status)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8E8E8E' }}>
                        <Undo2 size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
            {!batches?.length && <tr><td colSpan={9} style={{ ...td, textAlign: 'center', color: '#8E8E8E' }}>ยังไม่มีการนำเข้า</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
