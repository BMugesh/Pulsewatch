import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { connectRealtime, disconnectRealtime } from '../services/realtime.js';
import { useAuth } from './useAuth.js';

const RealtimeContext = createContext(null);

const POLLING_FALLBACK_MS = 30000;

export function RealtimeProvider({ children }) {
  const queryClient = useQueryClient();
  const { isAuthenticated, ownerId } = useAuth();

  const [liveEnabled, setLiveEnabled] = useState(() => {
    try {
      return localStorage.getItem('pw_live_enabled') !== 'false';
    } catch {
      return true;
    }
  });
  const [connectionState, setConnectionState] = useState('offline'); // live | reconnecting | polling | offline
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');
  const [staleHistoryMonitors, setStaleHistoryMonitors] = useState(() => new Set());

  const lastSeenRef = useRef(new Map()); // monitorId -> { pingLogId, checkedAtMs }
  const wasDisconnectedRef = useRef(false);

  const toggleLiveEnabled = useCallback((enabled) => {
    setLiveEnabled(enabled);
    try {
      localStorage.setItem('pw_live_enabled', String(enabled));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const clearHistoryStale = useCallback((monitorId) => {
    setStaleHistoryMonitors((prev) => {
      if (!prev.has(monitorId)) return prev;
      const next = new Set(prev);
      next.delete(monitorId);
      return next;
    });
  }, []);

  const refreshAllVisible = useCallback(() => {
    if (!ownerId) return;
    queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
    queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
    queryClient.invalidateQueries({ queryKey: ['activity', ownerId] });
    queryClient.invalidateQueries({ queryKey: ['monitors', ownerId] });
    queryClient.invalidateQueries({ queryKey: ['monitor', ownerId] });
    setLastSyncedAt(new Date().toISOString());
  }, [ownerId, queryClient]);

  useEffect(() => {
    if (!isAuthenticated || !ownerId) {
      disconnectRealtime();
      setConnectionState('offline');
      lastSeenRef.current.clear();
      return;
    }

    if (!liveEnabled) {
      disconnectRealtime();
      setConnectionState('polling');
      return;
    }

    setConnectionState('reconnecting');
    const socket = connectRealtime();

    const handleConnect = () => {
      setConnectionState('live');
      setLastSyncedAt(new Date().toISOString());
      setStatusAnnouncement('Live monitoring connection established.');
      if (wasDisconnectedRef.current) {
        wasDisconnectedRef.current = false;
        refreshAllVisible();
      }
    };

    const handleDisconnect = () => {
      wasDisconnectedRef.current = true;
      setConnectionState(navigator.onLine ? 'polling' : 'offline');
      setStatusAnnouncement('Live connection lost; using polling fallback.');
    };

    const handleConnectError = () => {
      wasDisconnectedRef.current = true;
      setConnectionState(navigator.onLine ? 'polling' : 'offline');
    };

    const handleMonitorStatus = (event) => {
      if (!event || !event.monitorId || !event.pingLogId) return;

      const eventCheckedMs = Date.parse(event.checkedAt);
      const prevSeen = lastSeenRef.current.get(event.monitorId);

      // Dedupe by pingLogId (ObjectId lexical/chronological ordering) and checkedAt
      if (prevSeen) {
        if (event.pingLogId <= prevSeen.pingLogId) {
          return;
        }
        if (eventCheckedMs < prevSeen.checkedAtMs) {
          return;
        }
        if (eventCheckedMs === prevSeen.checkedAtMs) {
          // Equal-timestamp tie: refetch authoritative detail instead of patching
          queryClient.invalidateQueries({ queryKey: ['monitor', ownerId, event.monitorId] });
          return;
        }
      }

      lastSeenRef.current.set(event.monitorId, {
        pingLogId: event.pingLogId,
        checkedAtMs: eventCheckedMs,
      });

      // Patch detail cache if present (never fabricate partial object)
      queryClient.setQueryData(['monitor', ownerId, event.monitorId], (old) => {
        if (!old) return old;
        if (old.lastCheckedAt && Date.parse(old.lastCheckedAt) > eventCheckedMs) {
          return old;
        }
        return {
          ...old,
          currentStatus: event.currentStatus,
          lastCheckedAt: event.checkedAt,
          lastStatusCode: event.statusCode,
          lastResponseTime: event.responseTime,
          lastErrorMessage: event.errorMessage ?? null,
          consecutiveFailures: event.consecutiveFailures ?? old.consecutiveFailures,
        };
      });

      // Patch matching monitor list pages
      queryClient.setQueriesData({ queryKey: ['monitors', ownerId] }, (oldPage) => {
        if (!oldPage || !Array.isArray(oldPage.data)) return oldPage;
        let touched = false;
        const nextData = oldPage.data.map((m) => {
          if (m.id !== event.monitorId) return m;
          if (m.lastCheckedAt && Date.parse(m.lastCheckedAt) > eventCheckedMs) {
            return m;
          }
          touched = true;
          return {
            ...m,
            currentStatus: event.currentStatus,
            lastCheckedAt: event.checkedAt,
            lastStatusCode: event.statusCode,
            lastResponseTime: event.responseTime,
            lastErrorMessage: event.errorMessage ?? null,
            consecutiveFailures: event.consecutiveFailures ?? m.consecutiveFailures,
          };
        });
        return touched ? { ...oldPage, data: nextData } : oldPage;
      });

      // Mark history stale for this monitor rather than breaking cursor pagination
      setStaleHistoryMonitors((prev) => {
        const next = new Set(prev);
        next.add(event.monitorId);
        return next;
      });

      queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['activity', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['monitorStats', ownerId, event.monitorId] });
      queryClient.invalidateQueries({ queryKey: ['monitorIncidents', ownerId, event.monitorId] });
      setLastSyncedAt(new Date().toISOString());
    };

    const handleLifecycleEvent = () => {
      queryClient.invalidateQueries({ queryKey: ['monitors', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['summary', ownerId] });
      queryClient.invalidateQueries({ queryKey: ['fleetUptime', ownerId] });
      setLastSyncedAt(new Date().toISOString());
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('monitor:status', handleMonitorStatus);
    socket.on('monitor:created', handleLifecycleEvent);
    socket.on('monitor:updated', handleLifecycleEvent);
    socket.on('monitor:deleted', handleLifecycleEvent);

    if (socket.connected) {
      setConnectionState('live');
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('monitor:status', handleMonitorStatus);
      socket.off('monitor:created', handleLifecycleEvent);
      socket.off('monitor:updated', handleLifecycleEvent);
      socket.off('monitor:deleted', handleLifecycleEvent);
    };
  }, [isAuthenticated, ownerId, liveEnabled, queryClient, refreshAllVisible]);

  // 30s polling fallback when socket is not live (paused when tab hidden or offline)
  useEffect(() => {
    if (!isAuthenticated || !ownerId) return undefined;
    if (connectionState === 'live') return undefined;

    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden' || !navigator.onLine) {
        return;
      }
      refreshAllVisible();
    }, POLLING_FALLBACK_MS);

    return () => clearInterval(timer);
  }, [isAuthenticated, ownerId, connectionState, refreshAllVisible]);

  // Browser online/offline listeners
  useEffect(() => {
    const onOffline = () => setConnectionState('offline');
    const onOnline = () => {
      setConnectionState((prev) => (prev === 'offline' ? 'polling' : prev));
      refreshAllVisible();
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [refreshAllVisible]);

  return React.createElement(
    RealtimeContext.Provider,
    {
      value: {
        connectionState,
        lastSyncedAt,
        liveEnabled,
        toggleLiveEnabled,
        statusAnnouncement,
        staleHistoryMonitors,
        clearHistoryStale,
        refreshAllVisible,
      },
    },
    children
  );
}

export function useRealtimeStatus() {
  const ctx = useContext(RealtimeContext);
  if (!ctx) {
    throw new Error('useRealtimeStatus must be used within RealtimeProvider');
  }
  return ctx;
}
