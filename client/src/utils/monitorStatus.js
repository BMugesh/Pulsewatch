export function getDisplayStatus(monitor) {
  if (!monitor) return 'unknown';
  if (monitor.isActive === false) return 'paused';
  return monitor.currentStatus || 'unknown';
}

export const STATUS_LABELS = {
  up: 'Up',
  down: 'Down',
  paused: 'Paused',
  unknown: 'Unknown',
};

export const STATUS_SYMBOLS = {
  up: '●',
  down: '▲',
  paused: '❚❚',
  unknown: '○',
};

export function isSafeHttpUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
