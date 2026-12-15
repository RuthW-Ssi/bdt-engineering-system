import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getCostBatches, getProjectCost, getProjectCosts, postCostBatch, revertCostBatch, uploadCostFile,
  type CostKind,
} from '../api/costs'

export const useProjectCosts = () => useQuery({ queryKey: ['costs', 'projects'], queryFn: getProjectCosts })
export const useCostBatches = () => useQuery({ queryKey: ['costs', 'batches'], queryFn: getCostBatches })
export const useProjectCost = (code: string) =>
  useQuery({ queryKey: ['costs', 'projects', code], queryFn: () => getProjectCost(code), enabled: !!code })

export function useUploadCostFile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ kind, file }: { kind: CostKind; file: File }) => uploadCostFile(kind, file),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['costs', 'batches'] }),
  })
}

function useBatchAction(fn: (id: number) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['costs'] }) })
}
export const usePostCostBatch = () => useBatchAction(postCostBatch)
export const useRevertCostBatch = () => useBatchAction(revertCostBatch)
