import React, { useEffect, useRef } from 'react';

export function Modal({ open, title, subtitle = null, onClose, children }) {
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement;
      closeBtnRef.current?.focus();
    } else if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="pw-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="pw-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pw-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pw-card-header" style={{ marginBottom: 16 }}>
          <div>
            <h2 id="pw-modal-title" className="pw-section-title">
              {title}
            </h2>
            {subtitle ? <div className="pw-help">{subtitle}</div> : null}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="pw-icon-btn"
            aria-label="Close modal"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
