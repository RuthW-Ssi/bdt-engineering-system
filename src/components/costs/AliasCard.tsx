import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { projectsApi } from '../../api/projects'
import { useAddAlias, useCostAliases, useRemoveAlias } from '../../hooks/useCosts'
import { usePermission } from '../../hooks/usePermission'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { card } from './costFormat'

// Names the plant / accounting use in their files ("Celestica", "DONUT") → project code.
export function AliasCard() {
  const canCreate = usePermission('costs', 'create')
  const canDelete = usePermission('costs', 'delete')
  const { data: aliases } = useCostAliases()
  const { data: projects } = useQuery({ queryKey: ['projects', 'all'], queryFn: () => projectsApi.listAll(), enabled: canCreate })
  const add = useAddAlias()
  const remove = useRemoveAlias()
  const [alias, setAlias] = useState('')
  const [code, setCode] = useState('')

  async function onAdd() {
    if (!alias.trim() || !code) return
    try {
      await add.mutateAsync({ alias: alias.trim(), projectCode: code })
      setAlias('')
    } catch (e) {
      toast.error(getErrorMessage(e, 'เพิ่มไม่สำเร็จ'))
    }
  }

  const input = { height: 32, padding: '0 10px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }
  return (
    <div style={card}>
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>จับคู่ชื่อโครงการในไฟล์ → รหัสโครงการ</div>
      <div style={{ fontSize: 12, color: '#8E8E8E', marginBottom: 10 }}>
        ไฟล์ Production Report ใช้ชื่อเล่นโครงการ เช่น “Celestica”, “DONUT” — ผูกชื่อไว้ครั้งเดียว แล้วอัปโหลดไฟล์ใหม่ (ตัวพิมพ์เล็ก/ใหญ่ไม่มีผล)
      </div>
      {canCreate && (
        <div className="flex items-center" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
          <input value={alias} onChange={e => setAlias(e.target.value)} placeholder="ชื่อในไฟล์ เช่น DONUT" style={{ ...input, width: 220 }} />
          <select value={code} onChange={e => setCode(e.target.value)} style={{ ...input, width: 280 }}>
            <option value="">— เลือกโครงการ —</option>
            {(projects ?? []).map(p => <option key={p.project_code} value={p.project_code}>{p.project_code} · {p.name}</option>)}
          </select>
          <button onClick={onAdd} disabled={!alias.trim() || !code || add.isPending}
            className="flex items-center gap-1.5" style={{ ...input, cursor: 'pointer', fontWeight: 600 }}>
            <Plus size={14} />เพิ่ม
          </button>
        </div>
      )}
      <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
        {(aliases ?? []).map(a => (
          <span key={a.id} className="flex items-center" style={{ gap: 6, fontSize: 12, background: '#F5F5F5', border: '1px solid #E0E0E0', borderRadius: 999, padding: '3px 10px' }}>
            “{a.alias}” → <b style={{ fontFamily: 'monospace' }}>{a.project.project_code}</b>
            {canDelete && (
              <button title="ลบ" onClick={() => remove.mutate(a.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8E8E8E', display: 'flex' }}>
                <Trash2 size={12} />
              </button>
            )}
          </span>
        ))}
        {!aliases?.length && <span style={{ fontSize: 12, color: '#8E8E8E' }}>ยังไม่มี</span>}
      </div>
    </div>
  )
}
