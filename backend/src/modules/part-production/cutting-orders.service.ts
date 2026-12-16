import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Cutting Orders: generate / reserve / release / issue / cut — filled in by WP3.
@Injectable()
export class CuttingOrdersService {
  constructor(private readonly prisma: PrismaService) {}
}
