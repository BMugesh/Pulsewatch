import { useCallback, useEffect, useState } from 'react';
import { CLIENT_MONITOR_DEFAULTS, validateMonitorFormValues } from '../utils/validation.js';

export function useMonitorForm(initialValues = null) {
  const [values, setValues] = useState(() => ({
    ...CLIENT_MONITOR_DEFAULTS,
    ...(initialValues || {}),
  }));
  const [fieldErrors, setFieldErrors] = useState({});
  const [touched, setTouched] = useState({});

  const resetForm = useCallback((nextInitial = null) => {
    setValues({
      ...CLIENT_MONITOR_DEFAULTS,
      ...(nextInitial || {}),
    });
    setFieldErrors({});
    setTouched({});
  }, []);

  useEffect(() => {
    if (initialValues) {
      resetForm(initialValues);
    }
  }, [initialValues, resetForm]);

  const setField = useCallback((field, value) => {
    setValues((prev) => {
      const next = { ...prev, [field]: value };
      // Live cross-field validation feedback for interval/timeout
      if (field === 'interval' || field === 'timeout') {
        const nextErrors = validateMonitorFormValues(next);
        setFieldErrors((curr) => ({
          ...curr,
          interval: nextErrors.interval,
          timeout: nextErrors.timeout,
        }));
      } else {
        setFieldErrors((curr) => ({ ...curr, [field]: undefined }));
      }
      return next;
    });
    setTouched((prev) => ({ ...prev, [field]: true }));
  }, []);

  const validateAll = useCallback(() => {
    const errors = validateMonitorFormValues(values);
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }, [values]);

  const applyServerDetails = useCallback((details = []) => {
    const mapped = {};
    for (const item of details) {
      if (item.field && item.message) {
        mapped[item.field] = item.message;
      }
    }
    setFieldErrors((prev) => ({ ...prev, ...mapped }));
    return mapped;
  }, []);

  const buildSubmitPayload = useCallback(
    () => ({
      name: values.name.trim(),
      url: values.url.trim(),
      method: values.method,
      interval: Number(values.interval),
      timeout: Number(values.timeout),
      expectedStatus: Number(values.expectedStatus),
      isActive: Boolean(values.isActive),
    }),
    [values]
  );

  return {
    values,
    fieldErrors,
    touched,
    setField,
    validateAll,
    applyServerDetails,
    buildSubmitPayload,
    resetForm,
  };
}
