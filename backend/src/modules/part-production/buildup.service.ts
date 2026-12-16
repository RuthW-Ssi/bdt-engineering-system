import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Part Production P2 — kit issue / void, BU pieces, build-up board (WP-A2). Skeleton from WP-A1; filled by WP-A2 (plan p2-dev-plan.md §3).
@Injectable()
export class BuildupService {
  constructor(private readonly prisma: PrismaService) {}
}
