import React, { useEffect, useRef } from 'react';
import { ENABLED_METHODS } from '../../utils/validation.js';
import { InlineAlert } from '../feedback/InlineAlert.jsx';

export function MonitorForm({
  mode = 'create',
  values,
  fieldErrors,
  formError = null,
  submitting = false,
  onFieldChange,
  onSubmit,
  onCancel,
}) {
  const errorSummaryRef = useRef(null);

  useEffect(() => {
    if (formError) {
      errorSummaryRef.current?.focus();
    }
  }, [formError]);

  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit();
  };

  return (
    <form className="pw-form" onSubmit={handleSubmit} noValidate>
      {formError ? (
        <div ref={errorSummaryRef} tabIndex={-1}>
          <InlineAlert variant="error" title="Could not save monitor">
            {formError}
          </InlineAlert>
        </div>
      ) : null}

      {mode === 'edit' ? (
        <InlineAlert variant="info">
          Changes to URL, method, timeout, expected status, or active state abort any in-flight
          check and take effect on the next scheduled check.
        </InlineAlert>
      ) : null}

      <div className="pw-field">
        <label htmlFor="pw-name" className="pw-label">
          Monitor Name
        </label>
        <input
          id="pw-name"
          name="name"
          type="text"
          className="pw-input"
          value={values.name}
          onChange={(e) => onFieldChange('name', e.target.value)}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? 'pw-name-error' : 'pw-name-help'}
          maxLength={120}
          required
        />
        <span id="pw-name-help" className="pw-help">
          1 to 120 characters.
        </span>
        {fieldErrors.name ? (
          <span id="pw-name-error" className="pw-field-error">
            {fieldErrors.name}
          </span>
        ) : null}
      </div>

      <div className="pw-field">
        <label htmlFor="pw-url" className="pw-label">
          Endpoint URL
        </label>
        <input
          id="pw-url"
          name="url"
          type="url"
          className="pw-input pw-mono"
          placeholder="https://api.example.com/health"
          value={values.url}
          onChange={(e) => onFieldChange('url', e.target.value)}
          aria-invalid={Boolean(fieldErrors.url)}
          aria-describedby={fieldErrors.url ? 'pw-url-error' : 'pw-url-help'}
          required
        />
        <span id="pw-url-help" className="pw-help">
          Public http:// or https:// endpoint only. Private, loopback, and metadata targets are blocked.
        </span>
        {fieldErrors.url ? (
          <span id="pw-url-error" className="pw-field-error">
            {fieldErrors.url}
          </span>
        ) : null}
      </div>

      <div className="pw-field">
        <label htmlFor="pw-method" className="pw-label">
          HTTP Method
        </label>
        <select
          id="pw-method"
          name="method"
          className="pw-select"
          value={values.method}
          onChange={(e) => onFieldChange('method', e.target.value)}
          aria-invalid={Boolean(fieldErrors.method)}
          aria-describedby={fieldErrors.method ? 'pw-method-error' : 'pw-method-help'}
        >
          {ENABLED_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <span id="pw-method-help" className="pw-help">
          GET and HEAD non-mutating probes are enabled in MVP.
        </span>
        {fieldErrors.method ? (
          <span id="pw-method-error" className="pw-field-error">
            {fieldErrors.method}
          </span>
        ) : null}
      </div>

      <div className="pw-field">
        <label htmlFor="pw-interval" className="pw-label">
          Monitoring Interval (seconds)
        </label>
        <input
          id="pw-interval"
          name="interval"
          type="number"
          min={10}
          max={86400}
          className="pw-input"
          value={values.interval}
          onChange={(e) => onFieldChange('interval', e.target.value)}
          aria-invalid={Boolean(fieldErrors.interval)}
          aria-describedby={fieldErrors.interval ? 'pw-interval-error' : 'pw-interval-help'}
          required
        />
        <span id="pw-interval-help" className="pw-help">
          Integer from 10 seconds to 86400 seconds (24 hours).
        </span>
        {fieldErrors.interval ? (
          <span id="pw-interval-error" className="pw-field-error">
            {fieldErrors.interval}
          </span>
        ) : null}
      </div>

      <div className="pw-field">
        <label htmlFor="pw-timeout" className="pw-label">
          Request Timeout (ms)
        </label>
        <input
          id="pw-timeout"
          name="timeout"
          type="number"
          min={100}
          max={300000}
          className="pw-input"
          value={values.timeout}
          onChange={(e) => onFieldChange('timeout', e.target.value)}
          aria-invalid={Boolean(fieldErrors.timeout)}
          aria-describedby={fieldErrors.timeout ? 'pw-timeout-error' : 'pw-timeout-help'}
          required
        />
        <span id="pw-timeout-help" className="pw-help">
          Integer from 100 ms to 300000 ms, and must be less than interval × 1000.
        </span>
        {fieldErrors.timeout ? (
          <span id="pw-timeout-error" className="pw-field-error">
            {fieldErrors.timeout}
          </span>
        ) : null}
      </div>

      <div className="pw-field">
        <label htmlFor="pw-expectedStatus" className="pw-label">
          Expected HTTP Status Code
        </label>
        <input
          id="pw-expectedStatus"
          name="expectedStatus"
          type="number"
          min={100}
          max={599}
          className="pw-input"
          value={values.expectedStatus}
          onChange={(e) => onFieldChange('expectedStatus', e.target.value)}
          aria-invalid={Boolean(fieldErrors.expectedStatus)}
          aria-describedby={
            fieldErrors.expectedStatus ? 'pw-expectedStatus-error' : 'pw-expectedStatus-help'
          }
          required
        />
        <span id="pw-expectedStatus-help" className="pw-help">
          Integer 100 to 599. Checks succeed only when final status matches exactly.
        </span>
        {fieldErrors.expectedStatus ? (
          <span id="pw-expectedStatus-error" className="pw-field-error">
            {fieldErrors.expectedStatus}
          </span>
        ) : null}
      </div>

      <div className="pw-field">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={Boolean(values.isActive)}
            onChange={(e) => onFieldChange('isActive', e.target.checked)}
          />
          <span>Monitoring enabled (active)</span>
        </label>
      </div>

      <div className="pw-actions-row">
        <button type="submit" className="pw-btn pw-btn-primary" disabled={submitting}>
          {submitting ? 'Saving...' : mode === 'edit' ? 'Save Changes' : 'Create Monitor'}
        </button>
        <button type="button" className="pw-btn" disabled={submitting} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
