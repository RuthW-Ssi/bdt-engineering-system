import { Module } from '@nestjs/common'
import { BomUploadController } from './bom-upload.controller'
import { BomUploadService } from './bom-upload.service'
import { BomDiffService } from './bom-diff.service'
import { BomDiffBimMatchService } from './bom-diff-bim-match.service'
import { BomMatchingService } from './bom-matching.service'
import { XlsxParserService } from './xlsx-parser.service'
import { PaintConfigService } from './paint-config.service'
import { MarkRenameService } from './mark-rename.service'
import { MarkRevHistoryService } from './mark-rev-history.service'
import { NcFillService } from './nc-fill.service'
import { BomPreshopService } from './bom-preshop.service'
import { PreshopService } from '../manufacturing-orders/preshop/preshop.service'
import { FileStorageModule } from '../file-storage/file-storage.module'
import { ProductDerivationModule } from '../product-derivation/product-derivation.module'
import { ProductsModule } from '../products/products.module'
import { MarkRenameModule } from '../mark-rename/mark-rename.module'
import { ManufacturingOrdersModule } from '../manufacturing-orders/manufacturing-orders.module'

@Module({
  imports: [FileStorageModule, ProductDerivationModule, ProductsModule, MarkRenameModule, ManufacturingOrdersModule],
  controllers: [BomUploadController],
  providers: [BomUploadService, BomDiffService, BomDiffBimMatchService, BomMatchingService, XlsxParserService, PaintConfigService, MarkRenameService, MarkRevHistoryService, PreshopService, BomPreshopService, NcFillService],
  exports: [BomDiffService],
})
export class BomUploadModule {}
