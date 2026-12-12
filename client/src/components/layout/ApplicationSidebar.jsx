import React from 'react';
import { NavLink } from 'react-router-dom';

const NAV_SECTIONS = [
  {
    label: 'OVERVIEW',
    items: [
      { to: '/', label: 'Dashboard', end: true, icon: 'grid' },
      { to: '/analytics', label: 'Analytics', end: false, icon: 'chart' },
    ],
  },
  {
    label: 'MONITORING',
    items: [
      { to: '/monitors', label: 'Endpoints', end: false, icon: 'pulse' },
      { to: '/history', label: 'Monitoring History', end: false, icon: 'clock' },
      { to: '/status-pages', label: 'Status Pages', end: false, icon: 'globe' },
    ],
  },
  {
    label: 'RELIABILITY',
    items: [
      { to: '/incidents', label: 'Incidents', end: false, icon: 'alert' },
      { to: '/alerts', label: 'Alerts', end: false, icon: 'bell' },
    ],
  },
  {
    label: 'MANAGEMENT',
    items: [
      { to: '/activity', label: 'Activity Logs', end: false, icon: 'list' },
      { to: '/reports', label: 'Reports', end: false, icon: 'file' },
    ],
  },
  {
    label: 'SYSTEM',
    items: [
      { to: '/settings', label: 'Settings', end: false, icon: 'sliders' },
      { to: '/profile', label: 'Profile', end: false, icon: 'user' },
    ],
  },
];

function NavIcon({ name }) {
  const props = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  };

  switch (name) {
    case 'grid':
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </svg>
      );
    case 'chart':
      return (
        <svg {...props}>
          <path d="M3 3v18h18" />
          <path d="m19 9-5 5-4-4-3 3" />
        </svg>
      );
    case 'pulse':
      return (
        <svg {...props}>
          <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'globe':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      );
    case 'alert':
      return (
        <svg {...props}>
          <path d="m10.29 3.86-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.71-3l-8-14a2 2 0 0 0-3.42 0Z" />
          <path d="M12 9v4M12 17h.01" />
        </svg>
      );
    case 'bell':
      return (
        <svg {...props}>
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
      );
    case 'list':
      return (
        <svg {...props}>
          <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
        </svg>
      );
    case 'file':
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
          <path d="M14 2v6h6M8 13h8M8 17h5" />
        </svg>
      );
    case 'sliders':
      return (
        <svg {...props}>
          <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
        </svg>
      );
    case 'user':
    default:
      return (
        <svg {...props}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21a8 8 0 0 1 16 0" />
        </svg>
      );
  }
}

export function ApplicationSidebar({
  collapsed = false,
  mobileOpen = false,
  onToggleCollapse,
  onCloseMobile,
}) {
  return (
    <>
      <div
        className={`pw-drawer-backdrop ${mobileOpen ? 'is-open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside
        className={`pw-sidebar ${collapsed ? 'is-collapsed' : ''} ${
          mobileOpen ? 'is-mobile-open' : ''
        }`}
        aria-label="Primary navigation"
      >
        <div className="pw-sidebar-brand">
          <NavLink to="/" className="pw-brand-link" onClick={onCloseMobile}>
            <span className="pw-brand-mark" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
                <polygon points="12 2 21 8.5 18 20 6 20 3 8.5 12 2" />
                <polyline points="7 13 10 13 12 9 14 16 16 13 18 13" />
              </svg>
            </span>
            <span className="pw-brand-name">PULSEWATCH</span>
          </NavLink>

          <button
            type="button"
            className="pw-icon-btn pw-desktop-only"
            style={{ width: 28, height: 28 }}
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              {collapsed ? <path d="m9 18 6-6-6-6" /> : <path d="m15 18-6-6 6-6" />}
            </svg>
          </button>

          <button
            type="button"
            className="pw-icon-btn pw-mobile-only"
            style={{ width: 28, height: 28 }}
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            title="Close navigation menu"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <nav className="pw-sidebar-scroll" aria-label="Workspace sections">
          {NAV_SECTIONS.map((section) => (
            <div key={section.label}>
              <div className="pw-nav-group-label">{section.label}</div>
              <ul className="pw-nav-list">
                {section.items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      className="pw-nav-link"
                      title={collapsed ? item.label : undefined}
                      onClick={onCloseMobile}
                    >
                      <span className="pw-nav-icon">
                        <NavIcon name={item.icon} />
                      </span>
                      <span className="pw-nav-text">{item.label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="pw-sidebar-footer">
          <span className="pw-sidebar-footer-text">Facet Edition · MVP</span>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: 'var(--pw-green)',
              display: 'inline-block',
              flexShrink: 0,
            }}
            title="Monitoring engine active"
          />
        </div>
      </aside>
    </>
  );
}
