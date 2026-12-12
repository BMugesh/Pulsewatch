import React, { createContext, useCallback, useContext, useState } from 'react';

const ToastContext = createContext(null);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback(
    ({ title, message = '', variant = 'info', durationMs = 4200 }) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, message, variant }]);
      if (durationMs > 0) {
        setTimeout(() => dismissToast(id), durationMs);
      }
      return id;
    },
    [dismissToast]
  );

  return (
    <ToastContext.Provider value={{ addToast, dismissToast }}>
      {children}
      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      addToast: () => {},
      dismissToast: () => {},
    };
  }
  return ctx;
}

export function ToastRegion({ toasts, onDismiss }) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div className="pw-toast-region" aria-live="polite" aria-label="Notifications">
      {toasts.map((t) => {
        const borderColor =
          t.variant === 'error'
            ? 'var(--pw-red-border)'
            : t.variant === 'success'
              ? 'var(--pw-green-border)'
              : 'var(--pw-lavender-border)';
        return (
          <div key={t.id} className="pw-toast" style={{ borderColor }}>
            <div>
              <div style={{ fontWeight: 600 }}>{t.title}</div>
              {t.message ? <div className="pw-help">{t.message}</div> : null}
            </div>
            <button
              type="button"
              className="pw-icon-btn"
              style={{ width: 24, height: 24, fontSize: 11 }}
              aria-label="Dismiss notification"
              onClick={() => onDismiss(t.id)}
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
}
