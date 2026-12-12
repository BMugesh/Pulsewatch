import { env } from '../config/env.js';

let socketInstance = null;
let connectingPromise = null;

export async function connectRealtime() {
  if (socketInstance) {
    if (!socketInstance.connected) {
      socketInstance.connect();
    }
    return socketInstance;
  }

  if (!connectingPromise) {
    connectingPromise = import('socket.io-client')
      .then(({ io }) => {
        if (!socketInstance) {
          socketInstance = io(env.socketUrl || undefined, {
            withCredentials: true,
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 30000,
            randomizationFactor: 0.5,
          });
        }
        return socketInstance;
      })
      .finally(() => {
        connectingPromise = null;
      });
  }

  return connectingPromise;
}

export function getRealtimeSocket() {
  return socketInstance;
}

export function disconnectRealtime() {
  if (socketInstance) {
    socketInstance.removeAllListeners();
    socketInstance.disconnect();
    socketInstance = null;
  }
}
