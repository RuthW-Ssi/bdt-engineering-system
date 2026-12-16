import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useCuttingPlans } from '../../hooks/useCuttingPlan'
import { generateCuttingOrders } from '../../api/pp-cutting-orders'
import { planLabel } from '../../lib/cuttingPlan/planLabel'
import { getErrorMessage } from '../../lib/getErrorMessage'

// Pick a PLATE cutting-plan upload and generate its Cutting Orders (idempotent: existing ones are reported, not duplicated).
export function CuttingOrderGenerateDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const { data: uploads, isLoading } = useCuttingPlans({ plan_type: 'PLATE' })
  const [uploadId, setUploadId] = useState('')
  const gen = useMutation({
    mutationFn: () => generateCuttingOrders({ upload_id: Number(uploadId) }),
    onSuccess: r => {
      toast.success(`${r.created} created, ${r.existing} already existed`)
      qc.invalidateQueries({ queryKey: ['pp-co'] })
      onClose()
    },
    onError: e => toast.error(getErrorMessage(e, 'Failed to generate cutting orders')),
  })

  return (
    <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label="Generate from cutting plan">
      <div className="bg-white rounded-md p-5" style={{ width: 460 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 12 }}>Generate from cutting plan</h2>
        <label style={{ fontSize: 12, color: '#616161' }}>PLATE cutting plan upload</label>
        <select
          value={uploadId}
          onChange={e => setUploadId(e.target.value)}
          disabled={isLoading}
          style={{ width: '100%', height: 34, fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, marginTop: 4 }}
        >
          <option value="">{isLoading ? 'Loading...' : 'Select an upload'}</option>
          {(uploads ?? []).map(u => <option key={u.id} value={u.id}>{planLabel(u)}</option>)}
        </select>
        <p style={{ fontSize: 12, color: '#8E8E8E', marginTop: 8 }}>One Cutting Order per physical plate (nesting count). Running it again creates nothing twice.</p>
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} style={{ height: 34, padding: '0 14px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }}>Cancel</button>
          <button
            onClick={() => gen.mutate()}
            disabled={!uploadId || gen.isPending}
            style={{ height: 34, padding: '0 14px', fontSize: 13, fontWeight: 600, color: '#fff', background: '#C8202A', border: 'none', borderRadius: 4, opacity: !uploadId || gen.isPending ? 0.5 : 1 }}
          >
            {gen.isPending ? 'Generating...' : 'Generate'}
          </button>
        </div>
      </div>
    </div>
  )
}
