import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom'
import { Toaster } from 'sonner'
import { AuthProvider } from './context/AuthContext'
import { ProjectProvider } from './context/ProjectContext'
import { ConfirmProvider } from './components/ui/ConfirmDialog'
import { ProtectedRoute } from './components/ProtectedRoute'
import { LoginPage } from './pages/LoginPage'
import { CustomerList } from './pages/CustomerList'
import { ProjectList } from './pages/ProjectList'
import { ProjectProgress } from './pages/ProjectProgress'
import { ProjectProgressHistory } from './pages/ProjectProgressHistory'
import { CostOverview } from './pages/CostOverview'
import { ProjectCost } from './pages/ProjectCost'
import { CostDashboards } from './pages/CostDashboards'
import { ZoneList } from './pages/ZoneList'
import { RoutingList } from './pages/RoutingList'
import { RoutingBuilder } from './pages/RoutingBuilder'
import { WorkcenterMaster } from './pages/WorkcenterMaster'
import { ProductList } from './pages/ProductList'
import { ProductDetail } from './pages/ProductDetail'
import { MaterialList } from './pages/MaterialList'
import { MaterialDetail } from './pages/MaterialDetail'
import { BomList } from './pages/BomList'
import { BomUpload } from './pages/BomUpload'
import { BomDispatchDetail } from './pages/BomDispatchDetail'
import { BomPaintConfig } from './pages/BomPaintConfig'
import { BindingRuleManager } from './pages/BindingRuleManager'
import OperationLibraryList from './pages/OperationLibraryList'
import OperationBuilder from './pages/OperationBuilder'
import { ActivityLibraryList } from './pages/ActivityLibraryList'
import { Dashboard } from './pages/Dashboard'
import { MachineDetail } from './pages/MachineDetail'
import { ResourceList } from './pages/ResourceList'
import { MoNew } from './pages/MoNew'
import { MoPartNew } from './pages/MoPartNew'
import { MoDetail } from './pages/MoDetail'
import { OrderHub } from './pages/OrderHub'
import { ProductionSchedule } from './pages/ProductionSchedule'
import { WoDetail } from './pages/WoDetail'
import { CuttingPlanList } from './pages/CuttingPlanList'
import { CuttingPlanDetail } from './pages/CuttingPlanDetail'
import { CuttingPlanPlate } from './pages/CuttingPlanPlate'
import { PlateStock } from './pages/PlateStock'
import { CuttingOrderList } from './pages/CuttingOrderList'
import { CuttingOrderDetail } from './pages/CuttingOrderDetail'
import { PartTagPrint } from './pages/PartTagPrint'
import { KitStatus } from './pages/KitStatus'
import { StockLocations } from './pages/StockLocations'
import { Traceability } from './pages/Traceability'
import { PartTagScan } from './pages/PartTagScan'
import { KitIssueDetail } from './pages/KitIssueDetail'
import { BuildUpBoard } from './pages/BuildUpBoard'
import { BuPieceScan } from './pages/BuPieceScan'
import { CapabilityBoard } from './pages/CapabilityBoard'
import { CapabilityTestForm } from './pages/CapabilityTestForm'
import { CapabilityTestDetail } from './pages/CapabilityTestDetail'
import { CapabilityProfile } from './pages/CapabilityProfile'
import { CapabilityCriteria } from './pages/CapabilityCriteria'
import { BimViewer } from './pages/BimViewer'
import { DrawingList } from './pages/DrawingList'
import { UsersPage } from './pages/UsersPage'
import { DocumentCenter } from './pages/DocumentCenter'
import { MobileDocumentList } from './pages/mobile/MobileDocumentList'
import { MobileViewportGate } from './components/mobile/MobileViewportGate'
import { MobileNavShell } from './components/mobile/MobileNavShell'
import { DesktopViewportGate } from './components/mobile/DesktopViewportGate'
import { MobileProjectList } from './pages/mobile/MobileProjectList'
import { MobileZoneList } from './pages/mobile/MobileZoneList'
import { MobileAssemblyList } from './pages/mobile/MobileAssemblyList'
import { MobileProgressForm } from './pages/mobile/MobileProgressForm'
import { MobileProgressHistory } from './pages/mobile/MobileProgressHistory'

function Placeholder({ title }: { title: string }) {
  return (
    <div className="flex items-center justify-center" style={{ height: 'calc(100vh - 56px)', color: '#8E8E8E', fontSize: 14 }}>
      {title} — coming soon
    </div>
  )
}

function RedirectOpEdit() {
  const { id } = useParams<{ id: string }>()
  return <Navigate to={`/operation-library/${id}/edit`} replace />
}

export default function App() {
  return (
    <AuthProvider>
      <ProjectProvider>
      <ConfirmProvider>
      <Toaster
        position="top-right"
        toastOptions={{
          style: { fontFamily: 'inherit', fontSize: 13, borderRadius: 8 },
          classNames: {},
        }}
        richColors
      />
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* Mobile progress-entry flow — deliberately outside the AppShell/
              Sidebar tree (see mobile audit: the Sidebar is a fixed-width
              desktop shell with no mobile drawer, so nothing under it works
              on a phone). Each page is its own self-contained screen with
              MobileHeader for back-nav; auth-gated the same as the desktop
              routes below via the bare ProtectedRoute (no viewModules check
              — progress entry uses the same 'project-tracking' permission
              the desktop table already enforces, checked in-page). */}
          <Route element={<ProtectedRoute><MobileViewportGate /></ProtectedRoute>}>
            <Route element={<MobileNavShell />}>
              <Route path="/m/projects" element={<MobileProjectList />} />
              <Route path="/m/projects/:code/zones" element={<MobileZoneList />} />
              <Route path="/m/projects/:code/zones/:zoneId" element={<MobileAssemblyList />} />
              <Route path="/m/projects/:code/zones/:zoneId/assemblies/:assemblyId" element={<MobileProgressForm />} />
              <Route path="/m/projects/:code/history" element={<MobileProgressHistory />} />
              <Route path="/m/documents" element={<MobileDocumentList />} />
            </Route>
          </Route>
          {/* Part Production P1: a part tag's QR opens this page, usually on a phone — so it sits outside both
              viewport gates (DesktopViewportGate would bounce a phone to /m/projects) and outside the Sidebar
              shell; login still required, `next` brings the user back here after sign-in. */}
          <Route path="/part-production/tags/:id" element={<ProtectedRoute viewModules={['part-production']}><PartTagScan /></ProtectedRoute>} />
          {/* P2: BU piece QR and Kit-FIT label QR open on a phone too — same placement as the tag route. */}
          <Route path="/part-production/bu/:id" element={<ProtectedRoute viewModules={['part-production']}><BuPieceScan /></ProtectedRoute>} />
          <Route path="/part-production/kit-issues/:id" element={<ProtectedRoute viewModules={['part-production']}><KitIssueDetail /></ProtectedRoute>} />
          {/* CNC capability: the test form and the test-piece QR page are used at the machine, on a phone. */}
          <Route path="/machine-capability/tests/new" element={<ProtectedRoute viewModules={['machine-capability']}><CapabilityTestForm /></ProtectedRoute>} />
          <Route path="/machine-capability/tests/:id" element={<ProtectedRoute viewModules={['machine-capability']}><CapabilityTestDetail /></ProtectedRoute>} />
          <Route
            element={
              <ProtectedRoute>
                <DesktopViewportGate />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/customers" element={<ProtectedRoute viewModules={['customers']}><CustomerList /></ProtectedRoute>} />
            <Route path="/projects" element={<ProtectedRoute viewModules={['projects']}><ProjectList /></ProtectedRoute>} />
            <Route path="/projects/:code/progress" element={<ProtectedRoute viewModules={['project-tracking']}><ProjectProgress /></ProtectedRoute>} />
            <Route path="/projects/:code/progress/history" element={<ProtectedRoute viewModules={['project-tracking']}><ProjectProgressHistory /></ProtectedRoute>} />
            <Route path="/costs" element={<ProtectedRoute viewModules={['costs']}><CostOverview /></ProtectedRoute>} />
            <Route path="/costs/:code" element={<ProtectedRoute viewModules={['costs']}><ProjectCost /></ProtectedRoute>} />
            <Route path="/dashboards" element={<Navigate to="/dashboards/d1" replace />} />
            <Route path="/dashboards/:board" element={<ProtectedRoute viewModules={['costs']}><CostDashboards /></ProtectedRoute>} />
            <Route path="/zones" element={<ProtectedRoute viewModules={['project-zones', 'sub-zones']}><ZoneList /></ProtectedRoute>} />
            <Route path="/engineer-products" element={<ProtectedRoute viewModules={['products']}><ProductList /></ProtectedRoute>} />
            <Route path="/engineer-products/:code" element={<ProtectedRoute viewModules={['products']}><ProductDetail /></ProtectedRoute>} />
            <Route path="/materials" element={<ProtectedRoute viewModules={['materials']}><MaterialList /></ProtectedRoute>} />
            <Route path="/materials/:code" element={<ProtectedRoute viewModules={['materials']}><MaterialDetail /></ProtectedRoute>} />
            <Route path="/bom" element={<ProtectedRoute viewModules={['boms']}><BomList /></ProtectedRoute>} />
            <Route path="/bom/upload" element={<ProtectedRoute viewModules={['boms']}><BomUpload /></ProtectedRoute>} />
            <Route path="/bom/dispatch/:id/paint" element={<ProtectedRoute viewModules={['boms']}><BomPaintConfig /></ProtectedRoute>} />
            <Route path="/bom/dispatch/:id" element={<ProtectedRoute viewModules={['boms']}><BomDispatchDetail /></ProtectedRoute>} />
            <Route path="/bim-viewer" element={<ProtectedRoute viewModules={['bim']}><BimViewer /></ProtectedRoute>} />
            <Route path="/drawings" element={<ProtectedRoute><DrawingList /></ProtectedRoute>} />
            <Route path="/routings" element={<ProtectedRoute viewModules={['routings']}><RoutingList /></ProtectedRoute>} />
            <Route path="/routings/new" element={<ProtectedRoute viewModules={['routings']}><RoutingBuilder /></ProtectedRoute>} />
            <Route path="/routings/:id/edit" element={<ProtectedRoute viewModules={['routings']}><RoutingBuilder /></ProtectedRoute>} />
            <Route path="/admin/workcenters" element={<ProtectedRoute viewModules={['routings']}><WorkcenterMaster /></ProtectedRoute>} />
            <Route path="/admin/binding-rules" element={<ProtectedRoute viewModules={['routings']}><BindingRuleManager /></ProtectedRoute>} />
            <Route path="/admin/users" element={<ProtectedRoute roles={['admin']}><UsersPage /></ProtectedRoute>} />
            <Route path="/documents" element={<ProtectedRoute><DocumentCenter /></ProtectedRoute>} />

            {/* New canonical routes */}
            <Route path="/operation-library" element={<ProtectedRoute viewModules={['routings']}><OperationLibraryList /></ProtectedRoute>} />
            <Route path="/operation-library/new" element={<ProtectedRoute viewModules={['routings']}><OperationBuilder /></ProtectedRoute>} />
            <Route path="/operation-library/:id/edit" element={<ProtectedRoute viewModules={['routings']}><OperationBuilder /></ProtectedRoute>} />

            {/* Redirects from old paths */}
            <Route path="/admin/operation-library" element={<Navigate to="/operation-library" replace />} />
            <Route path="/admin/operation-library/new" element={<Navigate to="/operation-library/new" replace />} />
            <Route path="/admin/operation-library/:id/edit" element={<RedirectOpEdit />} />

            {/* 2026-08-05: Activity Library folded into `routings` permission
                (not its own module) — it's a sibling of Routing Template /
                Operation Library in the same sidebar group, and nothing
                outside routings reads its data */}
            <Route path="/activity-library" element={<ProtectedRoute viewModules={['routings']}><ActivityLibraryList /></ProtectedRoute>} />
            <Route path="/activity-library/new" element={<Navigate to="/activity-library" replace />} />
            <Route path="/activity-library/:id/edit" element={<ProtectedRoute viewModules={['routings']}><ActivityLibraryList /></ProtectedRoute>} />
            <Route path="/resources" element={<ProtectedRoute viewModules={['machines']}><ResourceList /></ProtectedRoute>} />
            <Route path="/machines" element={<Navigate to="/resources" replace />} />
            <Route path="/machines/:id" element={<ProtectedRoute viewModules={['machines']}><MachineDetail /></ProtectedRoute>} />
            {/* Sprint 14: Order Hub (MO ↔ WO tabs) */}
            <Route path="/machine-capability" element={<ProtectedRoute viewModules={['machine-capability']}><CapabilityBoard /></ProtectedRoute>} />
            <Route path="/machine-capability/machines/:id" element={<ProtectedRoute viewModules={['machine-capability']}><CapabilityProfile /></ProtectedRoute>} />
            <Route path="/machine-capability/criteria" element={<ProtectedRoute viewModules={['machine-capability']}><CapabilityCriteria /></ProtectedRoute>} />
            <Route path="/order" element={<ProtectedRoute viewModules={['orders']}><OrderHub /></ProtectedRoute>} />
            <Route path="/order/wo/:id" element={<ProtectedRoute viewModules={['orders']}><WoDetail /></ProtectedRoute>} />
            {/* Sprint 37: Production Schedule (bdt-scheduler-service board, ADR-0015) */}
            <Route path="/production-schedule" element={<ProtectedRoute viewModules={['orders']}><ProductionSchedule /></ProtectedRoute>} />
            {/* Sprint 13: Manufacturing Order · /mo list now aliases into the hub */}
            <Route path="/mo" element={<Navigate to="/order?tab=mo" replace />} />
            <Route path="/mo/new" element={<ProtectedRoute viewModules={['orders']}><MoNew /></ProtectedRoute>} />
            <Route path="/mo/new-part" element={<ProtectedRoute viewModules={['orders']}><MoPartNew /></ProtectedRoute>} />
            <Route path="/mo/:id/edit-part" element={<ProtectedRoute viewModules={['orders']}><MoPartNew /></ProtectedRoute>} />
            <Route path="/mo/:id/edit" element={<ProtectedRoute viewModules={['orders']}><MoNew /></ProtectedRoute>} />
            <Route path="/mo/:id" element={<ProtectedRoute viewModules={['orders']}><MoDetail /></ProtectedRoute>} />
            <Route path="/eco" element={<Placeholder title="ECO" />} />
            <Route path="/qc" element={<Placeholder title="QC" />} />
            <Route path="/reports" element={<Placeholder title="Reports" />} />
            <Route path="/cutting-plan" element={<ProtectedRoute viewModules={['cutting-plan']}><CuttingPlanList /></ProtectedRoute>} />
            <Route path="/cutting-plan/:id" element={<ProtectedRoute viewModules={['cutting-plan']}><CuttingPlanDetail /></ProtectedRoute>} />
            <Route path="/cutting-plan/:id/plate/:plate" element={<ProtectedRoute viewModules={['cutting-plan']}><CuttingPlanPlate /></ProtectedRoute>} />
            {/* Part Production P1 */}
            <Route path="/part-production/plates" element={<ProtectedRoute viewModules={['part-production']}><PlateStock /></ProtectedRoute>} />
            <Route path="/part-production/cutting-orders" element={<ProtectedRoute viewModules={['part-production']}><CuttingOrderList /></ProtectedRoute>} />
            <Route path="/part-production/cutting-orders/:id" element={<ProtectedRoute viewModules={['part-production']}><CuttingOrderDetail /></ProtectedRoute>} />
            <Route path="/part-production/cutting-orders/:id/tags/print" element={<ProtectedRoute viewModules={['part-production']}><PartTagPrint /></ProtectedRoute>} />
            <Route path="/part-production/kits" element={<ProtectedRoute viewModules={['part-production']}><KitStatus /></ProtectedRoute>} />
            <Route path="/part-production/buildup" element={<ProtectedRoute viewModules={['part-production']}><BuildUpBoard /></ProtectedRoute>} />
            <Route path="/part-production/stock" element={<ProtectedRoute viewModules={['part-production']}><StockLocations /></ProtectedRoute>} />
            <Route path="/part-production/trace" element={<ProtectedRoute viewModules={['part-production']}><Traceability /></ProtectedRoute>} />
          </Route>
        </Routes>
      </BrowserRouter>
      </ConfirmProvider>
      </ProjectProvider>
    </AuthProvider>
  )
}
