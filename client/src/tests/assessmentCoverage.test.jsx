import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../app/providers.jsx';
import { ToastProvider } from '../components/ui/ToastRegion.jsx';
import { AuthProvider } from '../hooks/useAuth.js';
import { useMonitorLogs } from '../hooks/useMonitorLogs.js';
import { RealtimeProvider } from '../hooks/useRealtimeStatus.js';
import { AnalyticsPage } from '../pages/AnalyticsPage.jsx';
import { MonitoringHistoryPage } from '../pages/MonitoringHistoryPage.jsx';
import { NotFoundPage } from '../pages/NotFoundPage.jsx';
import { SettingsPage } from '../pages/SettingsPage.jsx';
import { StatusPagesPage } from '../pages/StatusPagesPage.jsx';
import { ApiError, apiRequest } from '../services/apiClient.js';
import { authApi } from '../services/authApi.js';
import { dashboardApi } from '../services/dashboardApi.js';
import { historyApi } from '../services/historyApi.js';
import { monitorApi } from '../services/monitorApi.js';
import { statisticsApi } from '../services/statisticsApi.js';

function renderWithProviders(ui, { initialEntries = ['/'] } = {}) {
  const queryClient = createAppQueryClient();
  return {
    queryClient,
    ...render(
      <MemoryRouter initialEntries={initialEntries}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <RealtimeProvider>
              <ToastProvider>{ui}</ToastProvider>
            </RealtimeProvider>
          </AuthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    ),
  };
}

describe('Assessment Coverage: Frontend Services, Hooks, and Pages', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('apiRequest distinguishes external AbortSignal cancellation from timeout and useMonitorLogs stops loading without monitorId', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn((_url, { signal }) => {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      })
    );

    const reqPromise = apiRequest('/api/health', { signal: controller.signal });
    controller.abort();
    await expect(reqPromise).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      isAborted: true,
      message: 'Request aborted',
    });

    vi.spyOn(authApi, 'getMe').mockResolvedValue({
      user: { id: 'u1', ownerId: 'u1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    const queryClient = createAppQueryClient();
    const wrapper = ({ children }) => (
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>{children}</AuthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );

    const { result } = renderHook(() => useMonitorLogs('', { limit: 10 }), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.rows).toEqual([]);
  });

  it('MonitoringHistoryPage refreshes when history queryKey is invalidated and surfaces pagination errors', async () => {
    vi.spyOn(authApi, 'getMe').mockResolvedValue({
      user: { id: 'u1', ownerId: 'u1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    const getActivitySpy = vi
      .spyOn(dashboardApi, 'getActivity')
      .mockResolvedValueOnce({
        data: [
          {
            pingLogId: 'p1',
            monitorId: 'm1',
            monitorName: 'Orders API',
            status: 'success',
            statusCode: 200,
            responseTime: 85,
            errorType: null,
            checkedAt: new Date().toISOString(),
          },
        ],
        nextCursor: 'cursor-1',
        hasNextPage: true,
      })
      .mockRejectedValueOnce(new ApiError({ status: 404, message: 'Pagination failed' }));

    const { queryClient } = renderWithProviders(<MonitoringHistoryPage />);
    expect(await screen.findByText('Orders API')).toBeInTheDocument();

    const loadMoreBtn = screen.getByRole('button', { name: 'Load older checks' });
    await act(async () => {
      loadMoreBtn.click();
    });

    expect(await screen.findByText('Pagination failed')).toBeInTheDocument();

    getActivitySpy.mockResolvedValueOnce({
      data: [
        {
          pingLogId: 'p2',
          monitorId: 'm1',
          monitorName: 'Orders API Refreshed',
          status: 'success',
          statusCode: 200,
          responseTime: 70,
          errorType: null,
          checkedAt: new Date().toISOString(),
        },
      ],
      nextCursor: null,
      hasNextPage: false,
    });

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['history', 'u1'] });
    });

    expect(await screen.findByText('Orders API Refreshed')).toBeInTheDocument();
  });

  it('AnalyticsPage does not fall back to fleet activity when selected endpoint has 0 logs', async () => {
    vi.spyOn(authApi, 'getMe').mockResolvedValue({
      user: { id: 'u1', ownerId: 'u1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    vi.spyOn(monitorApi, 'list').mockResolvedValue({
      data: [
        {
          id: 'm1',
          name: 'Empty Endpoint',
          method: 'GET',
          url: 'https://empty.example.com',
          isActive: true,
          currentStatus: 'unknown',
          interval: 60,
          timeout: 5000,
        },
      ],
      hasNextPage: false,
      nextCursor: null,
    });
    vi.spyOn(dashboardApi, 'getFleetUptime').mockResolvedValue({
      uptimePct: null,
      recordedChecks: 0,
      successCount: 0,
    });
    vi.spyOn(statisticsApi, 'getStats').mockResolvedValue({
      uptimePct: null,
      recordedChecks: 0,
      successCount: 0,
      failureCount: 0,
      avgResponseTime: null,
      avgResponseTimeSuccessOnly: null,
      maxResponseTime: null,
    });
    vi.spyOn(historyApi, 'getLogs').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });
    vi.spyOn(statisticsApi, 'getIncidents').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });

    renderWithProviders(<AnalyticsPage />);

    expect(await screen.findByText('No recorded check responses yet.')).toBeInTheDocument();
    expect(screen.getByText('Zero failures recorded in the current check sample.')).toBeInTheDocument();
  });

  it('renders SettingsPage, StatusPagesPage, and NotFoundPage cleanly', async () => {
    vi.spyOn(authApi, 'getMe').mockResolvedValue({
      user: { id: 'u1', ownerId: 'u1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    vi.spyOn(dashboardApi, 'getHealth').mockResolvedValue({
      status: 'ok',
      db: 'connected',
      uptimeSeconds: 120,
    });
    vi.spyOn(monitorApi, 'list').mockResolvedValue({
      data: [],
      hasNextPage: false,
      nextCursor: null,
    });
    vi.spyOn(dashboardApi, 'getFleetUptime').mockResolvedValue({
      uptimePct: 99.9,
      recordedChecks: 10,
      successCount: 10,
    });

    renderWithProviders(
      <Routes>
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/status-pages" element={<StatusPagesPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>,
      { initialEntries: ['/settings'] }
    );

    expect(await screen.findByText('Service Diagnostics')).toBeInTheDocument();
    expect(await screen.findByText('connected')).toBeInTheDocument();

    renderWithProviders(<StatusPagesPage />);
    expect(await screen.findByText('7-day fleet uptime: 99.9%')).toBeInTheDocument();

    renderWithProviders(<NotFoundPage />);
    expect(screen.getByText(/Page Not Found/i)).toBeInTheDocument();
  });
});
