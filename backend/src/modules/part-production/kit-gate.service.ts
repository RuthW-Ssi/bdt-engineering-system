import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'

/** What KitIssueService.void() asks the gate before voiding (inside its tx, under the project's kit lock). */
export interface VoidGateQuery {
  issue_id: number
  project_id: number
  zone_id: number
  assembly_mark: string
  stage: 'BU' | 'FIT'
  sets: number // sets the void takes away
}

// Part Production P2 — WO release kit gate (exported to WorkOrdersModule) (WP-A4). Skeleton from WP-A1; filled by WP-A4 (plan p2-dev-plan.md §3).
@Injectable()
export class KitGateService {
  constructor(private readonly prisma: PrismaService) {}

  /** Hook called by KitIssueService.void() (WP-A2) before anything is written: why the void would leave effective
   *  issued sets of (assembly, stage) below the sets already released to WOs, or null when it may go ahead.
   *  // ponytail: always null until WP-A4 adds the WO check (issued − q.sets ≥ released). */
  async voidBlockReason(_tx: Prisma.TransactionClient, _q: VoidGateQuery): Promise<string | null> {
    return null
  }
}
