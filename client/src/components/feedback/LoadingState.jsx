import React from 'react';

export function LoadingState({ label = 'Loading...', rows = 3 }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <span className="pw-sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="pw-skeleton"
          style={{ height: 20, marginBottom: i < rows - 1 ? 10 : 0, width: `${94 - i * 8}%` }}
        />
      ))}
    </div>
  );
}

export const LoadingSkeleton = LoadingState;
