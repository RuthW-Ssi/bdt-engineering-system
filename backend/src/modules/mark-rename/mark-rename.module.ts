import { Module } from '@nestjs/common'
import { MarkAliasService } from './mark-alias.service'
import { BomLineageService } from './bom-lineage.service'

// Leaf module (2026-10-21): imported by BomUpload, WorkOrders and
// ManufacturingOrders; imports nothing but the global PrismaModule.
@Module({ providers: [MarkAliasService, BomLineageService], exports: [MarkAliasService, BomLineageService] })
export class MarkRenameModule {}
