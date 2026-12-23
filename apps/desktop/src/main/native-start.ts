import {app, BrowserWindow, net, protocol} from 'electron';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import type {DesktopInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';
import {ElectronCoreMainHost} from './electron-core-host.js';
import {ElectronCoreProcess} from './electron-core-process.js';
import {developmentRendererDocumentResponse} from './development-renderer.js';
import {ElectronRendererBridge} from './renderer-bridge.js';
import {executeDesktopQuitRequest} from './quit-fallback.js';
import {beginPendingDirectory, confirmPendingDirectory, installRootFromExecutable} from './updater-install-transaction.js';
import {desktopMacTrafficLightPosition, DESKTOP_WINDOW_TOOLBAR_HEIGHT} from '../shared/desktop-protocol.js';
import {desktopEnvironment, desktopInitializationPaths, isProductionDistribution} from './desktop-environment.js';
import {configureDesktopSessionPermissions} from './desktop-permissions.js';
import {serveDesktopRendererAsset} from './desktop-renderer-assets.js';

export async function startNativeDesktop(applicationRoot: string, initialization?: DesktopInitialization, visible = true, rendererServer?: string) {
  await app.whenReady();
  // A directory swap keeps the previous application until the replacement
  // reaches this startup boundary. A second failed launch sees `launching` and
  // restores the retained directory before opening Core again.
  const installRoot = process.platform === 'darwin' ? installRootFromExecutable(app.getPath('exe')) : undefined;
  if (installRoot !== undefined) await beginPendingDirectory(installRoot);
  const rendererRoot = path.join(applicationRoot, 'renderer');
  let core: ElectronCoreProcess | undefined;
  protocol.handle('ra-workbench', async request => {
    const url = new URL(request.url);
    if (url.hostname === 'app' && (
      url.pathname === '/plugins' || url.pathname.startsWith('/plugins/')
      || url.pathname === '/plugin-cache' || url.pathname.startsWith('/plugin-cache/')
    )) {
      if (core === undefined) return new Response('DESKTOP_PLUGIN_CORE_NOT_READY', {status: 503});
      const coreUrl = new URL(`ra-workbench-core://localhost${url.pathname}${url.search}`);
      return core.resource(new Request(coreUrl, {method: request.method, headers: request.headers}));
    }
    if (rendererServer !== undefined) return developmentRendererDocumentResponse(request, rendererServer, (input, init) => net.fetch(String(input), init));
    return serveDesktopRendererAsset(rendererRoot, request, fileUrl => net.fetch(fileUrl));
  });
  const profile = app.getPath('userData');
  const environment = desktopEnvironment({isPackaged: app.isPackaged || isProductionDistribution(applicationRoot), appDataDirectory: app.getPath('appData'),
    developmentDataDirectory: process.env.RA_DEVELOPMENT_DATA_DIRECTORY});
  const options: DesktopInitialization = initialization ?? {identifier: environment.identifier, version: app.getVersion(),
    isDebugBuild: false, usesDevelopmentData: environment.usesDevelopmentData,
    paths: desktopInitializationPaths({usesDevelopmentData: environment.usesDevelopmentData, profile, home: app.getPath('home'), resources: applicationRoot})};
  if (options.usesDevelopmentData) {
    process.env.RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY ??= options.paths.data;
    process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY ??= path.join(profile, 'plugins');
    await mkdir(process.env.RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY, {recursive: true});
  }
  const window = new BrowserWindow({width: 1280, height: 850, show: false,
    ...(process.platform === 'darwin' ? {
      // Match the pre-migration Tauri chrome: the Web toolbar owns the full
      // top rail while macOS traffic lights remain visible over it.
      // Electron's hidden titlebar is the closest equivalent to Tauri's
      // Overlay + hiddenTitle configuration. Center the native controls in
      // the same 36px rail as the Web toolbar; the renderer later supplies
      // the actual toolbar rectangle for every zoom and layout transition.
      titleBarStyle: 'hidden' as const,
      trafficLightPosition: desktopMacTrafficLightPosition({toolbarTop: 0, toolbarHeight: DESKTOP_WINDOW_TOOLBAR_HEIGHT, zoomFactor: 1}),
    } : {}),
    webPreferences: {
    preload: path.join(applicationRoot, 'apps/desktop/src/preload/index.cjs'), contextIsolation: true, sandbox: true,
    nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
  }});
  configureDesktopSessionPermissions(window);
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
  let bridge: ElectronRendererBridge | undefined;
  let host: ElectronCoreMainHost | undefined;
  let reloading: Promise<void> | undefined;
  let relaunching = false;
  const bundledCoreEntry = path.join(applicationRoot, 'services/core/lib/bundle/electron-entry.mjs');
  const coreEntry = existsSync(bundledCoreEntry)
    ? bundledCoreEntry : path.join(applicationRoot, 'services/core/lib/src/app/electron-entry.mjs');

  const watchCoreExit = (instance: ElectronCoreProcess): void => {
    void instance.exited.then(code => {
      if (instance !== core || reloading !== undefined || relaunching) return;
      bridge?.dispose();
      host?.dispose();
      app.exit(code);
    });
  };

  const prepareUpdateRelaunch = async (): Promise<void> => {
    relaunching = true;
    // Hide the window before stopping Core so in-flight renderer reads never
    // flash transient disconnect errors (e.g. agent_history_read_failed) right before exit.
    if (!window.isDestroyed()) window.hide();
    const activeCore = core;
    if (activeCore !== undefined) {
      await Promise.race([
        activeCore.confirmQuit().catch(() => undefined),
        new Promise<void>(resolve => setTimeout(resolve, 10_000)),
      ]);
    }
    bridge?.dispose();
    host?.dispose();
  };

  const requestApplicationQuit = async (): Promise<void> => {
    if (relaunching) return;
    await executeDesktopQuitRequest({
      core,
      bridge,
      isWindowDestroyed: () => window.isDestroyed(),
      disposeRuntime: () => {
        bridge?.dispose();
        host?.dispose();
      },
      exitApp: code => app.exit(code),
      report: message => console.error(message),
    });
  };

  const mountRuntime = (): {readonly host: ElectronCoreMainHost; readonly core: ElectronCoreProcess; readonly bridge: ElectronRendererBridge} => {
    const nextHost = new ElectronCoreMainHost(
      window,
      path.join(applicationRoot, 'renderer'),
      (name, bytes) => bridge?.publish(name, bytes),
      message => console.error(message),
      rendererServer,
      prepareUpdateRelaunch,
      requestApplicationQuit,
    );
    const nextCore = new ElectronCoreProcess(coreEntry, options, nextHost);
    nextHost.attach(nextCore);
    const nextBridge = new ElectronRendererBridge(window, nextCore, {
      onRelaunch: reloadRuntime,
      rendererRoot,
      applicationRoot,
    });
    host = nextHost;
    core = nextCore;
    bridge = nextBridge;
    watchCoreExit(nextCore);
    return {host: nextHost, core: nextCore, bridge: nextBridge};
  };

  /** In-place plugin/Core reload: cleanly shuts down the old Core utility
   * process, spawns a fresh Core process reading the updated plugin registry,
   * rebinds host + IPC bridge, and reloads the current renderer window without
   * exiting Electron (works identically in dev and packaged builds). */
  const reloadRuntime = (): Promise<void> => {
    if (reloading !== undefined) return reloading;
    const task = (async () => {
      const previousCore = core;
      const previousBridge = bridge;
      const previousHost = host;
      try {
        if (previousCore !== undefined) {
          await previousCore.confirmQuit();
        }
      } catch (cause) {
        console.error(`原位重启停止旧 Core 失败：${cause instanceof Error ? cause.message : String(cause)}`);
        throw cause;
      }
      previousBridge?.dispose();
      previousHost?.dispose();
      const mounted = mountRuntime();
      // Reload the renderer in parallel with the fresh Core bootstrap (same as
      // initial startup); renderer IPC and `/plugins/*` requests queue behind
      // `mounted.core.ready` inside ElectronCoreProcess.
      const nextReady = mounted.core.ready;
      const nextLoaded = window.isDestroyed()
        ? Promise.resolve()
        : window.loadURL('ra-workbench://app/index.html');
      await Promise.all([nextReady, nextLoaded]);
    })();
    reloading = task;
    void task.finally(() => {
      if (reloading === task) reloading = undefined;
    });
    return task;
  };

  const initial = mountRuntime();
  // macOS installs its sole termination guard through the original bootstrap.
  // Other platforms forward the shell request to that same Core lifecycle.
  if (process.platform !== 'darwin') app.on('before-quit', event => {event.preventDefault(); void requestApplicationQuit().catch(cause => console.error(cause instanceof Error ? cause.message : 'DESKTOP_QUIT_REQUEST_FAILED'));});
  app.on('activate', () => {void core?.reopen(!window.isDestroyed() && window.isVisible()).catch(cause => console.error(cause instanceof Error ? cause.message : 'DESKTOP_REOPEN_FAILED'));});
  // Load the renderer shell in parallel with Core initialization (VS Code
  // Starting -> Ready pattern). Renderer commands and `/plugins/*` requests
  // queue transparently behind `core.ready` inside ElectronCoreProcess.
  const coreReady = initial.core.ready.then(() => Date.now());
  const windowLoaded = window.loadURL('ra-workbench://app/index.html').then(() => {
    if (visible && !window.isDestroyed()) window.show();
  });
  const [coreReadyAtMs] = await Promise.all([coreReady, windowLoaded]);
  if (installRoot !== undefined) await confirmPendingDirectory(installRoot);
  return {
    window,
    get core() {return core!;},
    get bridge() {return bridge!;},
    get host() {return host!;},
    coreReadyAtMs,
  };
}
