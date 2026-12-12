import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../app/providers.jsx';
import { AppRoutes } from '../app/routes.jsx';
import { StatusBadge } from '../components/monitors/StatusBadge.jsx';
import { ToastProvider } from '../components/ui/ToastRegion.jsx';
import { FacetShardCanvas } from '../components/visuals/FacetShardCanvas.jsx';
import { AuthProvider } from '../hooks/useAuth.js';
import { RealtimeProvider } from '../hooks/useRealtimeStatus.js';
import { authApi } from '../services/authApi.js';
import { dashboardApi } from '../services/dashboardApi.js';
import { monitorApi } from '../services/monitorApi.js';
import { statisticsApi } from '../services/statisticsApi.js';
import { historyApi } from '../services/historyApi.js';
import { validateMonitorFormValues } from '../utils/validation.js';

vi.mock('../services/realtime.js', () => {
  const listeners = new Map();
  const mockSocket = {
    connected: true,
    on: (ev, cb) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(cb);
    },
    off: (ev, cb) => {
      listeners.get(ev)?.delete(cb);
    },
    emit: (ev, payload) => {
      listeners.get(ev)?.forEach((cb) => cb(payload));
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(),
  };
  return {
    connectRealtime: () => mockSocket,
    getRealtimeSocket: () => mockSocket,
    disconnectRealtime: vi.fn(),
  };
});

function renderAt(initialRoute = '/', { summaryCoalesceMs = 50, fleetCoalesceMs = 50 } = {}) {
  const queryClient = createAppQueryClient();
  return render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RealtimeProvider
            summaryCoalesceMs={summaryCoalesceMs}
            fleetCoalesceMs={fleetCoalesceMs}
          >
            <ToastProvider>
              <AppRoutes />
            </ToastProvider>
          </RealtimeProvider>
        </AuthProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function mockAuthenticatedBaseline() {
  vi.spyOn(authApi, 'getMe').mockResolvedValue({
    user: {
      id: 'owner-1',
      email: 'admin@pulsewatch.local',
      role: 'admin',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  });
  vi.spyOn(dashboardApi, 'getSummary').mockResolvedValue({
    totalMonitors: 2,
    activeMonitors: 2,
    pausedMonitors: 0,
    countsByCurrentStatus: { up: 1, down: 1, unknown: 0 },
    avgLastResponseTime: 185,
    failuresLastHour: 3,
    generatedAt: new Date().toISOString(),
  });
  vi.spyOn(dashboardApi, 'getFleetUptime').mockResolvedValue({
    window: '7d',
    recordedChecks: 20,
    successCount: 17,
    uptimePct: 85,
    generatedAt: new Date().toISOString(),
  });
  vi.spyOn(dashboardApi, 'getActivity').mockResolvedValue({
    data: [
      {
        pingLogId: 'p1',
        checkId: 'c1',
        monitorId: 'm1',
        monitorName: 'Auth API',
        status: 'success',
        statusCode: 200,
        responseTime: 120,
        errorType: null,
        currentStatus: 'up',
        checkedAt: '2026-12-11T10:00:00.000Z',
      },
    ],
    nextCursor: null,
    hasNextPage: false,
  });
  vi.spyOn(monitorApi, 'list').mockResolvedValue({
    data: [
      {
        id: 'm1',
        name: 'Auth API',
        url: 'https://api.example.com/health',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
        currentStatus: 'up',
        lastCheckedAt: '2026-12-11T10:00:00.000Z',
        lastStatusCode: 200,
        lastResponseTime: 120,
        lastErrorMessage: null,
        consecutiveFailures: 0,
        configVersion: 1,
        createdAt: '2026-12-10T00:00:00.000Z',
      },
      {
        id: 'm2',
        name: 'Billing API',
        url: 'https://billing.example.com/health',
        method: 'GET',
        interval: 60,
        timeout: 5000,
        expectedStatus: 200,
        isActive: true,
        currentStatus: 'down',
        lastCheckedAt: '2026-12-11T10:00:00.000Z',
        lastStatusCode: 503,
        lastResponseTime: 250,
        lastErrorMessage: 'Expected status 200, got 503',
        consecutiveFailures: 3,
        configVersion: 1,
        createdAt: '2026-12-10T00:00:00.000Z',
      },
    ],
    nextCursor: null,
    hasNextPage: false,
  });
}

describe('PulseWatch Enterprise Facet Dashboard & Integration Behavior', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('derives display status badge properly (isActive=false -> Paused regardless of currentStatus)', () => {
    const { rerender } = render(
      <StatusBadge monitor={{ isActive: false, currentStatus: 'down' }} />
    );
    expect(screen.getByText('Paused')).toBeInTheDocument();

    rerender(<StatusBadge monitor={{ isActive: true, currentStatus: 'up' }} />);
    expect(screen.getByText('Up')).toBeInTheDocument();

    rerender(<StatusBadge monitor={{ isActive: true, currentStatus: 'down' }} />);
    expect(screen.getByText('Down')).toBeInTheDocument();

    rerender(<StatusBadge monitor={{ isActive: true, currentStatus: 'unknown' }} />);
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('validates monitor form fields including cross-field timeout < interval * 1000', () => {
    const errors = validateMonitorFormValues({
      name: '',
      url: 'ftp://example.com',
      method: 'POST',
      interval: 10,
      timeout: 10000,
      expectedStatus: 999,
      isActive: true,
    });

    expect(errors.name).toBeDefined();
    expect(errors.url).toBeDefined();
    expect(errors.method).toBeDefined();
    expect(errors.timeout).toMatch(/interval/);
    expect(errors.expectedStatus).toBeDefined();
  });

  it('redirects unauthenticated users to /login with Facet hero and renders Enterprise Dashboard after sign-in', async () => {
    vi.spyOn(authApi, 'getMe').mockRejectedValue(new Error('Unauthorized'));
    vi.spyOn(authApi, 'login').mockResolvedValue({
      user: { id: 'owner-1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    mockAuthenticatedBaseline();
    // Re-mock getMe to fail on initial bootstrap only
    authApi.getMe.mockRejectedValueOnce(new Error('Unauthorized'));

    renderAt('/');

    await waitFor(
      () => {
        expect(screen.getByRole('heading', { name: 'Administrator Sign In' })).toBeInTheDocument();
      },
      { timeout: 5000 }
    );

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), 'admin@pulsewatch.local');
    await user.type(screen.getByLabelText('Password'), 'StrongPassword123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(
      () => {
        expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
        expect(screen.getByText('Infrastructure Health Overview')).toBeInTheDocument();
        expect(screen.getByText('Endpoint Status Distribution')).toBeInTheDocument();
        expect(screen.getByText('85%')).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
  });

  it('opens Add Endpoint modal from Dashboard and submits real monitorApi.create', async () => {
    mockAuthenticatedBaseline();
    const createSpy = vi.spyOn(monitorApi, 'create').mockResolvedValue({
      id: 'm3',
      name: 'Search API',
      url: 'https://search.example.com/health',
      method: 'GET',
      interval: 60,
      timeout: 10000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'unknown',
      configVersion: 1,
    });

    renderAt('/');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '+ Add Endpoint' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Monitor Name'), 'Search API');
    await user.type(screen.getByLabelText('Endpoint URL'), 'https://search.example.com/health');
    await user.click(screen.getByRole('button', { name: 'Create Monitor' }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Search API',
          url: 'https://search.example.com/health',
          method: 'GET',
        })
      );
    });
  });

  it('navigates across Analytics, Alerts, and Profile views cleanly with real data hooks', async () => {
    mockAuthenticatedBaseline();
    vi.spyOn(statisticsApi, 'getStats').mockResolvedValue({
      recordedChecks: 10,
      successCount: 9,
      failureCount: 1,
      uptimePct: 90,
      avgResponseTime: 140,
      avgResponseTimeSuccessOnly: 120,
      maxResponseTime: 320,
    });
    vi.spyOn(statisticsApi, 'getIncidents').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });
    vi.spyOn(historyApi, 'getLogs').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });

    renderAt('/analytics');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Analytics' })).toBeInTheDocument();
      expect(screen.getByText('90%')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'Alerts' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alerts' })).toBeInTheDocument();
      expect(screen.getByText('Active Failure Detection Policy')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('link', { name: 'Profile' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument();
      expect(screen.getByText('Account Identity')).toBeInTheDocument();
    });
  });

  it('handles 412 concurrent edit conflict banner on /monitors/:id/edit', async () => {
    vi.spyOn(authApi, 'getMe').mockResolvedValue({
      user: { id: 'owner-1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    vi.spyOn(monitorApi, 'list').mockResolvedValue({ data: [], nextCursor: null, hasNextPage: false });
    vi.spyOn(dashboardApi, 'getActivity').mockResolvedValue({ data: [], nextCursor: null, hasNextPage: false });
    vi.spyOn(monitorApi, 'getById').mockResolvedValue({
      id: 'm1',
      name: 'Auth API',
      url: 'https://api.example.com/health',
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'up',
      configVersion: 2,
    });
    vi.spyOn(monitorApi, 'update').mockRejectedValue({
      status: 412,
      message: 'Version mismatch',
    });

    renderAt('/monitors/m1/edit');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Edit Monitor' })).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(screen.getByText(/Concurrent edit detected/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reload latest configuration' })).toBeInTheDocument();
    });
  });

  it('applies real-time monitor:status updates with pingLogId deduplication', async () => {
    const { getRealtimeSocket } = await import('../services/realtime.js');
    const socket = getRealtimeSocket();

    mockAuthenticatedBaseline();

    renderAt('/monitors');

    await waitFor(() => {
      expect(screen.getByText('Auth API')).toBeInTheDocument();
      expect(screen.getByText('120 ms')).toBeInTheDocument();
    });

    act(() => {
      socket.emit('monitor:status', {
        monitorId: 'm1',
        pingLogId: '690000000000000000000002',
        checkId: 'abc',
        status: 'failure',
        statusCode: 503,
        responseTime: 420,
        errorType: 'status_mismatch',
        errorMessage: 'Expected 200, got 503',
        checkedAt: '2026-12-11T10:01:00.000Z',
        currentStatus: 'down',
        consecutiveFailures: 3,
      });
    });

    await waitFor(() => {
      const table = screen.getByRole('table');
      expect(within(table).getByText('420 ms')).toBeInTheDocument();
    });

    // Older / duplicate pingLogId must be ignored
    act(() => {
      socket.emit('monitor:status', {
        monitorId: 'm1',
        pingLogId: '690000000000000000000001',
        checkId: 'old',
        status: 'success',
        statusCode: 200,
        responseTime: 55,
        errorType: null,
        errorMessage: null,
        checkedAt: '2026-12-11T09:59:00.000Z',
        currentStatus: 'up',
        consecutiveFailures: 0,
      });
    });

    await new Promise((r) => setTimeout(r, 50));
    const table = screen.getByRole('table');
    expect(within(table).getByText('420 ms')).toBeInTheDocument();
  });

  it('supports keyboard navigation in Global Endpoint Search and resets Add Endpoint modal on reopen', async () => {
    mockAuthenticatedBaseline();
    vi.spyOn(monitorApi, 'getById').mockResolvedValue({
      id: 'm1',
      name: 'Auth API',
      url: 'https://api.example.com/health',
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'up',
      configVersion: 1,
    });
    vi.spyOn(statisticsApi, 'getStats').mockResolvedValue({ recordedChecks: 0 });
    vi.spyOn(statisticsApi, 'getIncidents').mockResolvedValue({ data: [], nextCursor: null, hasNextPage: false });
    vi.spyOn(historyApi, 'getLogs').mockResolvedValue({ data: [], nextCursor: null, hasNextPage: false });

    renderAt('/');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    });

    const user = userEvent.setup();

    // Verify modal resets unsaved text on close/reopen
    await user.click(screen.getByRole('button', { name: '+ Add Endpoint' }));
    await user.type(screen.getByLabelText('Monitor Name'), 'Unsaved Draft');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: '+ Add Endpoint' }));
    expect(screen.getByLabelText('Monitor Name')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // Verify Global Search ArrowDown + Enter navigates to monitor detail
    const searchInput = screen.getByRole('combobox', { name: 'Global endpoint search' });
    await user.type(searchInput, 'Auth');
    await user.keyboard('{ArrowDown}{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Auth API' })).toBeInTheDocument();
    });
  });

  it('renders ReportsPage and triggers CSV and JSON exports cleanly', async () => {
    mockAuthenticatedBaseline();
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLSpy = vi.fn().mockReturnValue('blob:mock');
    const revokeObjectURLSpy = vi.fn();
    URL.createObjectURL = createObjectURLSpy;
    URL.revokeObjectURL = revokeObjectURLSpy;
    const anchorClickSpy = vi.spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      renderAt('/reports');

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Reports' })).toBeInTheDocument();
        expect(screen.getByText('85%')).toBeInTheDocument();
      });

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Export CSV' }));
      await user.click(screen.getByRole('button', { name: 'Export JSON' }));

      expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
      expect(anchorClickSpy).toHaveBeenCalledTimes(2);
      expect(revokeObjectURLSpy).toHaveBeenCalledTimes(2);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('coalesces burst of 20 monitor:status events, refreshes stats/incidents on reconnect, and paginates >100 monitors', async () => {
    const { getRealtimeSocket } = await import('../services/realtime.js');
    const socket = getRealtimeSocket();

    vi.spyOn(authApi, 'getMe').mockResolvedValue({
      user: { id: 'owner-1', email: 'admin@pulsewatch.local', role: 'admin' },
    });
    const summarySpy = vi.spyOn(dashboardApi, 'getSummary').mockResolvedValue({
      totalMonitors: 125,
      activeMonitors: 125,
      pausedMonitors: 0,
      countsByCurrentStatus: { up: 125, down: 0, unknown: 0 },
      avgLastResponseTime: 100,
      failuresLastHour: 0,
      generatedAt: new Date().toISOString(),
    });
    const fleetSpy = vi.spyOn(dashboardApi, 'getFleetUptime').mockResolvedValue({
      window: '7d',
      recordedChecks: 100,
      successCount: 100,
      uptimePct: 100,
      generatedAt: new Date().toISOString(),
    });
    const activitySpy = vi.spyOn(dashboardApi, 'getActivity').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });
    const statsSpy = vi.spyOn(statisticsApi, 'getStats').mockResolvedValue({
      recordedChecks: 10,
      successCount: 10,
      failureCount: 0,
      uptimePct: 100,
      avgResponseTime: 100,
      avgResponseTimeSuccessOnly: 100,
      maxResponseTime: 120,
    });
    const incidentsSpy = vi.spyOn(statisticsApi, 'getIncidents').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });
    vi.spyOn(historyApi, 'getLogs').mockResolvedValue({
      data: [],
      nextCursor: null,
      hasNextPage: false,
    });

    const page1Items = Array.from({ length: 100 }, (_, i) => ({
      id: `m-${i + 1}`,
      name: `Endpoint ${i + 1}`,
      url: `https://api-${i + 1}.example.com/health`,
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'up',
      lastCheckedAt: '2026-12-11T10:00:00.000Z',
      lastStatusCode: 200,
      lastResponseTime: 100,
      lastErrorMessage: null,
      consecutiveFailures: 0,
      configVersion: 1,
      createdAt: '2026-12-10T00:00:00.000Z',
    }));
    const page2Items = Array.from({ length: 25 }, (_, i) => ({
      id: `m-${101 + i}`,
      name: `Endpoint ${101 + i}`,
      url: `https://api-${101 + i}.example.com/health`,
      method: 'GET',
      interval: 60,
      timeout: 5000,
      expectedStatus: 200,
      isActive: true,
      currentStatus: 'up',
      lastCheckedAt: '2026-12-11T10:00:00.000Z',
      lastStatusCode: 200,
      lastResponseTime: 100,
      lastErrorMessage: null,
      consecutiveFailures: 0,
      configVersion: 1,
      createdAt: '2026-12-10T00:00:00.000Z',
    }));

    vi.spyOn(monitorApi, 'list').mockImplementation(async ({ cursor } = {}) => {
      if (!cursor) {
        return { data: page1Items, nextCursor: 'cursor-100', hasNextPage: true };
      }
      return { data: page2Items, nextCursor: null, hasNextPage: false };
    });
    vi.spyOn(monitorApi, 'getById').mockImplementation(async (id) => {
      const found = [...page1Items, ...page2Items].find((m) => m.id === id);
      return found || page1Items[0];
    });

    renderAt('/', { summaryCoalesceMs: 80, fleetCoalesceMs: 120 });

    await waitFor(() => {
      expect(screen.getByText('Showing 1–50 of 125 endpoints')).toBeInTheDocument();
    });

    // Pagination beyond 100 records works
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(screen.getByText('Showing 51–100 of 125 endpoints')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(screen.getByText('Showing 101–125 of 125 endpoints')).toBeInTheDocument();
      expect(screen.getByText('Endpoint 125')).toBeInTheDocument();
    });

    // Navigate to detail view via Global Search so monitorStats + monitorIncidents are active
    const searchInput = screen.getByRole('combobox', { name: 'Global endpoint search' });
    await user.type(searchInput, 'Endpoint 125');
    await user.keyboard('{ArrowDown}{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Endpoint 125' })).toBeInTheDocument();
    });

    const summaryBefore = summarySpy.mock.calls.length;
    const fleetBefore = fleetSpy.mock.calls.length;
    const activityBefore = activitySpy.mock.calls.length;
    const statsBefore = statsSpy.mock.calls.length;
    const incidentsBefore = incidentsSpy.mock.calls.length;

    // Emit 20 rapid healthy monitor:status events -> must coalesce, and NOT trigger monitorIncidents
    act(() => {
      for (let i = 1; i <= 20; i += 1) {
        socket.emit('monitor:status', {
          monitorId: 'm-125',
          pingLogId: `6900000000000000000000${String(i).padStart(2, '0')}`,
          checkId: `chk-${i}`,
          status: 'success',
          statusCode: 200,
          responseTime: 90 + i,
          errorType: null,
          errorMessage: null,
          checkedAt: new Date(Date.parse('2026-12-12T10:00:00.000Z') + i * 1000).toISOString(),
          currentStatus: 'up',
          consecutiveFailures: 0,
        });
      }
    });

    await new Promise((r) => setTimeout(r, 200));
    expect(summarySpy.mock.calls.length - summaryBefore).toBeLessThanOrEqual(2);
    expect(fleetSpy.mock.calls.length - fleetBefore).toBeLessThanOrEqual(2);
    expect(activitySpy.mock.calls.length - activityBefore).toBeLessThanOrEqual(2);
    expect(statsSpy.mock.calls.length - statsBefore).toBeLessThanOrEqual(2);
    expect(incidentsSpy.mock.calls.length - incidentsBefore).toBe(0);

    // Simulate disconnect + reconnect -> refreshAllVisible must refresh monitorStats & monitorIncidents too
    act(() => {
      socket.emit('disconnect', 'transport close');
      socket.emit('connect');
    });

    await waitFor(() => {
      expect(statsSpy.mock.calls.length).toBeGreaterThan(statsBefore);
      expect(incidentsSpy.mock.calls.length).toBeGreaterThan(incidentsBefore);
    });
  });

  it('pauses FacetShardCanvas RAF on hidden tab, resumes without duplicate loops, and cleans up on unmount', async () => {
    const rafCallbacks = new Map();
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId;
      nextRafId += 1;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id);
    });

    const disposeRenderer = vi.fn();
    const disposeGeo = vi.fn();
    const disposeMat = vi.fn();
    const renderCalls = vi.fn();

    const fakeThree = {
      Scene: class { add() {} },
      PerspectiveCamera: class {
        constructor() {
          this.position = { set: vi.fn() };
        }
        updateProjectionMatrix() {}
      },
      WebGLRenderer: class {
        constructor() {
          this.domElement = document.createElement('canvas');
        }
        setPixelRatio() {}
        setSize() {}
        render(...args) {
          renderCalls(...args);
        }
        dispose() {
          disposeRenderer();
        }
      },
      AmbientLight: class {},
      PointLight: class { constructor() { this.position = { set: vi.fn() }; } },
      DirectionalLight: class { constructor() { this.position = { set: vi.fn() }; } },
      Group: class {
        constructor() {
          this.rotation = { x: 0, y: 0 };
        }
        add() {}
      },
      MeshPhysicalMaterial: class { dispose() { disposeMat(); } },
      MeshBasicMaterial: class { dispose() { disposeMat(); } },
      IcosahedronGeometry: class { dispose() { disposeGeo(); } },
      OctahedronGeometry: class { dispose() { disposeGeo(); } },
      Mesh: class {
        constructor() {
          this.position = { set: vi.fn(), y: 0 };
          this.scale = { set: vi.fn(), setScalar: vi.fn() };
          this.rotation = { set: vi.fn() };
        }
        add() {}
      },
      Clock: class {
        getElapsedTime() { return 0.5; }
        stop() {}
        start() {}
      },
    };

    const origHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    let hiddenVal = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenVal });

    try {
      const { unmount } = render(
        <FacetShardCanvas
          webglSupportedFn={() => true}
          loadThreeFn={async () => fakeThree}
        />
      );

      await waitFor(() => {
        expect(renderCalls).toHaveBeenCalledTimes(1);
        expect(rafCallbacks.size).toBe(1);
      });

      // Tab hidden -> cancels pending RAF loop
      hiddenVal = true;
      act(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      expect(cancelSpy).toHaveBeenCalled();
      expect(rafCallbacks.size).toBe(0);

      // Duplicate visible events must only schedule 1 loop (never duplicate RAF loops)
      hiddenVal = false;
      act(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      expect(rafCallbacks.size).toBe(1);

      // Unmount disposes geometries, materials, renderer, and cancels RAF
      unmount();
      expect(rafCallbacks.size).toBe(0);
      expect(disposeRenderer).toHaveBeenCalledTimes(1);
      expect(disposeGeo).toHaveBeenCalled();
      expect(disposeMat).toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
      if (origHidden) Object.defineProperty(document, 'hidden', origHidden);
    }
  });

  it('auto-collapses sidebar around 970px viewport and navigates /history with React Query cache', async () => {
    const origWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 970 });

    mockAuthenticatedBaseline();
    renderAt('/history');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Monitoring History' })).toBeInTheDocument();
      expect(screen.getByText('Auth API')).toBeInTheDocument();
    });

    const sidebar = screen.getByRole('complementary', { name: 'Primary navigation' });
    expect(sidebar.className).toContain('is-collapsed');

    // Navigate to Activity Logs and back to Monitoring History cleanly
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: 'Activity Logs' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Activity Logs' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('link', { name: 'Monitoring History' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Monitoring History' })).toBeInTheDocument();
    });

    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
  });
});
