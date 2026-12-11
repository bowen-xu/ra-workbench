import {app, BrowserWindow, net, protocol} from 'electron';
import {existsSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {DesktopInitialization} from '../../../../services/core/src/app/electron-protocol.mjs';
import {ElectronCoreMainHost} from './electron-core-host.js';
import {ElectronCoreProcess} from './electron-core-process.js';
import {developmentRendererDocumentResponse} from './development-renderer.js';
import {ElectronRendererBridge} from './renderer-bridge.js';
import {beginPendingDirectory, confirmPendingDirectory, installRootFromExecutable} from './updater-install-transaction.js';
import {desktopMacTrafficLightPosition, DESKTOP_WINDOW_TOOLBAR_HEIGHT} from '../shared/desktop-protocol.js';
import {desktopEnvironment, desktopInitializationPaths, isProductionDistribution} from './desktop-environment.js';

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
    if (url.hostname === 'app' && (url.pathname === '/plugins' || url.pathname.startsWith('/plugins/'))) {
      if (core === undefined) return new Response('DESKTOP_PLUGIN_CORE_NOT_READY', {status: 503});
      const coreUrl = new URL(`ra-workbench-core://localhost${url.pathname}${url.search}`);
      return core.resource(new Request(coreUrl, {method: request.method, headers: request.headers}));
    }
    if (rendererServer !== undefined) return developmentRendererDocumentResponse(request, rendererServer, (input, init) => net.fetch(String(input), init));
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const resolved = path.resolve(rendererRoot, relative);
    if (url.hostname !== 'app' || !resolved.startsWith(rendererRoot + path.sep)) return new Response('DESKTOP_RESOURCE_DENIED', {status: 403});
    return net.fetch(pathToFileURL(resolved).href);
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
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
  let bridge: ElectronRendererBridge | undefined;
  const host = new ElectronCoreMainHost(window, path.join(applicationRoot, 'renderer'), (name, bytes) => bridge?.publish(name, bytes), message => console.error(message), rendererServer);
  const bundledCoreEntry = path.join(applicationRoot, 'services/core/lib/bundle/electron-entry.mjs');
  const coreEntry = existsSync(bundledCoreEntry)
    ? bundledCoreEntry : path.join(applicationRoot, 'services/core/lib/src/app/electron-entry.mjs');
  core = new ElectronCoreProcess(coreEntry, options, host);
  host.attach(core); bridge = new ElectronRendererBridge(window, core);
  // macOS installs its sole termination guard through the original bootstrap.
  // Other platforms forward the shell request to that same Core lifecycle.
  if (process.platform !== 'darwin') app.on('before-quit', event => {event.preventDefault(); void core.requestQuit().catch(cause => console.error(cause instanceof Error ? cause.message : 'DESKTOP_QUIT_REQUEST_FAILED'));});
  app.on('activate', () => {void core.reopen(!window.isDestroyed() && window.isVisible()).catch(cause => console.error(cause instanceof Error ? cause.message : 'DESKTOP_REOPEN_FAILED'));});
  void core.exited.then(code => {bridge?.dispose(); host.dispose(); app.exit(code);});
  // Load the renderer shell in parallel with Core initialization (VS Code
  // Starting -> Ready pattern). Renderer commands and `/plugins/*` requests
  // queue transparently behind `core.ready` inside ElectronCoreProcess.
  const coreReady = core.ready.then(() => Date.now());
  const windowLoaded = window.loadURL('ra-workbench://app/index.html').then(() => {
    if (visible && !window.isDestroyed()) window.show();
  });
  const [coreReadyAtMs] = await Promise.all([coreReady, windowLoaded]);
  if (installRoot !== undefined) await confirmPendingDirectory(installRoot);
  return {window, core, bridge, host, coreReadyAtMs};
}
