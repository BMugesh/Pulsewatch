import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { ActivityLogsPage } from '../pages/ActivityLogsPage.jsx';
import { AlertsPage } from '../pages/AlertsPage.jsx';
import { AnalyticsPage } from '../pages/AnalyticsPage.jsx';
import { IncidentsPage } from '../pages/IncidentsPage.jsx';
import { LoginPage } from '../pages/LoginPage.jsx';
import { MonitorDetailPage } from '../pages/MonitorDetailPage.jsx';
import { MonitorFormPage } from '../pages/MonitorFormPage.jsx';
import { MonitoringHistoryPage } from '../pages/MonitoringHistoryPage.jsx';
import { MonitorsPage } from '../pages/MonitorsPage.jsx';
import { NotFoundPage } from '../pages/NotFoundPage.jsx';
import { OverviewPage } from '../pages/OverviewPage.jsx';
import { ProfilePage } from '../pages/ProfilePage.jsx';
import { ReportsPage } from '../pages/ReportsPage.jsx';
import { SettingsPage } from '../pages/SettingsPage.jsx';
import { StatusPagesPage } from '../pages/StatusPagesPage.jsx';

function RequireSession({ children }) {
  const { isAuthenticated, isBootstrapping } = useAuth();
  const location = useLocation();

  if (isBootstrapping) {
    return (
      <div style={{ padding: 32, maxWidth: 480, margin: '40px auto' }}>
        <LoadingState label="Checking authentication session" rows={3} />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return children;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireSession>
            <DashboardLayout />
          </RequireSession>
        }
      >
        <Route path="/" element={<OverviewPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/monitors" element={<MonitorsPage />} />
        <Route path="/monitors/new" element={<MonitorFormPage />} />
        <Route path="/monitors/:id" element={<MonitorDetailPage />} />
        <Route path="/monitors/:id/edit" element={<MonitorFormPage />} />
        <Route path="/history" element={<MonitoringHistoryPage />} />
        <Route path="/status-pages" element={<StatusPagesPage />} />
        <Route path="/incidents" element={<IncidentsPage />} />
        <Route path="/alerts" element={<AlertsPage />} />
        <Route path="/activity" element={<ActivityLogsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
