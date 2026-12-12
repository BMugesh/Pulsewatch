import React, { useEffect, useMemo, useState } from 'react';
import { useMonitorForm } from '../../hooks/useMonitorForm.js';
import { useCreateMonitor, useUpdateMonitor } from '../../hooks/useMonitors.js';
import { InlineAlert } from '../feedback/InlineAlert.jsx';
import { Modal } from '../ui/Modal.jsx';
import { useToast } from '../ui/ToastRegion.jsx';
import { MonitorForm } from './MonitorForm.jsx';

export function EndpointFormModal({ open, monitor = null, onClose, onSaved = null }) {
  const isEdit = Boolean(monitor);
  const createMutation = useCreateMonitor();
  const updateMutation = useUpdateMonitor(monitor?.id);
  const { addToast } = useToast();

  const [formError, setFormError] = useState(null);
  const [conflictStale, setConflictStale] = useState(false);

  const initialValues = useMemo(() => {
    if (!monitor) return null;
    return {
      name: monitor.name,
      url: monitor.url,
      method: monitor.method,
      interval: monitor.interval,
      timeout: monitor.timeout,
      expectedStatus: monitor.expectedStatus,
      isActive: monitor.isActive,
    };
  }, [monitor]);

  const {
    values,
    fieldErrors,
    setField,
    validateAll,
    applyServerDetails,
    buildSubmitPayload,
    resetForm,
  } = useMonitorForm(initialValues);

  useEffect(() => {
    if (open) {
      setFormError(null);
      setConflictStale(false);
      resetForm(initialValues);
    }
  }, [open, initialValues, resetForm]);

  const handleSubmit = async () => {
    setFormError(null);
    setConflictStale(false);
    if (!validateAll()) {
      setFormError('Please correct the highlighted fields.');
      return;
    }

    const payload = buildSubmitPayload();
    try {
      let saved;
      if (isEdit) {
        saved = await updateMutation.mutateAsync({
          configVersion: monitor.configVersion,
          payload,
        });
        addToast({
          title: 'Endpoint updated',
          message: `${saved.name} saved (v${saved.configVersion}).`,
          variant: 'success',
        });
      } else {
        saved = await createMutation.mutateAsync(payload);
        addToast({
          title: 'Endpoint registered',
          message: `${saved.name} added to monitoring schedule.`,
          variant: 'success',
        });
      }
      onSaved?.(saved);
      onClose();
    } catch (err) {
      if (err?.status === 400 && Array.isArray(err.details) && err.details.length > 0) {
        applyServerDetails(err.details);
        setFormError(err.message || 'Validation failed.');
      } else if (err?.status === 412) {
        setConflictStale(true);
        setFormError('This endpoint was modified concurrently. Close and reopen to reload.');
      } else if (err?.status === 409) {
        setFormError('An endpoint with this normalized URL and HTTP method already exists.');
      } else {
        setFormError(err?.message || 'Unable to save endpoint.');
      }
    }
  };

  return (
    <Modal
      open={open}
      title={isEdit ? `Edit Endpoint — ${monitor.name}` : 'Add API Endpoint'}
      subtitle="Configure automated availability and response-time health checks."
      onClose={onClose}
    >
      {conflictStale ? (
        <InlineAlert variant="warn" title="Concurrent edit detected">
          Another session updated this endpoint. Close this dialog and refresh to load the latest
          configuration.
        </InlineAlert>
      ) : null}

      <MonitorForm
        mode={isEdit ? 'edit' : 'create'}
        values={values}
        fieldErrors={fieldErrors}
        formError={formError}
        submitting={createMutation.isPending || updateMutation.isPending}
        onFieldChange={setField}
        onSubmit={handleSubmit}
        onCancel={onClose}
      />
    </Modal>
  );
}
