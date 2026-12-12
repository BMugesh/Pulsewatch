import React from 'react';

export function ScreenReaderStatus({ message }) {
  return (
    <div className="pw-sr-only" aria-live="polite" aria-atomic="true">
      {message || ''}
    </div>
  );
}
