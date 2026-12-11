import { Module } from '@nestjs/common'
import { CuttingPlanPlateTestController } from './cutting-plan-plate-test.controller'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'
import { PlateBomService } from './plate-bom'
import { PlateSizesService } from './plate-sizes'
import { PlateBaselineService } from './plate-baseline'
import { PlateSpService } from './plate-sp'
import { PlateStoredNcService } from './plate-stored-nc'
import { PlateRemnantsService } from './plate-remnants'
import { FileStorageModule } from '../file-storage/file-storage.module'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): kept apart from the real Plate tab and from CP-Shape-Test on purpose; nothing is stored.
// CPP-ST-047: PlateStoredNcService reads the NC1 files stored at BOM upload (FileStorageModule, getObject only); still writes nothing.
// CPP-ST-057: register remnants to pick as stock (PlateRemnantsService, read only).
// CPP-ST-002: quantities read from the BOM (PlateBomService, read only). CPP-ST-043: past Plate upload sizes (PlateSizesService, read only). CPP-ST-006: % nesting of uploaded plates (PlateBaselineService, read only). CPP-ST-034: Plate uploads of a zone for the Smart Production comparison (PlateSpService, read only).
@Module({ imports: [FileStorageModule], controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService, PlateBomService, PlateSizesService, PlateBaselineService, PlateSpService, PlateStoredNcService, PlateRemnantsService] })
export class CuttingPlanPlateTestModule {}
