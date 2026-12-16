import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Part Production P2 — WO release kit gate (exported to WorkOrdersModule) (WP-A4). Skeleton from WP-A1; filled by WP-A4 (plan p2-dev-plan.md §3).
@Injectable()
export class KitGateService {
  constructor(private readonly prisma: PrismaService) {}
}
