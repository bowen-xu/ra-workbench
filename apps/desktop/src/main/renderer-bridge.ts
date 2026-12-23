import {ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent} from 'electron';
import {randomUUID} from 'node:crypto';
import type {CommandReply} from '../../../../services/core/src/app/command-protocol.mjs';
import {desktopMacTrafficLightPosition, type DesktopCommandReply, type DesktopEvent, type DesktopOperationReply, type DesktopTrafficLightGeometry} from '../shared/desktop-protocol.js';
import type {ElectronCoreProcess} from './electron-core-process.js';
import {ElectronDesktopOperations} from './desktop-operations.js';

const channels = ['desktop:invoke', 'desktop:listen', 'desktop:window-hide', 'desktop:window-show', 'desktop:window-visible', 'desktop:window-zoom', 'desktop:window-traffic-light-geometry'] as const;
const text = (bytes: Uint8Array): string => new TextDecoder('utf-8', {fatal: true}).decode(bytes);
function rendererReply(reply: CommandReply): DesktopCommandReply {
  const identity = {requestId: reply.requestId, command: reply.command};
  if (!reply.ok) return {...identity, ok: false, error: reply.error.kind === 'declared'
    ? {kind: 'declared', json: text(reply.error.bytes)} : {kind: 'runtime', failure: reply.error.failure}};
  return {...identity, ok: true, result: reply.result.kind === 'json'
    ? {kind: 'json', json: text(reply.result.bytes)} : {kind: 'bytes', bytes: new Uint8Array(reply.result.bytes).buffer}};
}
/** One authorized main frame. Navigation replaces its Core resource scope;
 * a delayed request from the previous document cannot run in the replacement. */
export class ElectronRendererBridge {
  private generation = 0;
  private frame: Promise<string> | undefined;
  private readonly subscriptions = new Map<string, number>();
  private readonly listeners = new Map<string, string>();
  private readonly observers = new Map<string, Set<(event: DesktopEvent) => void>>();
  private readonly waiting = new Map<string, Set<{resolve(): void; reject(cause: unknown): void}>>();
  private localQuitFence: PromiseWithResolvers<'aborted' | 'stopped'> | undefined;
  private quitConfirmed = false;
  private disposed = false;
  private trafficLightGeometry: DesktopTrafficLightGeometry = {toolbarTop: 0, toolbarHeight: 36, zoomFactor: 1};
  private readonly operations: ElectronDesktopOperations;
  private readonly refreshTrafficLight = () => {this.setTrafficLightPosition(this.trafficLightGeometry);};
  constructor(
    private readonly window: BrowserWindow,
    private readonly core: Pick<ElectronCoreProcess, 'openWebview' | 'closeWebview' | 'invoke'>
      & {readonly activeQuit?: () => Promise<'aborted' | 'stopped'> | undefined},
    options?: {
      readonly onRelaunch?: () => Promise<void> | void;
      readonly rendererRoot?: string;
      readonly applicationRoot?: string;
    },
  ) {
    this.operations = new ElectronDesktopOperations(window, event => {this.authorize(event); return this.generation;}, options);
    ipcMain.handle('desktop:invoke', async (event, ...args: unknown[]) => {
      this.authorize(event); if (args.length !== 2 || typeof args[0] !== 'string' || typeof args[1] !== 'string') throw new Error('DESKTOP_IPC_INVALID');
      const command = args[0], json = args[1], generation = this.generation;
      const isQuit = command === 'confirm_app_quit';
      let quitFence: PromiseWithResolvers<'aborted' | 'stopped'> | undefined;
      if (isQuit) {
        quitFence = this.localQuitFence ??= Promise.withResolvers<'aborted' | 'stopped'>();
      } else if (await this.awaitQuitFence() === 'stopped') {
        // Core has cleanly stopped; never deliver a synthetic shutdown failure to a dying/reloading frame.
        return new Promise<DesktopCommandReply>(() => undefined);
      }
      let response: DesktopCommandReply;
      let quitSucceeded = false;
      try {
        const frame = await (this.frame ??= this.core.openWebview());
        this.authorize(event); if (generation !== this.generation) throw new Error('DESKTOP_FRAME_REPLACED');
        const reply = await this.core.invoke(frame, command, new TextEncoder().encode(json));
        this.authorize(event); if (generation !== this.generation) throw new Error('DESKTOP_FRAME_REPLACED');
        quitSucceeded = isQuit && reply.ok;
        response = rendererReply(reply);
      } catch (cause) {
        const source = cause instanceof Error ? cause : undefined;
        const code = source && 'code' in source && typeof source.code === 'string' ? source.code : 'DESKTOP_COMMAND_TRANSPORT_FAILED';
        const requestId = source && 'requestId' in source && typeof source.requestId === 'string' ? source.requestId : randomUUID();
        response = {requestId, command, ok: false, error: {kind: 'runtime', failure: {
          code, message: source?.message ?? code, phase: 'transport',
        }}};
      }
      if (isQuit) {
        if (quitSucceeded) {
          this.quitConfirmed = true;
          if (this.localQuitFence === quitFence) this.localQuitFence = undefined;
          quitFence?.resolve('stopped');
        } else {
          if (this.localQuitFence === quitFence) this.localQuitFence = undefined;
          quitFence?.resolve('aborted');
        }
        return response;
      }
      if (await this.awaitQuitFence() === 'stopped') {
        return new Promise<DesktopCommandReply>(() => undefined);
      }
      return response;
    });
    ipcMain.handle('desktop:listen', (event, ...args: unknown[]) => {
      this.authorize(event); const name = this.eventName(args), token = randomUUID();
      this.listeners.set(token, name); this.subscriptions.set(name, (this.subscriptions.get(name) ?? 0) + 1);
      for (const pending of this.waiting.get(name) ?? []) pending.resolve(); this.waiting.delete(name); return token;
    });
    ipcMain.on('desktop:unlisten', this.unlisten);
    ipcMain.handle('desktop:window-hide', (event, ...args: unknown[]) => this.windowOperation(event, () => {this.noArguments(args); this.window.hide();}));
    ipcMain.handle('desktop:window-show', (event, ...args: unknown[]) => this.windowOperation(event, () => {this.noArguments(args); this.window.show(); this.window.focus();}));
    ipcMain.handle('desktop:window-visible', (event, ...args: unknown[]) => this.windowOperation(event, () => {this.noArguments(args); return this.window.isVisible();}));
    ipcMain.handle('desktop:window-zoom', (event, ...args: unknown[]) => this.windowOperation(event, () => {
      const factor = args[0];
      if (args.length !== 1 || typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.5 || factor > 2) throw new Error('DESKTOP_ZOOM_INVALID');
      this.window.webContents.setZoomFactor(factor);
      this.setTrafficLightPosition({toolbarTop: 0, toolbarHeight: 36, zoomFactor: factor});
    }));
    ipcMain.handle('desktop:window-traffic-light-geometry', (event, ...args: unknown[]) => this.windowOperation(event, () => {
      const geometry = args[0];
      if (args.length !== 1 || !this.isTrafficLightGeometry(geometry)) throw new Error('DESKTOP_TRAFFIC_LIGHT_GEOMETRY_INVALID');
      this.setTrafficLightPosition(geometry);
    }));
    window.webContents.on('did-start-navigation', this.navigation);
    window.on('resize', this.refreshTrafficLight);
    window.on('maximize', this.refreshTrafficLight);
    window.on('unmaximize', this.refreshTrafficLight);
    window.on('enter-full-screen', this.refreshTrafficLight);
    window.on('leave-full-screen', this.refreshTrafficLight);
    window.on('show', this.refreshTrafficLight);
    window.on('close', this.closeRequested);
    window.once('closed', this.closed);
  }
  private windowOperation<T>(event: IpcMainInvokeEvent, operation: () => T): DesktopOperationReply<T> {
    this.authorize(event);
    try {return {ok: true, value: operation()};} catch (cause) {
      const source = cause instanceof Error ? cause : undefined;
      const code = source && 'code' in source && typeof source.code === 'string' ? source.code
        : source && /^[A-Z][A-Z0-9_]+$/u.test(source.message) ? source.message : 'DESKTOP_WINDOW_OPERATION_FAILED';
      return {ok: false, error: {code, message: source?.message ?? code, requestId: randomUUID()}};
    }
  }
  private isTrafficLightGeometry(value: unknown): value is DesktopTrafficLightGeometry {
    return value !== null && typeof value === 'object'
      && 'toolbarTop' in value && typeof value.toolbarTop === 'number' && Number.isFinite(value.toolbarTop)
      && value.toolbarTop >= -100 && value.toolbarTop <= 200
      && 'toolbarHeight' in value && typeof value.toolbarHeight === 'number' && Number.isFinite(value.toolbarHeight)
      && value.toolbarHeight >= 1 && value.toolbarHeight <= 200
      && 'zoomFactor' in value && typeof value.zoomFactor === 'number' && Number.isFinite(value.zoomFactor)
      && value.zoomFactor >= 0.5 && value.zoomFactor <= 2;
  }
  private setTrafficLightPosition(geometry: DesktopTrafficLightGeometry): void {
    this.trafficLightGeometry = geometry;
    const setPosition = (this.window as BrowserWindow & {setWindowButtonPosition?: (position: {x: number; y: number}) => void}).setWindowButtonPosition;
    setPosition?.call(this.window, desktopMacTrafficLightPosition(geometry));
  }
  /** Main-only observer used by bounded Electron acceptance harnesses. It
   * observes the same event bytes before they are forwarded to the renderer;
   * production renderer capabilities remain unchanged. */
  observe(name: string, listener: (event: DesktopEvent) => void): () => void {
    const current = this.observers.get(name) ?? new Set<(event: DesktopEvent) => void>();
    current.add(listener); this.observers.set(name, current);
    return () => {const values = this.observers.get(name); if (!values) return; values.delete(listener); if (values.size === 0) this.observers.delete(name);};
  }
  private authorize(event: IpcMainEvent | IpcMainInvokeEvent): void {
    if (this.disposed || this.window.isDestroyed() || event.sender !== this.window.webContents
      || event.senderFrame === null || event.senderFrame !== this.window.webContents.mainFrame
      || event.senderFrame.origin !== 'ra-workbench://app') throw new Error('DESKTOP_IPC_DENIED');
  }
  private noArguments(args: readonly unknown[]) {if (args.length !== 0) throw new Error('DESKTOP_IPC_INVALID');}
  private eventName(args: readonly unknown[]): string {
    if (args.length !== 1 || typeof args[0] !== 'string' || !/^[A-Za-z0-9:/_-]+$/u.test(args[0])) throw new Error('DESKTOP_EVENT_INVALID'); return args[0];
  }
  private readonly unlisten = (event: IpcMainEvent, ...args: unknown[]) => {
    try {this.authorize(event); if (args.length !== 1 || typeof args[0] !== 'string') return;
      const name = this.listeners.get(args[0]); if (name === undefined) return;
      this.listeners.delete(args[0]); const count = this.subscriptions.get(name) ?? 0;
      if (count <= 1) this.subscriptions.delete(name); else this.subscriptions.set(name, count - 1);
    } catch {/* A late unlisten from a destroyed/replaced frame has no authority. */}
  };
  /** Main-only readiness; this adds no preload or renderer operation. */
  hasSubscription(name: string): boolean {
    return !this.disposed
      && !this.window.isDestroyed()
      && this.window.webContents.mainFrame.origin === 'ra-workbench://app'
      && this.subscriptions.has(name);
  }
  whenSubscribed(name: string): Promise<void> {
    if (this.disposed || this.window.isDestroyed()) return Promise.reject(new Error('DESKTOP_BRIDGE_DISPOSED'));
    if (this.subscriptions.has(name)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const pending = this.waiting.get(name) ?? new Set(); pending.add({resolve, reject}); this.waiting.set(name, pending);
    });
  }
  private currentQuit(): Promise<'aborted' | 'stopped'> | undefined {
    if (this.quitConfirmed) return Promise.resolve('stopped');
    return this.localQuitFence?.promise ?? this.core.activeQuit?.();
  }
  private async awaitQuitFence(): Promise<'proceed' | 'stopped'> {
    while (true) {
      const quit = this.currentQuit();
      if (quit === undefined) return 'proceed';
      const outcome = await quit;
      if (outcome === 'stopped') return 'stopped';
    }
  }
  publish(name: string, bytes: Uint8Array): void {
    if (this.disposed || this.currentQuit() !== undefined || this.window.isDestroyed()
      || this.window.webContents.mainFrame.origin !== 'ra-workbench://app') return;
    const event = {event: name, json: text(bytes)};
    for (const observer of this.observers.get(name) ?? []) try {observer(event);} catch {/* Acceptance observers cannot block the renderer event port. */}
    if (!this.subscriptions.has(name)) return;
    this.window.webContents.send('desktop:event', event);
  }
  private reset(): void {
    for (const pending of this.waiting.values()) for (const waiter of pending) waiter.reject(new Error('DESKTOP_FRAME_REPLACED'));
    this.waiting.clear();
    this.generation++; this.subscriptions.clear(); this.listeners.clear();
    const frame = this.frame; this.frame = undefined;
    if (frame !== undefined) void frame.then(id => this.core.closeWebview(id), () => undefined);
  }
  private readonly navigation = (_event: Electron.Event, _url: string, inPlace: boolean, main: boolean) => {if (main && !inPlace) this.reset();};
  private readonly closeRequested = (event: Electron.Event) => {event.preventDefault(); this.publish('desktop-window-close-request', new TextEncoder().encode('null'));};
  private readonly closed = () => this.reset();
  dispose(): void {
    if (this.disposed) return; this.disposed = true; this.reset();
    if (this.localQuitFence !== undefined) {
      const fence = this.localQuitFence;
      this.localQuitFence = undefined;
      fence.resolve('stopped');
    }
    this.operations.dispose();
    this.observers.clear();
    for (const channel of channels) ipcMain.removeHandler(channel);
    ipcMain.removeListener('desktop:unlisten', this.unlisten);
    if (!this.window.isDestroyed()) {
      this.window.webContents.removeListener('did-start-navigation', this.navigation);
      this.window.removeListener('resize', this.refreshTrafficLight);
      this.window.removeListener('maximize', this.refreshTrafficLight);
      this.window.removeListener('unmaximize', this.refreshTrafficLight);
      this.window.removeListener('enter-full-screen', this.refreshTrafficLight);
      this.window.removeListener('leave-full-screen', this.refreshTrafficLight);
      this.window.removeListener('show', this.refreshTrafficLight);
      this.window.removeListener('close', this.closeRequested); this.window.removeListener('closed', this.closed);
    }
  }
}
