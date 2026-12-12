import React, { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useRealtimeStatus } from '../../hooks/useRealtimeStatus.js';
import { ScreenReaderStatus } from '../accessibility/ScreenReaderStatus.jsx';
import { ErrorBoundary } from '../feedback/ErrorBoundary.jsx';
import { LoadingState } from '../feedback/LoadingState.jsx';
import { ApplicationHeader } from './ApplicationHeader.jsx';
import { ApplicationSidebar } from './ApplicationSidebar.jsx';

function isTabletCollapseWidth() {
  return (
    typeof window !== 'undefined' &&
    window.innerWidth >= 768 &&
    window.innerWidth <= 1120
  );
}

export function DashboardLayout() {
  const { statusAnnouncement } = useRealtimeStatus();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(() => isTabletCollapseWidth());
  const [manualOverride, setManualOverride] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => {
      if (!manualOverride) {
        setCollapsed(isTabletCollapseWidth());
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [manualOverride]);

  useEffect(() => {
    if (!mobileOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <div className="pw-shell">
      <a href="#main-content" className="pw-skip-link">
        Skip to main content
      </a>

      <ApplicationSidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onToggleCollapse={() => {
          setManualOverride(true);
          setCollapsed((c) => !c);
        }}
        onCloseMobile={() => setMobileOpen(false)}
      />

      <div className="pw-workspace">
        <ApplicationHeader onOpenMobileNav={() => setMobileOpen(true)} />
        <main id="main-content" className="pw-main" tabIndex={-1}>
          <ErrorBoundary variant="embedded" resetKey={location.pathname}>
            <Suspense fallback={<LoadingState label="Loading view" rows={5} />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <ScreenReaderStatus message={statusAnnouncement} />
    </div>
  );
}
