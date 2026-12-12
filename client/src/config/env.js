export const env = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, ''),
  socketUrl: (import.meta.env.VITE_SOCKET_URL || '').replace(/\/+$/, ''),
};
