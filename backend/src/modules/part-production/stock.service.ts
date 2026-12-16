import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Part Production P2 — locations, stock on hand, move ledger, transfers (WP-A3). Skeleton from WP-A1; filled by WP-A3 (plan p2-dev-plan.md §3).
@Injectable()
export class StockService {
  constructor(private readonly prisma: PrismaService) {}
}
