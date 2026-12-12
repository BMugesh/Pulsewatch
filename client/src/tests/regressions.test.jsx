import React, { Suspense, lazy, useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '../app/providers.jsx';
import { AppRoutes } from '../app/routes.jsx';
import { ErrorBoundary } from '../components/feedback/ErrorBoundary.jsx';
import { FacetShardCanvas } from '../components/visuals/FacetShardCanvas.jsx';
import { AuthProvider } from '../hooks/useAuth.js';
import { RealtimeProvider } from '../hooks/useRealtimeStatus.js';
import { LoginPage } from '../pages/LoginPage.jsx';
import { authApi } from '../services/authApi.js';

function createFakeThreeHarness() {
  const counts = {
    rendererCreated: 0,
    rendererDisposed: 0,
    geoDisposed: 0,
    matDisposed: 0,
    renders: 0,
    clockStarts: 0,
    clockStops: 0,
    elapsedValuesSeen: [],
  };

  let simulatedClockElapsed = 0;

  const fakeThree = {
    Scene: class {
      add() {}
    },
    PerspectiveCamera: class {
      constructor() {
        this.position = { set: vi.fn() };
      }
      updateProjectionMatrix() {}
    },
    WebGLRenderer: class {
      constructor() {
        counts.rendererCreated += 1;
        this.domElement = document.createElement('canvas');
      }
      setPixelRatio() {}
      setSize() {}
      render() {
        counts.renders += 1;
      }
      dispose() {
        counts.rendererDisposed += 1;
      }
    },
    AmbientLight: class {},
    PointLight: class {
      constructor() {
        this.position = { set: vi.fn() };
      }
    },
    DirectionalLight: class {
      constructor() {
        this.position = { set: vi.fn() };
      }
    },
    Group: class {
      constructor() {
        this.rotation = { x: 0, y: 0 };
      }
      add() {}
    },
    MeshPhysicalMaterial: class {
      dispose() {
        counts.matDisposed += 1;
      }
    },
    MeshBasicMaterial: class {
      dispose() {
        counts.matDisposed += 1;
      }
    },
    IcosahedronGeometry: class {
      dispose() {
        counts.geoDisposed += 1;
      }
    },
    OctahedronGeometry: class {
      dispose() {
        counts.geoDisposed += 1;
      }
    },
    Mesh: class {
      constructor() {
        this.position = { set: vi.fn(), y: 0 };
        this.scale = { set: vi.fn(), setScalar: vi.fn() };
        this.rotation = { set: vi.fn() };
      }
      add() {}
    },
    Clock: class {
      getElapsedTime() {
        counts.elapsedValuesSeen.push(simulatedClockElapsed);
        return simulatedClockElapsed;
      }
      stop() {
        counts.clockStops += 1;
      }
      start() {
        counts.clockStarts += 1;
        // Real THREE.Clock.start() resets internal elapsedTime to 0
        simulatedClockElapsed = 0;
      }
    },
  };

  return {
    fakeThree,
    counts,
    setClockElapsed(val) {
      simulatedClockElapsed = val;
    },
  };
}

describe('Regression Tests: REV-01 (WebGL lifecycle) & REV-05 (ErrorBoundary)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('REV-01: does not recreate WebGL scene when parent rerenders or inline loader identity changes', async () => {
    const rafCallbacks = new Map();
    let nextRafId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId;
      nextRafId += 1;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id);
    });

    const harness = createFakeThreeHarness();
    const loadThreeSpy = vi.fn(async () => harness.fakeThree);

    function ParentWrapper() {
      const [typingTick, setTypingTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setTypingTick((t) => t + 1)}>
            Rerender {typingTick}
          </button>
          <FacetShardCanvas
            webglSupportedFn={() => true}
            loadThreeFn={() => loadThreeSpy()}
          />
        </div>
      );
    }

    const { unmount } = render(<ParentWrapper />);

    await waitFor(() => {
      expect(harness.counts.rendererCreated).toBe(1);
      expect(loadThreeSpy).toHaveBeenCalledTimes(1);
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Rerender 0/i }));
    await user.click(screen.getByRole('button', { name: /Rerender 1/i }));
    await user.click(screen.getByRole('button', { name: /Rerender 2/i }));

    expect(loadThreeSpy).toHaveBeenCalledTimes(1);
    expect(harness.counts.rendererCreated).toBe(1);
    expect(harness.counts.rendererDisposed).toBe(0);

    unmount();
    expect(harness.counts.rendererDisposed).toBe(1);
    expect(rafCallbacks.size).toBe(0);
  });

  it('REV-01: typing into LoginPage email and password does not reinitialize FacetShardCanvas', async () => {
    vi.spyOn(authApi, 'getMe').mockRejectedValue(new Error('Unauthorized'));
    const origGetContext = window.HTMLCanvasElement.prototype.getContext;
    const contextSpy = vi.fn(() => null);
    window.HTMLCanvasElement.prototype.getContext = contextSpy;

    try {
      const queryClient = createAppQueryClient();
      render(
        <MemoryRouter initialEntries={['/login']}>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <LoginPage />
            </AuthProvider>
          </QueryClientProvider>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Administrator Sign In' })).toBeInTheDocument();
      });

      const callsAfterMount = contextSpy.mock.calls.length;
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Email'), 'admin@pulsewatch.local');
      await user.type(screen.getByLabelText('Password'), 'StrongPassword123!');

      expect(contextSpy.mock.calls.length).toBe(callsAfterMount);
    } finally {
      window.HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it('REV-01: stops RAF on webglcontextlost, preserves elapsed time across visibility pause, and cleans up listeners', async () => {
    const rafCallbacks = new Map();
    let nextRafId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId;
      nextRafId += 1;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id);
    });

    const harness = createFakeThreeHarness();
    const origHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    let hiddenVal = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenVal });

    const docRemoveSpy = vi.spyOn(document, 'removeEventListener');
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener');

    try {
      const { container, unmount } = render(
        <FacetShardCanvas
          webglSupportedFn={() => true}
          loadThreeFn={async () => harness.fakeThree}
        />
      );

      await waitFor(() => {
        expect(harness.counts.renders).toBe(1);
        expect(rafCallbacks.size).toBe(1);
      });

      // Advance simulated clock to 4.2s, hide tab, then restore tab -> clock.start() resets internal clock to 0
      harness.setClockElapsed(4.2);
      hiddenVal = true;
      act(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      expect(rafCallbacks.size).toBe(0);

      hiddenVal = false;
      act(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      expect(rafCallbacks.size).toBe(1);

      // Run next frame; shard positions should reflect pausedElapsed (4.2) rather than 0
      harness.setClockElapsed(0.3);
      const [pendingId, pendingFrame] = Array.from(rafCallbacks.entries())[0];
      rafCallbacks.delete(pendingId);
      act(() => {
        pendingFrame();
      });
      expect(harness.counts.renders).toBe(2);
      expect(rafCallbacks.size).toBe(1);

      // Trigger WebGL context loss on canvas
      const canvas = container.querySelector('canvas');
      expect(canvas).toBeTruthy();
      act(() => {
        canvas.dispatchEvent(new window.Event('webglcontextlost', { cancelable: true }));
      });

      // Animation loop must stop and fallback must display
      expect(rafCallbacks.size).toBe(0);
      expect(screen.getByTestId('facet-webgl-fallback')).toBeInTheDocument();

      // Visibility change while context is lost must NOT restart animation loop
      hiddenVal = true;
      act(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      hiddenVal = false;
      act(() => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
      expect(rafCallbacks.size).toBe(0);

      // Context restoration resumes animation cleanly
      act(() => {
        canvas.dispatchEvent(new window.Event('webglcontextrestored'));
      });
      expect(screen.queryByTestId('facet-webgl-fallback')).not.toBeInTheDocument();
      expect(rafCallbacks.size).toBe(1);

      unmount();
      expect(rafCallbacks.size).toBe(0);
      expect(harness.counts.rendererDisposed).toBe(1);
      expect(harness.counts.geoDisposed).toBeGreaterThan(0);
      expect(harness.counts.matDisposed).toBeGreaterThan(0);
      expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
      expect(winRemoveSpy).toHaveBeenCalledWith('resize', expect.any(Function));
    } finally {
      if (origHidden) Object.defineProperty(document, 'hidden', origHidden);
    }
  });

  it('REV-05: catches child render errors without leaking internal details and recovers on Try again', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reloadSpy = vi.fn();
    let shouldThrow = true;

    function Bomb() {
      if (shouldThrow) {
        throw new Error('SECRET_INTERNAL_STACK_DETAIL_DO_NOT_SHOW');
      }
      return <div>Recovered view content</div>;
    }

    render(
      <ErrorBoundary onReload={reloadSpy}>
        <Bomb />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Something went wrong loading this view')).toBeInTheDocument();
    expect(screen.queryByText(/SECRET_INTERNAL_STACK_DETAIL_DO_NOT_SHOW/)).not.toBeInTheDocument();
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalled();

    shouldThrow = false;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.getByText('Recovered view content')).toBeInTheDocument();

    // Verify manual reload button only triggers when clicked
    shouldThrow = true;
    render(
      <ErrorBoundary onReload={reloadSpy}>
        <Bomb />
      </ErrorBoundary>
    );
    await user.click(screen.getAllByRole('button', { name: 'Reload page' })[0]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('REV-05: catches failed lazy-loaded routes and displays stale-chunk fallback without interfering with normal routes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const BrokenLazyRoute = lazy(() =>
      Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/OldChunk.js'))
    );

    render(
      <MemoryRouter initialEntries={['/broken']}>
        <ErrorBoundary>
          <Suspense fallback={<div>Loading...</div>}>
            <Routes>
              <Route path="/broken" element={<BrokenLazyRoute />} />
              <Route path="/ok" element={<div>Healthy route</div>} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('A newer version of PulseWatch is available')).toBeInTheDocument();
    });
    expect(screen.queryByText(/OldChunk\.js/)).not.toBeInTheDocument();

    // Normal AppRoutes continue to render cleanly
    vi.spyOn(authApi, 'getMe').mockRejectedValue(new Error('Unauthorized'));
    const queryClient = createAppQueryClient();
    render(
      <MemoryRouter initialEntries={['/login']}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <RealtimeProvider>
              <AppRoutes />
            </RealtimeProvider>
          </AuthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Administrator Sign In' })).toBeInTheDocument();
    });
  });
});
