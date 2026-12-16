import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Part Production P2 — web/flange part roles (WP-A2). Skeleton from WP-A1; filled by WP-A2 (plan p2-dev-plan.md §3).
@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService) {}
}
