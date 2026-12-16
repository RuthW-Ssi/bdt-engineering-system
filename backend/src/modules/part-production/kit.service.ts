import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Kit status, part tags (sort, labels) and shortage — filled in by WP4.
@Injectable()
export class KitService {
  constructor(private readonly prisma: PrismaService) {}
}
