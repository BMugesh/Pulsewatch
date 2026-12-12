import { io } from 'socket.io-client';
import { env } from '../config/env.js';

let socketInstance = null;

export function connectRealtime() {
  if (socketInstance) {
    if (!socketInstance.connected) {
      socketInstance.connect();
    }
    return socketInstance;
  }

  socketInstance = io(env.socketUrl || undefined, {
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30000,
    randomizationFactor: 0.5,
  });

  return socketInstance;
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
