import type { TestResult } from '../../api/machine-capability'
import { RESULT_TONE } from './capabilityRules'

export function ResultPill({ result, label }: { result: TestResult | null | undefined; label?: string }) {
  const tone = RESULT_TONE[result ?? 'NONE']
  return <span style={{ background: tone.bg, color: tone.fg, fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 10, whiteSpace: 'nowrap' }}>{label ?? result ?? 'No test'}</span>
}
