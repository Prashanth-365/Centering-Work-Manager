import { Navigate, Route, Routes } from 'react-router-dom'
import { AppShell } from '@/components/AppShell'
import { BackButtonHandler } from '@/components/BackButtonHandler'
import { LockGate } from '@/components/LockGate'
import { Toaster } from '@/components/ui/toaster'
import { Dashboard } from '@/screens/Dashboard'
import { BuildingsList } from '@/screens/buildings/BuildingsList'
import { BuildingDetail } from '@/screens/buildings/BuildingDetail'
import { BuildingForm } from '@/screens/buildings/BuildingForm'
import { MoldDetail } from '@/screens/molds/MoldDetail'
import { MoldForm } from '@/screens/molds/MoldForm'
import { BillEditor } from '@/screens/bills/BillEditor'
import { BuildingBillView, MoldBillView } from '@/screens/bills/BillView'
import { WorkersList } from '@/screens/workers/WorkersList'
import { WorkerDetail } from '@/screens/workers/WorkerDetail'
import { WorkerForm } from '@/screens/workers/WorkerForm'
import { OwnersList } from '@/screens/owners/OwnersList'
import { OwnerDetail } from '@/screens/owners/OwnerDetail'
import { OwnerForm } from '@/screens/owners/OwnerForm'
import { AttendanceList } from '@/screens/attendance/AttendanceList'
import { AttendanceForm } from '@/screens/attendance/AttendanceForm'
import { Payments } from '@/screens/payments/Payments'
import { SyncScreen } from '@/screens/payments/SyncScreen'
import { PaymentEntry } from '@/screens/payments/PaymentEntry'
import { PaymentConfirm } from '@/screens/payments/PaymentConfirm'
import { Weekly } from '@/screens/Weekly'
import { ProfitBreakdown } from '@/screens/ProfitBreakdown'
import { More } from '@/screens/More'
import { Settings } from '@/screens/Settings'
import { AuthGate } from '@/components/AuthGate'
import { useAccount } from '@/components/AuthGate'
import { Portal } from '@/screens/Portal'

function AuthenticatedApp() {
  const { member } = useAccount()
  if (member.role !== 'admin') return <><Portal /><Toaster /></>
  return (
    <LockGate>
      <BackButtonHandler />
      <Routes>
        {/* Browsing screens — bottom nav present */}
        <Route element={<AppShell />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/buildings" element={<BuildingsList />} />
          <Route path="/buildings/:id" element={<BuildingDetail />} />
          <Route path="/molds/:id" element={<MoldDetail />} />
          <Route path="/molds/:id/bill/view" element={<MoldBillView />} />
          <Route path="/buildings/:id/bill" element={<BuildingBillView />} />
          <Route path="/workers" element={<WorkersList />} />
          <Route path="/workers/:id" element={<WorkerDetail />} />
          <Route path="/owners" element={<OwnersList />} />
          <Route path="/owners/:id" element={<OwnerDetail />} />
          <Route path="/attendance" element={<AttendanceList />} />
          <Route path="/payments" element={<Payments />} />
          <Route path="/weekly" element={<Weekly />} />
          <Route path="/more" element={<More />} />
          <Route path="/settings" element={<Settings />} />
        </Route>

        {/* Focused full-screen flows — no bottom nav */}
        <Route path="/buildings/new" element={<BuildingForm />} />
        <Route path="/buildings/:id/edit" element={<BuildingForm />} />
        <Route path="/buildings/:buildingId/molds/new" element={<MoldForm />} />
        <Route path="/molds/:id/edit" element={<MoldForm />} />
        <Route path="/molds/:id/bill" element={<BillEditor />} />
        <Route path="/workers/new" element={<WorkerForm />} />
        <Route path="/workers/:id/edit" element={<WorkerForm />} />
        <Route path="/owners/new" element={<OwnerForm />} />
        <Route path="/owners/:id/edit" element={<OwnerForm />} />
        <Route path="/attendance/new" element={<AttendanceForm />} />
        <Route path="/attendance/:id/edit" element={<AttendanceForm />} />
        <Route path="/payments/sync" element={<SyncScreen />} />
        <Route path="/payments/new" element={<PaymentEntry />} />
        <Route path="/payments/confirm" element={<PaymentConfirm />} />
        <Route path="/profit" element={<ProfitBreakdown />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster />
    </LockGate>
  )
}

export default function App() {
  return <AuthGate><AuthenticatedApp /></AuthGate>
}
