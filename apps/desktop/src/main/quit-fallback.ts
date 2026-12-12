export interface DesktopQuitCoreLike {
  isReady(): boolean;
  requestQuit(): Promise<void>;
  confirmQuit(): Promise<number>;
}

export interface DesktopQuitBridgeLike {
  hasSubscription(name: string): boolean;
  dispose(): void;
}

export interface DesktopQuitDependencies {
  readonly core: DesktopQuitCoreLike | undefined;
  readonly bridge: DesktopQuitBridgeLike | undefined;
  readonly isWindowDestroyed: () => boolean;
  readonly disposeRuntime: () => void;
  readonly exitApp: (code: number) => void;
  readonly report: (message: string) => void;
}

/**
 * Coordinates a desktop quit request across main, renderer, and Core:
 * 1. If Core is not yet ready (still booting or already failed/exited), exit
 *    immediately without blocking on `core.ready`.
 * 2. If the renderer window is alive and actively subscribed to
 *    `app-quit-request`, forward to Core so the renderer can run save/conflict
 *    guards and invoke `confirm_app_quit`.
 * 3. Otherwise (window destroyed, page loading/blank/crashed, or in-place
 *    reloading), bypass the unavailable renderer and invoke `core.confirmQuit()`
 *    directly so Core safely flushes and closes the database before exiting.
 */
export async function executeDesktopQuitRequest(deps: DesktopQuitDependencies): Promise<'renderer' | 'core-direct' | 'immediate-exit'> {
  const {core, bridge} = deps;
  if (core === undefined || !core.isReady()) {
    deps.disposeRuntime();
    deps.exitApp(0);
    return 'immediate-exit';
  }
  if (!deps.isWindowDestroyed() && bridge?.hasSubscription('app-quit-request')) {
    await core.requestQuit();
    return 'renderer';
  }
  try {
    await core.confirmQuit();
  } catch (cause) {
    // Preserve the safe database-close contract: do not force-kill on an
    // explicit Core shutdown failure; report it so the user can retry.
    deps.report(cause instanceof Error ? cause.message : String(cause));
  }
  return 'core-direct';
}
