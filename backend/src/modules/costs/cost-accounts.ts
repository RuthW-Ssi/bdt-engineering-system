// Cost element = GL account (plan: costing/plan/account-elements-plan.md). Pure helpers shared by the importers.
//   normaliseAccount  'ACC.56521' / ' acc.56521 ' → '56521'; blank → null
//   subCodeOf         optional split inside an account: 56521 SHP / ACC (null without a hint), 67212 · 67213 BIF / BOF
//   RETIRED_ACCOUNT   old element code → the account it became (same map as the data migration's fallback)

export function normaliseAccount(v: unknown): string | null {
  const s = v == null ? '' : String(v).trim().replace(/^ACC\./i, '').trim()
  return s || null
}

// BIF / BOF as a whole word; letters of any script count as word characters (same as Postgres \m…\M,
// so 'ผลิตBIF' does not match — the data migration and the importers agree).
const word = (w: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${w}(?![\\p{L}\\p{N}_])`, 'iu')
const BIF = word('BIF')
const BOF = word('BOF')

export interface SubHints { legacyCode?: string | null; itemCode?: string | null; description?: string | null }

export function subCodeOf(account: string | null | undefined, hints: SubHints = {}): string | null {
  const acct = normaliseAccount(account)
  if (acct === '56521') {
    // No hint (no old code MAT-SEC/MAT-STL, no BDTA item prefix) → null: do not guess SHP.
    if (hints.legacyCode?.toUpperCase() === 'MAT-SEC' || /^BDTA/i.test(hints.itemCode ?? '')) return 'ACC'
    if (hints.legacyCode?.toUpperCase() === 'MAT-STL') return 'SHP'
    return null
  }
  if (acct === '67212' || acct === '67213') {
    const d = hints.description ?? ''
    return BIF.test(d) ? 'BIF' : BOF.test(d) ? 'BOF' : null
  }
  return null
}

/** Old (retired) element code → account it became, with the sub-code to use. */
export const RETIRED_ACCOUNT: Record<string, { account: string; sub?: string }> = {
  'MAT-PLT': { account: '56515' },
  'MAT-STL': { account: '56521', sub: 'SHP' },
  'MAT-SEC': { account: '56521', sub: 'ACC' },
  'MAT-PNT': { account: '56523' },
  'MAT-CON': { account: '56130' },
  'SUB-FAB': { account: '67212' },
  'SUB-PNT': { account: '67213' },
  'LOG-TRN': { account: '66903' },
  'ERC-LAB': { account: '67216' },
  'ERC-EQP': { account: '62102' },
  'ENG-DES': { account: '67299' },
  'PRJ-INS': { account: '62201' },
  'PRJ-MGT': { account: '69337' },
}
