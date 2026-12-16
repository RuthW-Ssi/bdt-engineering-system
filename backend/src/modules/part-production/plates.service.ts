import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

// Plate stock (pp_plate) and Excel import — filled in by WP2.
@Injectable()
export class PlatesService {
  constructor(private readonly prisma: PrismaService) {}
}
