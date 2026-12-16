import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Part Production P2 — heat ↔ assembly traceability and gate settings (WP-A4). Skeleton from WP-A1; filled by WP-A4 (plan p2-dev-plan.md §3).
@Injectable()
export class TraceService {
  constructor(private readonly prisma: PrismaService) {}
}
