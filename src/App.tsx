/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import { NotificationProvider } from './contexts/NotificationContext';
import { Layout } from './components/Layout';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Documents } from './pages/Documents';
import { Projects } from './pages/Projects';
import { Devices } from './pages/Devices';
import { Admin } from './pages/Admin';
import { Profile } from './pages/Profile';
import { InventoryDashboard } from './pages/InventoryDashboard';
import { InventoryItems } from './pages/InventoryItems';
import { InventoryReceipts } from './pages/InventoryReceipts';
import { InventoryIssues } from './pages/InventoryIssues';
import { InventoryRequisitions } from './pages/InventoryRequisitions';
import { InventoryAudits } from './pages/InventoryAudits';
import { InventorySettings } from './pages/InventorySettings';
import { InventoryReconciliations } from './pages/InventoryReconciliations';
import { InventoryDisposals } from './pages/InventoryDisposals';
import { MeasurementForms } from './pages/MeasurementForms';
import { MeasurementRecords } from './pages/MeasurementRecords';
import { MeasuredEquipments } from './pages/MeasuredEquipments';
import { ShiftSchedule } from './pages/ShiftSchedule';
import { HREvents } from './pages/HREvents';
import { HRTasks } from './pages/HRTasks';
import { HRTaskLog } from './pages/HRTaskLog';

const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="flex items-center justify-center h-screen">Äang táº£i...</div>;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

export default function App() {
  return (
    <BrowserRouter>
      <NotificationProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="documents" element={<Documents />} />
            <Route path="projects" element={<Projects />} />
            <Route path="devices" element={<Devices />} />
            <Route path="admin" element={<Admin />} />
            
            {/* Device Measurements */}
            <Route path="measured-equipments" element={<MeasuredEquipments />} />
            <Route path="measurements/forms" element={<MeasurementForms />} />
            <Route path="measurements/records" element={<MeasurementRecords />} />
            
            {/* Inventory Routes */}
            <Route path="inventory" element={<InventoryDashboard />} />
            <Route path="inventory/items" element={<InventoryItems />} />
            <Route path="inventory/receipts" element={<InventoryReceipts />} />
            <Route path="inventory/issues" element={<InventoryIssues />} />
            <Route path="inventory/requisitions" element={<InventoryRequisitions />} />
            <Route path="inventory/audits" element={<InventoryAudits />} />
            <Route path="inventory/reconciliations" element={<InventoryReconciliations />} />
            <Route path="inventory/disposals" element={<InventoryDisposals />} />
            <Route path="inventory/settings" element={<InventorySettings />} />
            
            {/* HR / Shift Scheduling */}
            <Route path="shift-schedule" element={<ShiftSchedule />} />
          <Route path="events" element={<HREvents />} />
          <Route path="hr-tasks" element={<HRTasks />} />
            <Route path="hr-task-log" element={<HRTaskLog />} />
          </Route>
        </Routes>
      </NotificationProvider>
    </BrowserRouter>
  );
}

