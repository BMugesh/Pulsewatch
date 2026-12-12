import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authApi } from '../services/authApi.js';
import { disconnectRealtime } from '../services/realtime.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState(null);
  const [isBootstrapping, setIsBootstrapping] = useState(true);

  const bootstrap = useCallback(async (signal) => {
    try {
      const data = await authApi.getMe({ signal });
      setUser(data?.user || null);
    } catch {
      setUser(null);
    } finally {
      setIsBootstrapping(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    bootstrap(controller.signal);
    return () => controller.abort();
  }, [bootstrap]);

  const login = useCallback(
    async (credentials) => {
      const data = await authApi.login(credentials);
      queryClient.clear();
      setUser(data.user);
      return data.user;
    },
    [queryClient]
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      disconnectRealtime();
      queryClient.clear();
      setUser(null);
    }
  }, [queryClient]);

  const changePassword = useCallback(async (payload) => {
    await authApi.changePassword(payload);
  }, []);

  const value = useMemo(
    () => ({
      user,
      ownerId: user?.id || null,
      isAuthenticated: Boolean(user),
      isBootstrapping,
      login,
      logout,
      changePassword,
      refetchMe: () => bootstrap(),
    }),
    [user, isBootstrapping, login, logout, changePassword, bootstrap]
  );

  return React.createElement(AuthContext.Provider, { value }, children);
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
