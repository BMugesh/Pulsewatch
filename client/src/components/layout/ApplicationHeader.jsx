import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useActivity } from '../../hooks/useActivity.js';
import { useAuth } from '../../hooks/useAuth.js';
import { useAllMonitors } from '../../hooks/useMonitors.js';
import { useRealtimeStatus } from '../../hooks/useRealtimeStatus.js';
import { formatRelativeTime } from '../../utils/dates.js';
import { ConnectionStatus } from './ConnectionStatus.jsx';

const ROUTE_TITLES = {
  '/': 'Dashboard',
  '/analytics': 'Analytics',
  '/monitors': 'Endpoints',
  '/monitors/new': 'Add Endpoint',
  '/history': 'Monitoring History',
  '/status-pages': 'Status Pages',
  '/incidents': 'Incidents',
  '/alerts': 'Alerts',
  '/activity': 'Activity Logs',
  '/reports': 'Reports',
  '/settings': 'Settings',
  '/profile': 'Profile',
};

function getBreadcrumb(pathname) {
  if (ROUTE_TITLES[pathname]) return ROUTE_TITLES[pathname];
  if (pathname.startsWith('/monitors/') && pathname.endsWith('/edit')) return 'Edit Endpoint';
  if (pathname.startsWith('/monitors/')) return 'Endpoint Details';
  return 'Not Found';
}

export function ApplicationHeader({ onOpenMobileNav }) {
  const { user, logout } = useAuth();
  const { connectionState, lastSyncedAt, refreshAllVisible } = useRealtimeStatus();
  const location = useLocation();
  const navigate = useNavigate();

  const [searchTerm, setSearchTerm] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeSearchIndex, setActiveSearchIndex] = useState(-1);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const notifRef = useRef(null);
  const profileRef = useRef(null);

  useEffect(() => {
    if (!notifOpen && !profileOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
        setProfileOpen(false);
      }
    };
    const onPointerDown = (e) => {
      if (notifOpen && notifRef.current && !notifRef.current.contains(e.target)) {
        setNotifOpen(false);
      }
      if (profileOpen && profileRef.current && !profileRef.current.contains(e.target)) {
        setProfileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [notifOpen, profileOpen]);

  const monitorsQuery = useAllMonitors();
  const activityQuery = useActivity({ limit: 10, status: 'failure' });

  const monitors = useMemo(() => monitorsQuery.data?.data || [], [monitorsQuery.data]);
  const downMonitors = useMemo(
    () => monitors.filter((m) => m.isActive && m.currentStatus === 'down'),
    [monitors]
  );
  const recentFailures = activityQuery.data?.data || [];

  const searchResults = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return [];
    return monitors
      .filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.url.toLowerCase().includes(q) ||
          m.method.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [monitors, searchTerm]);

  const alertBadgeCount = downMonitors.length;

  const selectSearchResult = (monitor) => {
    setSearchTerm('');
    setSearchFocused(false);
    setActiveSearchIndex(-1);
    navigate(`/monitors/${monitor.id}`);
  };

  const handleSearchKeyDown = (e) => {
    if (!searchResults.length) {
      if (e.key === 'Escape') {
        setSearchFocused(false);
        setActiveSearchIndex(-1);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSearchFocused(true);
      setActiveSearchIndex((idx) => (idx + 1) % searchResults.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSearchFocused(true);
      setActiveSearchIndex((idx) => (idx <= 0 ? searchResults.length - 1 : idx - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = searchResults[activeSearchIndex >= 0 ? activeSearchIndex : 0];
      if (chosen) selectSearchResult(chosen);
    } else if (e.key === 'Escape') {
      setSearchFocused(false);
      setActiveSearchIndex(-1);
    }
  };

  const showSearchDropdown = searchFocused && searchTerm.trim().length > 0;

  return (
    <header className="pw-header">
      <div className="pw-header-left">
        <button
          type="button"
          className="pw-icon-btn pw-mobile-only"
          onClick={onOpenMobileNav}
          aria-label="Open navigation menu"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 6h18M3 12h18M3 18h18" />
          </svg>
        </button>

        <nav className="pw-breadcrumb" aria-label="Breadcrumb">
          <Link to="/" style={{ color: 'var(--pw-text-muted)' }}>
            PulseWatch
          </Link>
          <span aria-hidden="true">/</span>
          <span className="pw-breadcrumb-current">{getBreadcrumb(location.pathname)}</span>
        </nav>
      </div>

      <div className="pw-header-right">
        <div
          className="pw-global-search-wrap"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              setSearchFocused(false);
              setActiveSearchIndex(-1);
            }
          }}
        >
          <input
            type="search"
            role="combobox"
            aria-expanded={showSearchDropdown}
            aria-controls="pw-global-search-listbox"
            aria-autocomplete="list"
            aria-activedescendant={
              showSearchDropdown && activeSearchIndex >= 0 && searchResults[activeSearchIndex]
                ? `pw-search-opt-${searchResults[activeSearchIndex].id}`
                : undefined
            }
            className="pw-input"
            style={{ width: '100%', padding: '6px 10px', fontSize: 12.5 }}
            placeholder="Jump to endpoint..."
            aria-label="Global endpoint search"
            value={searchTerm}
            onFocus={() => setSearchFocused(true)}
            onKeyDown={handleSearchKeyDown}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setSearchFocused(true);
              setActiveSearchIndex(-1);
            }}
          />
          {showSearchDropdown ? (
            <div
              id="pw-global-search-listbox"
              className="pw-search-dropdown"
              role="listbox"
              aria-label="Matching endpoints"
            >
              {searchResults.length === 0 ? (
                <div className="pw-help" style={{ padding: '6px 8px' }}>
                  No endpoints match "{searchTerm}"
                </div>
              ) : (
                searchResults.map((m, idx) => (
                  <button
                    id={`pw-search-opt-${m.id}`}
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={idx === activeSearchIndex}
                    className="pw-nav-link"
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      background: idx === activeSearchIndex ? 'var(--pw-surface-hover)' : 'transparent',
                      color: idx === activeSearchIndex ? '#ffffff' : undefined,
                    }}
                    onMouseEnter={() => setActiveSearchIndex(idx)}
                    onClick={() => selectSearchResult(m)}
                  >
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {m.name}
                    </span>
                    <span className="pw-help">{m.method}</span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>

        <ConnectionStatus state={connectionState} lastSyncedAt={lastSyncedAt} />

        <button
          type="button"
          className="pw-icon-btn"
          onClick={refreshAllVisible}
          title="Refresh data"
          aria-label="Refresh data"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>

        {/* Notification Center */}
        <div ref={notifRef} style={{ position: 'relative' }}>
          <button
            type="button"
            className="pw-icon-btn"
            aria-label="Notifications"
            aria-expanded={notifOpen}
            onClick={() => {
              setNotifOpen((v) => !v);
              setProfileOpen(false);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
            {alertBadgeCount > 0 ? (
              <span
                style={{
                  position: 'absolute',
                  top: 3,
                  right: 3,
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--pw-red)',
                }}
              />
            ) : null}
          </button>

          {notifOpen ? (
            <div className="pw-popover" role="dialog" aria-label="Notification center">
              <div className="pw-card-header" style={{ marginBottom: 8 }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>Reliability Alerts</span>
                <Link
                  to="/incidents"
                  className="pw-help"
                  onClick={() => setNotifOpen(false)}
                >
                  Incidents
                </Link>
              </div>
              {downMonitors.length === 0 && recentFailures.length === 0 ? (
                <p className="pw-help" style={{ margin: 0 }}>
                  All monitored endpoints are currently healthy with no recent failures.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {downMonitors.map((m) => (
                    <Link
                      key={m.id}
                      to={`/monitors/${m.id}`}
                      onClick={() => setNotifOpen(false)}
                      style={{
                        padding: 8,
                        borderRadius: 'var(--pw-radius-sm)',
                        background: 'var(--pw-red-bg)',
                        border: '1px solid var(--pw-red-border)',
                        color: 'var(--pw-text)',
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{m.name} is DOWN</div>
                      <div className="pw-help">
                        {m.consecutiveFailures} consecutive failures ·{' '}
                        {formatRelativeTime(m.lastCheckedAt)}
                      </div>
                    </Link>
                  ))}
                  {recentFailures.slice(0, 3).map((f) => (
                    <Link
                      key={f.pingLogId}
                      to={`/monitors/${f.monitorId}`}
                      onClick={() => setNotifOpen(false)}
                      style={{
                        padding: 6,
                        borderRadius: 'var(--pw-radius-sm)',
                        background: 'var(--pw-surface-subtle)',
                        color: 'var(--pw-text)',
                      }}
                    >
                      <div style={{ fontSize: 12 }}>
                        {f.monitorName}: {f.errorType || 'failure'}
                      </div>
                      <div className="pw-help">{formatRelativeTime(f.checkedAt)}</div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>

        {/* Profile Dropdown */}
        {user ? (
          <div ref={profileRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="pw-btn pw-btn-sm"
              aria-expanded={profileOpen}
              onClick={() => {
                setProfileOpen((v) => !v);
                setNotifOpen(false);
              }}
            >
              <span
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: '50%',
                  background: 'var(--pw-lavender-bg)',
                  border: '1px solid var(--pw-lavender-border)',
                  color: 'var(--pw-lavender)',
                  fontSize: 11,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {user.email?.[0]?.toUpperCase() || 'A'}
              </span>
              <span className="pw-desktop-only pw-user-email" title={user.email}>
                {user.email}
              </span>
            </button>

            {profileOpen ? (
              <div className="pw-popover" style={{ minWidth: 210 }} role="menu">
                <div style={{ padding: '4px 8px 8px', borderBottom: '1px solid var(--pw-border)' }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5 }}>{user.email}</div>
                  <div className="pw-help">Role: {user.role}</div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                  <Link
                    to="/profile"
                    className="pw-nav-link"
                    onClick={() => setProfileOpen(false)}
                  >
                    Profile
                  </Link>
                  <Link
                    to="/settings"
                    className="pw-nav-link"
                    onClick={() => setProfileOpen(false)}
                  >
                    Settings
                  </Link>
                  <button
                    type="button"
                    className="pw-nav-link"
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      background: 'transparent',
                      color: 'var(--pw-down-text)',
                      cursor: 'pointer',
                    }}
                    onClick={() => {
                      setProfileOpen(false);
                      logout();
                    }}
                  >
                    Sign out
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </header>
  );
}
