import {app, autoUpdater, clipboard, dialog, Menu, net, protocol, shell, type BrowserWindow, type MenuItemConstructorOptions} from 'electron';
import {realpath} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {installTerminationGuard} from '../../../../services/core/src/app/desktop-lifecycle/macos-termination.mjs';
import {installQuitMenu} from '../../../../services/core/src/app/desktop-lifecycle/menu.mjs';
import type {AssetValue, DesktopPlugin, HostOperation} from '../../../../services/core/src/app/electron-protocol.mjs';
import type {ElectronCoreHost, ElectronCoreProcess} from './electron-core-process.js';
import {developmentRendererOrigin, developmentRendererResponse} from './development-renderer.js';
import {ElectronUpdaterAdapter} from './electron-updater.js';

/** Physical Electron APIs stay in main. This object registers the exact finite
 * bootstrap capabilities; renderer access needs its separate command adapters. */
export class ElectronCoreMainHost implements ElectronCoreHost {
  private core: ElectronCoreProcess | undefined;
  private readonly plugins = new Map<DesktopPlugin, unknown>();
  private protocolInstalled = false;
  private updaterInstalled = false;
  private terminationInstalled = false;
  private releaseTermination: (() => void) | undefined;
  private menuInstalled = false;
  private readonly previousMenu = Menu.getApplicationMenu();
  private onWindowClosed: (() => void) | undefined;
  private readonly updaterError = (cause: Error) => this.report(cause.message);
  private readonly updater: ElectronUpdaterAdapter;
  constructor(private readonly window: BrowserWindow, private readonly assetRoot: string,
    private readonly receiveEvent: (name: string, bytes: Uint8Array) => void,
    readonly report: (message: string) => void, private readonly rendererServer?: string,
    beforeUpdateRelaunch?: () => Promise<void>,
    private readonly onRequestQuit?: () => Promise<void>) {
    if (rendererServer !== undefined) developmentRendererOrigin(rendererServer);
    this.updater = new ElectronUpdaterAdapter({
      ...(beforeUpdateRelaunch === undefined ? {} : {beforeRelaunch: beforeUpdateRelaunch}),
      onDownloadProgress: (token, chunkLength, totalBytes) => this.core?.sendUpdateProgress(token, chunkLength, totalBytes),
    });
  }
  attach(core: ElectronCoreProcess): void {
    if (this.core !== undefined) throw new Error('CORE_HOST_ALREADY_ATTACHED'); this.core = core;
    this.onWindowClosed = () => core.windowDestroyed();
    this.window.once('closed', this.onWindowClosed);
  }
  private backend(): ElectronCoreProcess {if (this.core === undefined) throw new Error('CORE_HOST_NOT_ATTACHED'); return this.core;}
  event(name: string, bytes: Uint8Array): void {this.receiveEvent(name, bytes);}
  private async requestQuit(): Promise<void> {
    if (this.onRequestQuit !== undefined) {
      await this.onRequestQuit();
      return;
    }
    await this.backend().requestQuit();
  }
  private readonly quitSurface = {
    emit: async () => {await this.requestQuit();},
    mainWindow: () => ({emit: async () => {await this.requestQuit();}}),
    report: (message: string) => this.report(message),
  };
  async execute(operation: HostOperation): Promise<unknown> {
    switch (operation.name) {
      case 'register-plugin': {
        if (this.plugins.has(operation.plugin)) throw new Error('CORE_PLUGIN_ALREADY_REGISTERED');
        const producers = {process: {exit: app.exit.bind(app), relaunch: app.relaunch.bind(app)}, dialog, 'clipboard-manager': clipboard, opener: shell};
        this.plugins.set(operation.plugin, producers[operation.plugin]); return;
      }
      case 'register-protocol':
        if (this.protocolInstalled) throw new Error('CORE_PROTOCOL_ALREADY_REGISTERED');
        protocol.handle(operation.scheme, async request => {
          if (this.rendererServer !== undefined) {
            const response = await developmentRendererResponse(request, this.rendererServer, (input, init) => net.fetch(String(input), init));
            if (response !== undefined) return response;
          }
          return this.backend().resource(request);
        }); this.protocolInstalled = true; return;
      case 'install-termination-guard':
        if (this.terminationInstalled) throw new Error('CORE_TERMINATION_ALREADY_REGISTERED');
        this.releaseTermination = installTerminationGuard(app, this.quitSurface); this.terminationInstalled = true; return;
      case 'install-quit-menu': {
        if (this.menuInstalled) throw new Error('CORE_QUIT_MENU_ALREADY_REGISTERED');
        const template: MenuItemConstructorOptions[] = [
          {label: app.name, submenu: [{role: 'about'}, {type: 'separator'}, {role: 'hide'}, {role: 'hideOthers'}, {role: 'unhide'},
            {type: 'separator'}, {role: 'quit', label: `Quit ${app.name}`}]},
          {role: 'fileMenu'}, {role: 'editMenu'}, {role: 'viewMenu'}, {role: 'windowMenu'},
        ];
        installQuitMenu(this.quitSurface, template, value => Menu.setApplicationMenu(Menu.buildFromTemplate(value)));
        this.menuInstalled = true; return;
      }
      case 'install-updater':
        if (this.updaterInstalled) throw new Error('CORE_UPDATER_ALREADY_REGISTERED');
        // Register the official Electron producer. Feed/verified-operation
        // adaptation remains separate; registration performs no update request.
        autoUpdater.on('error', this.updaterError); this.updaterInstalled = true; return;
      case 'application-update-check': return this.updater.check(operation.currentVersion);
      case 'application-update-download': return this.updater.download(operation.token);
      case 'application-update-install': return this.updater.install(operation.token, operation.bytes);
      case 'application-update-restart': return this.updater.restart();
      case 'window-show': if (this.window.isDestroyed()) throw new Error('CORE_WINDOW_DESTROYED'); this.window.show(); return;
      case 'window-focus': if (this.window.isDestroyed()) throw new Error('CORE_WINDOW_DESTROYED'); this.window.focus(); return;
      case 'resolve-asset': return this.asset(operation.path);
      case 'downloads-directory': return app.getPath('downloads');
      case 'reveal-items': for (const file of operation.paths) shell.showItemInFolder(file); return;
    }
    const unsupported: never = operation;
    throw new Error('CORE_HOST_OPERATION_UNSUPPORTED', {cause: unsupported});
  }
  private async asset(requestPath: string): Promise<AssetValue | null> {
    const decoded = decodeURIComponent(requestPath);
    if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.split('/').includes('..')) throw new Error('CORE_ASSET_PATH_DENIED');
    const root = await realpath(this.assetRoot), candidate = path.resolve(root, '.' + (decoded === '/' ? '/index.html' : decoded));
    if (!candidate.startsWith(root + path.sep)) throw new Error('CORE_ASSET_PATH_DENIED');
    let file: string;
    try {file = await realpath(candidate);} catch (cause) {if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return null; throw cause;}
    if (!file.startsWith(root + path.sep)) throw new Error('CORE_ASSET_PATH_DENIED');
    // Reuse the same Chromium file loader as the desktop shell, including MIME
    // detection. The controlled physical path is checked before any file read.
    const response = await net.fetch(pathToFileURL(file).href);
    if (!response.ok) throw new Error(`CORE_ASSET_READ_FAILED: HTTP ${response.status}`);
    return {bytes: new Uint8Array(await response.arrayBuffer()), mimeType: response.headers.get('content-type') ?? 'application/octet-stream',
      cspHeader: response.headers.get('content-security-policy')};
  }
  registrations(): readonly string[] {return [...this.plugins.keys(), ...(this.updaterInstalled ? ['updater'] : []), ...(this.protocolInstalled ? ['protocol'] : []),
    ...(this.terminationInstalled ? ['termination'] : []), ...(this.menuInstalled ? ['quit-menu'] : [])];}
  dispose(): void {
    if (this.protocolInstalled) {protocol.unhandle('ra-workbench-core'); this.protocolInstalled = false;}
    if (this.updaterInstalled) {autoUpdater.removeListener('error', this.updaterError); this.updaterInstalled = false;}
    this.updater.dispose();
    if (this.menuInstalled) {Menu.setApplicationMenu(this.previousMenu); this.menuInstalled = false;}
    this.releaseTermination?.(); this.releaseTermination = undefined; this.terminationInstalled = false;
    if (this.onWindowClosed !== undefined) {
      if (!this.window.isDestroyed()) this.window.removeListener('closed', this.onWindowClosed);
      this.onWindowClosed = undefined;
    }
    this.plugins.clear();
  }
}
