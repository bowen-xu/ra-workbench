// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { executeDesktopQuitRequest } from '../src/main/quit-fallback.js';

describe('executeDesktopQuitRequest fallback coordination', () => {
  it('exits immediately without blocking when Core is missing or not yet ready', async () => {
    const disposeRuntime = vi.fn();
    const exitApp = vi.fn();
    const report = vi.fn();
    const core = {
      isReady: () => false,
      requestQuit: vi.fn(async () => undefined),
      confirmQuit: vi.fn(async () => 0),
    };

    const mode = await executeDesktopQuitRequest({
      core,
      bridge: { hasSubscription: () => false, dispose: vi.fn() },
      isWindowDestroyed: () => false,
      disposeRuntime,
      exitApp,
      report,
    });

    expect(mode).toBe('immediate-exit');
    expect(disposeRuntime).toHaveBeenCalledOnce();
    expect(exitApp).toHaveBeenCalledWith(0);
    expect(core.requestQuit).not.toHaveBeenCalled();
    expect(core.confirmQuit).not.toHaveBeenCalled();
  });

  it('forwards quit to the renderer when window is alive and subscribed to app-quit-request', async () => {
    const core = {
      isReady: () => true,
      requestQuit: vi.fn(async () => undefined),
      confirmQuit: vi.fn(async () => 0),
    };

    const mode = await executeDesktopQuitRequest({
      core,
      bridge: { hasSubscription: name => name === 'app-quit-request', dispose: vi.fn() },
      isWindowDestroyed: () => false,
      disposeRuntime: vi.fn(),
      exitApp: vi.fn(),
      report: vi.fn(),
    });

    expect(mode).toBe('renderer');
    expect(core.requestQuit).toHaveBeenCalledOnce();
    expect(core.confirmQuit).not.toHaveBeenCalled();
  });

  it('falls back to core.confirmQuit() directly when renderer has no app-quit-request subscriber or window is destroyed', async () => {
    const core = {
      isReady: () => true,
      requestQuit: vi.fn(async () => undefined),
      confirmQuit: vi.fn(async () => 0),
    };

    const noSubMode = await executeDesktopQuitRequest({
      core,
      bridge: { hasSubscription: () => false, dispose: vi.fn() },
      isWindowDestroyed: () => false,
      disposeRuntime: vi.fn(),
      exitApp: vi.fn(),
      report: vi.fn(),
    });
    expect(noSubMode).toBe('core-direct');
    expect(core.confirmQuit).toHaveBeenCalledTimes(1);

    const destroyedMode = await executeDesktopQuitRequest({
      core,
      bridge: { hasSubscription: () => true, dispose: vi.fn() },
      isWindowDestroyed: () => true,
      disposeRuntime: vi.fn(),
      exitApp: vi.fn(),
      report: vi.fn(),
    });
    expect(destroyedMode).toBe('core-direct');
    expect(core.confirmQuit).toHaveBeenCalledTimes(2);
    expect(core.requestQuit).not.toHaveBeenCalled();
  });

  it('reports explicit core.confirmQuit() failure without force-exiting', async () => {
    const exitApp = vi.fn();
    const report = vi.fn();
    const core = {
      isReady: () => true,
      requestQuit: vi.fn(async () => undefined),
      confirmQuit: vi.fn(async () => {
        throw new Error('DATABASE_CLOSE_FAILED');
      }),
    };

    const mode = await executeDesktopQuitRequest({
      core,
      bridge: { hasSubscription: () => false, dispose: vi.fn() },
      isWindowDestroyed: () => false,
      disposeRuntime: vi.fn(),
      exitApp,
      report,
    });

    expect(mode).toBe('core-direct');
    expect(report).toHaveBeenCalledWith('DATABASE_CLOSE_FAILED');
    expect(exitApp).not.toHaveBeenCalled();
  });
});
