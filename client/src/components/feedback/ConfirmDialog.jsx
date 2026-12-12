import React, { useEffect, useRef } from 'react';

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
}) {
  const cancelBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement;
      cancelBtnRef.current?.focus();
    } else if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div className="pw-modal-backdrop" role="presentation" onClick={() => !busy && onCancel()}>
      <div
        className="pw-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pw-confirm-title"
        aria-describedby="pw-confirm-desc"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="pw-confirm-title" className="pw-card-title" style={{ fontSize: 17 }}>
          {title}
        </h2>
        <p id="pw-confirm-desc" style={{ marginTop: 8, color: 'var(--pw-text-muted)' }}>
          {message}
        </p>
        <div className="pw-actions-row" style={{ marginTop: 18, justifyContent: 'flex-end' }}>
          <button
            ref={cancelBtnRef}
            type="button"
            className="pw-btn"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`pw-btn ${destructive ? 'pw-btn-danger' : 'pw-btn-primary'}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
