import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorBoundary } from '../components/feedback/ErrorBoundary.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { DashboardLayout } from '../components/layout/DashboardLayout.jsx';
import { useAuth } from '../hooks/useAuth.js';

const lazyNamed = (loader, exportName) =>
  lazy(() => loader().then((mod) => ({ default: mod[exportName] })));

const ActivityLogsPage = lazyNamed(() => import('../pages/ActivityLogsPage.jsx'), 'ActivityLogsPage');
const AlertsPage = lazyNamed(() => import('../pages/AlertsPage.jsx'), 'AlertsPage');
const AnalyticsPage = lazyNamed(() => import('../pages/AnalyticsPage.jsx'), 'AnalyticsPage');
const IncidentsPage = lazyNamed(() => import('../pages/IncidentsPage.jsx'), 'IncidentsPage');
const LoginPage = lazyNamed(() => import('../pages/LoginPage.jsx'), 'LoginPage');
const MonitorDetailPage = lazyNamed(() => import('../pages/MonitorDetailPage.jsx'), 'MonitorDetailPage');
const MonitorFormPage = lazyNamed(() => import('../pages/MonitorFormPage.jsx'), 'MonitorFormPage');
const MonitoringHistoryPage = lazyNamed(() => import('../pages/MonitoringHistoryPage.jsx'), 'MonitoringHistoryPage');
const MonitorsPage = lazyNamed(() => import('../pages/MonitorsPage.jsx'), 'MonitorsPage');
const NotFoundPage = lazyNamed(() => import('../pages/NotFoundPage.jsx'), 'NotFoundPage');
const OverviewPage = lazyNamed(() => import('../pages/OverviewPage.jsx'), 'OverviewPage');
const ProfilePage = lazyNamed(() => import('../pages/ProfilePage.jsx'), 'ProfilePage');
const ReportsPage = lazyNamed(() => import('../pages/ReportsPage.jsx'), 'ReportsPage');
const SettingsPage = lazyNamed(() => import('../pages/SettingsPage.jsx'), 'SettingsPage');
const StatusPagesPage = lazyNamed(() => import('../pages/StatusPagesPage.jsx'), 'StatusPagesPage');

function RouteLoadingFallback() {
  return (
    <div style={{ padding: 32, maxWidth: 560, margin: '24px auto' }}>
      <LoadingState label="Loading view" rows={4} />
    </div>
  );
}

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
  const location = useLocation();
  return (
    <ErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<RouteLoadingFallback />}>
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
      </Suspense>
    </ErrorBoundary>
  );
}
