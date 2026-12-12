import React, { useState } from 'react';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useToast } from '../components/ui/ToastRegion.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { formatUtcOrLocalTimestamp } from '../utils/dates.js';

export function ProfilePage() {
  const { user, changePassword, logout } = useAuth();
  const { addToast } = useToast();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMessage, setPwMessage] = useState(null);
  const [pwError, setPwError] = useState(null);
  const [pwSaving, setPwSaving] = useState(false);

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
      addToast({ title: 'Password updated', variant: 'success' });
    } catch (err) {
      setPwError(err?.message || 'Unable to update password.');
    } finally {
      setPwSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Profile"
        subtitle="Authenticated administrator identity and credential management."
        actions={
          <button type="button" className="pw-btn pw-btn-danger" onClick={logout}>
            Sign out
          </button>
        }
      />

      <div className="pw-two-col">
        <GlassCard title="Account Identity" style={{ marginBottom: 0 }}>
          <div style={{ display: 'grid', gap: 12 }}>
            <div>
              <div className="pw-help">Email Address</div>
              <div style={{ fontWeight: 600 }}>{user?.email}</div>
            </div>
            <div>
              <div className="pw-help">Role</div>
              <div>
                <span className="pw-badge pw-badge-unknown">{user?.role || 'admin'}</span>
              </div>
            </div>
            <div>
              <div className="pw-help">Owner ID</div>
              <div className="pw-mono">{user?.id}</div>
            </div>
            <div>
              <div className="pw-help">Account Created</div>
              <div>{user?.createdAt ? formatUtcOrLocalTimestamp(user.createdAt) : '—'}</div>
            </div>
          </div>
        </GlassCard>

        <GlassCard title="Change Password" style={{ marginBottom: 0 }}>
          {pwMessage ? <InlineAlert variant="success">{pwMessage}</InlineAlert> : null}
          {pwError ? <InlineAlert variant="error">{pwError}</InlineAlert> : null}
          <form className="pw-form" onSubmit={handleChangePassword}>
            <div className="pw-field">
              <label htmlFor="pw-profile-current-pw" className="pw-label">
                Current Password
              </label>
              <input
                id="pw-profile-current-pw"
                type="password"
                className="pw-input"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </div>
            <div className="pw-field">
              <label htmlFor="pw-profile-new-pw" className="pw-label">
                New Password
              </label>
              <input
                id="pw-profile-new-pw"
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
                {pwSaving ? 'Updating...' : 'Update Password'}
              </button>
            </div>
          </form>
        </GlassCard>
      </div>
    </div>
  );
}
