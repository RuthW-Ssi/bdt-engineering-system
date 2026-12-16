import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getPlate, getPlates, importPlates, restorePlate, withdrawPlate, type PlateListQuery } from '../api/pp-plates'

export const usePlates = (q: PlateListQuery) => useQuery({ queryKey: ['pp', 'plates', q], queryFn: () => getPlates(q), placeholderData: prev => prev })
export const usePlate = (id: number | null) => useQuery({ queryKey: ['pp', 'plate', id], queryFn: () => getPlate(id as number), enabled: id != null })

export function useWithdrawRestorePlate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, reason, restore }: { id: number; reason: string; restore: boolean }) => (restore ? restorePlate(id, reason) : withdrawPlate(id, reason)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pp'] }),
  })
}

export function useImportPlates() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ file, dryRun }: { file: File; dryRun: boolean }) => importPlates(file, dryRun),
    onSuccess: (r) => { if (!r.dry_run) qc.invalidateQueries({ queryKey: ['pp'] }) },
  })
}
