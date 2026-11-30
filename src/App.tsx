/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useAuthStore } from './store/useAuthStore';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Companies from './pages/Companies';
import Inventory from './pages/Inventory';
import POS from './pages/POS';
import Employees from './pages/Employees';
import Reports from './pages/Reports';
import Expenses from './pages/Expenses';
import Loans from './pages/Loans';
import Purchases from './pages/Purchases';
import Accounting from './pages/Accounting';
import Payroll from './pages/Payroll';
import AuditLogs from './pages/AuditLogs';
import Notifications from './pages/Notifications';
import Profile from './pages/Profile';
import Settings from './pages/Settings';
import Register from './pages/Register';
import Users from './pages/Users';
import DashboardLayout from './components/layout/DashboardLayout';
import { PWAUpdater } from './components/PWAUpdater';
import { ThemeProvider } from './components/ThemeProvider';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useSync } from './hooks/useSync';

function ProtectedRoute({
  children,
  roles,
  permission,
}: {
  children: React.ReactNode;
  roles?: string[];
  permission?: string;
}) {
  const { isAuthenticated, currentUser } = useAuthStore();

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (currentUser?.status === 'SUSPENDED') {
    return <Navigate to="/login" replace />;
  }

  if (currentUser) {
    if (roles && !roles.includes(currentUser.role)) {
      return <Navigate to="/" replace />;
    }

    if (
      permission &&
      currentUser.role !== 'SUPER_ADMIN' &&
      currentUser.role !== 'COMPANY_ADMIN' &&
      !currentUser.permissions?.includes(permission)
    ) {
      return <Navigate to="/" replace />;
    }
  }

  return <>{children}</>;
}

export default function App() {
  const { isAuthenticated } = useAuthStore();

  useSync();

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <Router>
          <PWAUpdater />
          <Routes>
            <Route path="/login" element={!isAuthenticated ? <Login /> : <Navigate to="/" replace />} />
            <Route path="/register" element={!isAuthenticated ? <Register /> : <Navigate to="/" replace />} />

            <Route
              element={
                <ProtectedRoute>
                  <DashboardLayout />
                </ProtectedRoute>
              }
            >
              <Route path="/" element={<Dashboard />} />
              <Route path="/companies" element={<ProtectedRoute roles={['SUPER_ADMIN']}><Companies /></ProtectedRoute>} />
              <Route path="/users" element={<ProtectedRoute roles={['SUPER_ADMIN']}><Users /></ProtectedRoute>} />
              <Route path="/inventory" element={<ProtectedRoute permission="inventory"><Inventory /></ProtectedRoute>} />
              <Route path="/purchases" element={<ProtectedRoute roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER']} permission="inventory"><Purchases /></ProtectedRoute>} />
              <Route path="/pos" element={<ProtectedRoute permission="pos"><POS /></ProtectedRoute>} />
              <Route path="/employees" element={<ProtectedRoute roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER']} permission="hr"><Employees /></ProtectedRoute>} />
              <Route path="/payroll" element={<ProtectedRoute roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER']} permission="hr"><Payroll /></ProtectedRoute>} />
              <Route path="/expenses" element={<ProtectedRoute permission="expenses"><Expenses /></ProtectedRoute>} />
              <Route path="/loans" element={<ProtectedRoute roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER']} permission="loans"><Loans /></ProtectedRoute>} />
              <Route path="/accounting" element={<ProtectedRoute roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER']}><Accounting /></ProtectedRoute>} />
              <Route path="/reports" element={<ProtectedRoute permission="sales"><Reports /></ProtectedRoute>} />
              <Route path="/audit-logs" element={<ProtectedRoute roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MANAGER']}><AuditLogs /></ProtectedRoute>} />
              <Route path="/notifications" element={<ProtectedRoute><Notifications /></ProtectedRoute>} />
              <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
              <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
            </Route>

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          <Toaster position="top-right" richColors />
        </Router>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
