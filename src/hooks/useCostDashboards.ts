import { useQuery } from '@tanstack/react-query'
import { getCompleteness, getPortfolio, getProduction, getPurchases } from '../api/costDashboards'

export const useCompleteness = (month?: string) => useQuery({ queryKey: ['costs', 'dashboards', 'completeness', month ?? ''], queryFn: () => getCompleteness(month) })
export const useProduction = (month?: string) => useQuery({ queryKey: ['costs', 'dashboards', 'production', month ?? ''], queryFn: () => getProduction(month) })
export const usePortfolio = (month?: string) => useQuery({ queryKey: ['costs', 'dashboards', 'portfolio', month ?? ''], queryFn: () => getPortfolio(month) })
export const usePurchases = (code: string) => useQuery({ queryKey: ['costs', 'dashboards', 'purchases', code], queryFn: () => getPurchases(code), enabled: !!code })
