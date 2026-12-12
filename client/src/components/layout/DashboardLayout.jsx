import React, { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { useRealtimeStatus } from '../../hooks/useRealtimeStatus.js';
import { ScreenReaderStatus } from '../accessibility/ScreenReaderStatus.jsx';
import { ApplicationHeader } from './ApplicationHeader.jsx';
import { ApplicationSidebar } from './ApplicationSidebar.jsx';

export function DashboardLayout() {
  const { statusAnnouncement } = useRealtimeStatus();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="pw-shell">
      <a href="#main-content" className="pw-skip-link">
        Skip to main content
      </a>

      <ApplicationSidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onToggleCollapse={() => setCollapsed((c) => !c)}
        onCloseMobile={() => setMobileOpen(false)}
      />

      <div className="pw-workspace">
        <ApplicationHeader onOpenMobileNav={() => setMobileOpen(true)} />
        <main id="main-content" className="pw-main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>

      <ScreenReaderStatus message={statusAnnouncement} />
    </div>
  );
}
