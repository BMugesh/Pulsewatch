import React, { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { FacetShardCanvas } from '../components/visuals/FacetShardCanvas.jsx';
import { useAuth } from '../hooks/useAuth.js';

export function LoginPage() {
  const { isAuthenticated, isBootstrapping, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from?.pathname || '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  if (!isBootstrapping && isAuthenticated) {
    return <Navigate to={from} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login({ email: email.trim(), password });
      navigate(from, { replace: true });
    } catch (err) {
      if (err?.status === 423) {
        setError('Account temporarily locked due to repeated failed attempts. Try again later.');
      } else if (err?.status === 429) {
        setError('Too many login attempts. Please wait before retrying.');
      } else {
        setError(err?.message || 'Sign in failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pw-login-shell">
      <section className="pw-login-hero" aria-label="PulseWatch platform overview">
        <FacetShardCanvas />

        <div className="pw-login-hero-content">
          <div className="pw-actions-row" style={{ marginBottom: 14 }}>
            <span className="pw-brand-mark" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
                <polygon points="12 2 21 8.5 18 20 6 20 3 8.5 12 2" />
                <polyline points="7 13 10 13 12 9 14 16 16 13 18 13" />
              </svg>
            </span>
            <span style={{ fontWeight: 700, letterSpacing: '0.06em', fontSize: 13 }}>
              PULSEWATCH
            </span>
          </div>
          <h1 className="pw-page-title" style={{ fontSize: 34, lineHeight: 1.15 }}>
            Real-Time API Endpoint Reliability.
          </h1>
          <p className="pw-page-subtitle" style={{ marginTop: 12, maxWidth: 420 }}>
            Continuous fixed-slot availability checks, SSRF-hardened egress probes, deterministic
            incident detection, and live Socket.IO telemetry.
          </p>
        </div>

        <div className="pw-login-hero-content" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span className="pw-badge pw-badge-up">● Fixed-Slot Engine</span>
          <span className="pw-badge pw-badge-unknown">◆ SSRF-Pinned Probes</span>
          <span className="pw-badge pw-badge-info">↻ Live Telemetry</span>
        </div>
      </section>

      <main className="pw-login-panel" aria-labelledby="pw-login-heading">
        <div className="pw-login-card">
          <h2 id="pw-login-heading" className="pw-section-title" style={{ fontSize: 22 }}>
            Administrator Sign In
          </h2>
          <p className="pw-help" style={{ marginTop: 6, marginBottom: 20 }}>
            Enter your PulseWatch administrator credentials to access the monitoring console.
          </p>

          {error ? <InlineAlert variant="error">{error}</InlineAlert> : null}

          <form className="pw-form" onSubmit={handleSubmit}>
            <div className="pw-field">
              <label htmlFor="pw-login-email" className="pw-label">
                Email
              </label>
              <input
                id="pw-login-email"
                type="email"
                className="pw-input"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <div className="pw-field">
              <label htmlFor="pw-login-password" className="pw-label">
                Password
              </label>
              <input
                id="pw-login-password"
                type="password"
                className="pw-input"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            <button type="submit" className="pw-btn pw-btn-primary" disabled={submitting}>
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
