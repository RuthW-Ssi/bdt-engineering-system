import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  addAlias, approveCostRate, freezeV1, getAliases, getCostRates, getProjectVersions, importCostRates, unfreezeV1, getCostBatches, getProjectCost, getProjectCosts, postCostBatch, removeAlias, revertCostBatch,
  uploadCostFile, uploadMaterialProgress, uploadOracleBudget, uploadOutputFile, uploadUsageFiles, type BatchKind, type PurchaseSource,
} from '../api/costs'

export const useProjectCosts = () => useQuery({ queryKey: ['costs', 'projects'], queryFn: getProjectCosts })
export const useCostBatches = () => useQuery({ queryKey: ['costs', 'batches'], queryFn: getCostBatches })
export const useProjectCost = (code: string, basis?: string, planLoss?: number) =>
  useQuery({ queryKey: ['costs', 'projects', code, basis ?? '', planLoss ?? ''], queryFn: () => getProjectCost(code, basis, planLoss), enabled: !!code })
export const useCostAliases = () => useQuery({ queryKey: ['costs', 'aliases'], queryFn: getAliases })

export function useUploadCostFile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ kind, files, projectCode, source }: { kind: BatchKind; files: File[]; projectCode?: string; source?: PurchaseSource }) =>
      kind === 'USAGE' ? uploadUsageFiles(files)
        : kind === 'OUTPUT' ? uploadOutputFile(files[0])
          : kind === 'PURCHASE' ? (source === 'MATERIAL_PROGRESS' ? uploadMaterialProgress : uploadOracleBudget)(projectCode ?? '', files[0])
            : uploadCostFile(kind, files[0]),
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

export const useProjectVersions = (code: string, planLoss?: number) =>
  useQuery({ queryKey: ['costs', 'versions', code, planLoss ?? ''], queryFn: () => getProjectVersions(code, planLoss), enabled: !!code })

export function useFreezeV1(code: string) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (note?: string) => freezeV1(code, note), onSuccess: () => qc.invalidateQueries({ queryKey: ['costs'] }) })
}
export function useUnfreezeV1(code: string) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (note: string) => unfreezeV1(code, note), onSuccess: () => qc.invalidateQueries({ queryKey: ['costs'] }) })
}

export const useCostRates = () => useQuery({ queryKey: ['costs', 'rates'], queryFn: getCostRates })
export function useImportRates() {
  const qc = useQueryClient()
  return useMutation({ mutationFn: (file: File) => importCostRates(file), onSuccess: () => qc.invalidateQueries({ queryKey: ['costs'] }) })
}
export const useApproveRate = () => useBatchAction(approveCostRate)
