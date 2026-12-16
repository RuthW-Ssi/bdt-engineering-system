import type { KitStatus } from '../../api/pp-kits'
import { KIT_STATUS_CLASS, KIT_STATUS_LABEL } from './kitLabels'

export function KitStatusBadge({ status }: { status: KitStatus }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${KIT_STATUS_CLASS[status]}`}>{KIT_STATUS_LABEL[status]}</span>
}
