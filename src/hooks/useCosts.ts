import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  addAlias, getAliases, getCostBatches, getProjectCost, getProjectCosts, postCostBatch, removeAlias, revertCostBatch,
  uploadCostFile, uploadOutputFile, uploadUsageFiles, type BatchKind,
} from '../api/costs'

export const useProjectCosts = () => useQuery({ queryKey: ['costs', 'projects'], queryFn: getProjectCosts })
export const useCostBatches = () => useQuery({ queryKey: ['costs', 'batches'], queryFn: getCostBatches })
export const useProjectCost = (code: string, basis?: string, planLoss?: number) =>
  useQuery({ queryKey: ['costs', 'projects', code, basis ?? '', planLoss ?? ''], queryFn: () => getProjectCost(code, basis, planLoss), enabled: !!code })
export const useCostAliases = () => useQuery({ queryKey: ['costs', 'aliases'], queryFn: getAliases })

export function useUploadCostFile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ kind, files }: { kind: BatchKind; files: File[] }) =>
      kind === 'USAGE' ? uploadUsageFiles(files) : kind === 'OUTPUT' ? uploadOutputFile(files[0]) : uploadCostFile(kind, files[0]),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['costs', 'batches'] }),
  })
}

function useBatchAction(fn: (id: number) => Promise<unknown>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['costs'] }) })
}
export const usePostCostBatch = () => useBatchAction(postCostBatch)
export const useRevertCostBatch = () => useBatchAction(revertCostBatch)

export function useAddAlias() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ alias, projectCode }: { alias: string; projectCode: string }) => addAlias(alias, projectCode),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['costs', 'aliases'] }),
  })
}
export const useRemoveAlias = () => useBatchAction(removeAlias)
