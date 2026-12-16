import type { KitStatus, StageStatus } from '../../api/pp-kits'
import { KIT_STATUS_CLASS, KIT_STATUS_LABEL, STAGE_STATUS_CLASS, STAGE_STATUS_LABEL } from './kitLabels'

export function KitStatusBadge({ status }: { status: KitStatus }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${KIT_STATUS_CLASS[status]}`}>{KIT_STATUS_LABEL[status]}</span>
}

export function StageBadge({ status }: { status: StageStatus }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${STAGE_STATUS_CLASS[status]}`}>{STAGE_STATUS_LABEL[status]}</span>
}
