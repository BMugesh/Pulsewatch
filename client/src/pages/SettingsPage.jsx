import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useRealtimeStatus } from '../hooks/useRealtimeStatus.js';
import { dashboardApi } from '../services/dashboardApi.js';

export function SettingsPage() {
  const { user, changePassword } = useAuth();
  const { connectionState, liveEnabled, toggleLiveEnabled } = useRealtimeStatus();

  const [healthStatus, setHealthStatus] = useState(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMessage, setPwMessage] = useState(null);
  const [pwError, setPwError] = useState(null);
  const [pwSaving, setPwSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setHealthLoading(true);
    dashboardApi
      .getHealth({ signal: controller.signal })
      .then((res) => {
        setHealthStatus(res);
        setHealthError(null);
      })
      .catch((err) => {
        if (!err?.isAborted && err?.message !== 'Request aborted') {
          setHealthError(err?.message || 'Unable to reach /health');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setHealthLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPwMessage(null);
    setPwError(null);
    if (newPassword.length < 10) {
      setPwError('New password must be at least 10 characters.');
      return;
    }
    setPwSaving(true);
    try {
      await changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPwMessage('Password updated successfully. Other active sessions were signed out.');
    } catch (err) {
      setPwError(err?.message || 'Unable to update password.');
    } finally {
      setPwSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Transport preferences, backend diagnostics, and retention configuration."
        actions={
          <Link to="/profile" className="pw-btn">
            View Profile
          </Link>
        }
      />

      <GlassCard title="Live Update Preferences">
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 500 }}>
          <input
            type="checkbox"
            checked={liveEnabled}
            onChange={(e) => toggleLiveEnabled(e.target.checked)}
          />
          <span>Enable Socket.IO live updates (falls back to 30s REST polling when disabled)</span>
        </label>
        <p className="pw-help" style={{ marginTop: 8, marginBottom: 0 }}>
          Current transport state: <strong style={{ color: '#fff' }}>{connectionState}</strong>
        </p>
      </GlassCard>

      <GlassCard title="Service Diagnostics">
        {healthError ? (
          <InlineAlert variant="error">{healthError}</InlineAlert>
        ) : healthLoading ? (
          <LoadingState label="Checking API health" rows={2} />
        ) : healthStatus ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <div>
              API Readiness: <span className="pw-badge pw-badge-up">{healthStatus.status}</span>
            </div>
            <div>
              Database: <strong style={{ color: '#fff' }}>{healthStatus.db}</strong>
            </div>
            <div>
              Scheduler: <strong style={{ color: '#fff' }}>{healthStatus.scheduler}</strong>
            </div>
            <div className="pw-help">
              Raw PingLog retention: 35 days · Maximum analytics query window: 30 days.
            </div>
          </div>
        ) : (
          <p className="pw-help" style={{ margin: 0 }}>
            Checking service health...
          </p>
        )}
      </GlassCard>

      <GlassCard title={`Account Security (${user?.email})`}>
        {pwMessage ? <InlineAlert variant="success">{pwMessage}</InlineAlert> : null}
        {pwError ? <InlineAlert variant="error">{pwError}</InlineAlert> : null}
        <form className="pw-form" onSubmit={handleChangePassword}>
          <div className="pw-field">
            <label htmlFor="pw-current-password" className="pw-label">
              Current Password
            </label>
            <input
              id="pw-current-password"
              type="password"
              className="pw-input"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div className="pw-field">
            <label htmlFor="pw-new-password" className="pw-label">
              New Password
            </label>
            <input
              id="pw-new-password"
              type="password"
              className="pw-input"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={10}
              required
            />
            <span className="pw-help">Minimum 10 characters.</span>
          </div>
          <div>
            <button type="submit" className="pw-btn pw-btn-primary" disabled={pwSaving}>
              {pwSaving ? 'Updating...' : 'Change Password'}
            </button>
          </div>
        </form>
      </GlassCard>
    </div>
  );
}
