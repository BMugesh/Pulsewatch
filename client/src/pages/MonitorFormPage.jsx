import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ErrorState } from '../components/feedback/ErrorState.jsx';
import { InlineAlert } from '../components/feedback/InlineAlert.jsx';
import { LoadingState } from '../components/feedback/LoadingState.jsx';
import { PageHeader } from '../components/layout/PageHeader.jsx';
import { MonitorForm } from '../components/monitors/MonitorForm.jsx';
import { GlassCard } from '../components/ui/GlassCard.jsx';
import { useMonitorForm } from '../hooks/useMonitorForm.js';
import {
  useCreateMonitor,
  useMonitorDetail,
  useUpdateMonitor,
} from '../hooks/useMonitors.js';

export function MonitorFormPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();

  const detailQuery = useMonitorDetail(id);
  const createMutation = useCreateMonitor();
  const updateMutation = useUpdateMonitor(id);

  const [formError, setFormError] = useState(null);
  const [conflictStale, setConflictStale] = useState(false);

  const initialValues = useMemo(() => {
    if (!isEdit || !detailQuery.data) return null;
    const m = detailQuery.data;
    return {
      name: m.name,
      url: m.url,
      method: m.method,
      interval: m.interval,
      timeout: m.timeout,
      expectedStatus: m.expectedStatus,
      isActive: m.isActive,
    };
  }, [isEdit, detailQuery.data]);

  const {
    values,
    fieldErrors,
    setField,
    validateAll,
    applyServerDetails,
    buildSubmitPayload,
  } = useMonitorForm(initialValues);

  if (isEdit && detailQuery.isLoading) {
    return (
      <GlassCard>
        <LoadingState label="Loading monitor configuration" rows={6} />
      </GlassCard>
    );
  }

  if (isEdit && detailQuery.error) {
    return (
      <ErrorState
        title={detailQuery.error.status === 404 ? 'Monitor not found' : 'Unable to load monitor'}
        message={detailQuery.error.message}
        onRetry={detailQuery.error.status === 404 ? null : () => detailQuery.refetch()}
      />
    );
  }

  const handleSubmit = async () => {
    setFormError(null);
    setConflictStale(false);
    if (!validateAll()) {
      setFormError('Please correct the highlighted fields.');
      return;
    }

    const payload = buildSubmitPayload();
    try {
      if (isEdit) {
        const updated = await updateMutation.mutateAsync({
          configVersion: detailQuery.data.configVersion,
          payload,
        });
        navigate(`/monitors/${updated.id}`, { replace: true });
      } else {
        const created = await createMutation.mutateAsync(payload);
        navigate(`/monitors/${created.id}`, { replace: true });
      }
    } catch (err) {
      if (err?.status === 400 && Array.isArray(err.details) && err.details.length > 0) {
        applyServerDetails(err.details);
        setFormError(err.message || 'Validation failed.');
      } else if (err?.status === 412) {
        setConflictStale(true);
        setFormError(
          'This monitor was modified in another session. Reload the latest configuration before saving.'
        );
      } else if (err?.status === 409) {
        setFormError('A monitor with this normalized URL and HTTP method already exists.');
      } else {
        setFormError(err?.message || 'Unable to save monitor.');
      }
    }
  };

  return (
    <div>
      <PageHeader
        title={isEdit ? 'Edit Monitor' : 'Add Monitor'}
        subtitle="Configure target URL, HTTP method, monitoring schedule, and expected status."
        actions={
          <Link to={isEdit ? `/monitors/${id}` : '/monitors'} className="pw-btn">
            Back
          </Link>
        }
      />

      {conflictStale ? (
        <InlineAlert variant="warn" title="Concurrent edit detected">
          <div>
            The stored configuration changed since you opened this form.{' '}
            <button
              type="button"
              className="pw-btn pw-btn-sm"
              onClick={() => {
                setConflictStale(false);
                setFormError(null);
                detailQuery.refetch();
              }}
            >
              Reload latest configuration
            </button>
          </div>
        </InlineAlert>
      ) : null}

      <GlassCard>
        <MonitorForm
          mode={isEdit ? 'edit' : 'create'}
          values={values}
          fieldErrors={fieldErrors}
          formError={formError}
          submitting={createMutation.isPending || updateMutation.isPending}
          onFieldChange={setField}
          onSubmit={handleSubmit}
          onCancel={() => navigate(isEdit ? `/monitors/${id}` : '/monitors')}
        />
      </GlassCard>
    </div>
  );
}
