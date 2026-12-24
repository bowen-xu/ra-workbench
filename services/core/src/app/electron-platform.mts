import {randomUUID} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimeEvents} from '../runtime-events.mts';
import {HistoryWaitResource, type HistoryWaitWebview, type WaitResourceTable} from '../agent/history-wait-commands.mts';
import type {ApplicationUpdatePlatform} from '../application-update/platform.mts';
import {ElectronUpdatePlatform} from './electron-update-platform.mts';
import type {CommandContext} from './command-context.mts';
import {dispatchCoreCommand} from './command-dispatch.mts';
import {electronCommandPorts} from './electron-command-ports.mts';
import {createStartupApplication, type DesktopBootstrapPlatform, type DesktopBuilder, type StartupApplication, type WindowDestroyedEvent} from './bootstrap-platform.mts';
import {confirmAppQuit, type RunEvent, type QuitWindow} from './desktop-lifecycle.mts';
import {decodeAsset, decodeFailure, failure, headerPairs, headers, identifier, record, type DesktopInitialization, type HostOperation} from './electron-protocol.mts';

export interface UtilityPort {postMessage(value: unknown): void}
class WindowResources implements WaitResourceTable {
  private readonly values = new Map<number, object>(); private next = 1;
  readonly lifetime = new AbortController();
  entries() {return this.values.entries();}
  add(value: object) {if (this.next > 0xffff_ffff) throw new Error('CORE_RESOURCE_ID_EXHAUSTED'); const id = this.next++; this.values.set(id, value); return id;}
  get(id: number) {return this.values.get(id);}
  take(id: number) {const value = this.values.get(id); this.values.delete(id); return value;}
  close() {
    if (!this.lifetime.signal.aborted) this.lifetime.abort();
    for (const value of this.values.values()) if (value instanceof HistoryWaitResource) value.cancel();
    this.values.clear();
  }
}
interface Pending {resolve(value: unknown): void; reject(cause: unknown): void}

/** Main owns Electron objects; the utility owns the original Core and every
 * command function. A confirmed exit resolves run only after original shutdown. */
export class ElectronCorePlatform implements DesktopBootstrapPlatform {
  private readonly pending = new Map<string, Pending>();
  private readonly registration: Promise<unknown>[] = [];
  private readonly ended = Promise.withResolvers<void>();
  private readonly windowResources = new WindowResources();
  private readonly webviews = new Map<string, WindowResources>();
  private readonly quitReplies = new Set<Promise<void>>();
  private updater: ApplicationUpdatePlatform | undefined;
  private readonly window: QuitWindow & {resources: WaitResourceTable};
  private windowExists = true;
  private application: StartupApplication | undefined;
  private onRunEvent: ((app: StartupApplication, event: RunEvent) => void | Promise<void>) | undefined;
  private onWindowEvent: ((event: WindowDestroyedEvent) => void | Promise<void>) | undefined;
  private resourceHandler: ((request: Request) => Response | Promise<Response>) | undefined;
  private confirming: Promise<void> | undefined;
  private disposing = false;
  private runtime: Parameters<DesktopBootstrapPlatform['defaultBuilder']>[0] | undefined;
  private readonly events: RuntimeEvents;
  readonly runtimePluginPlatform;
  private readonly commandPorts;

  constructor(private readonly port: UtilityPort, private readonly options: DesktopInitialization) {
    this.commandPorts = electronCommandPorts(operation => this.host(operation));
    this.events = new RuntimeEvents((name, payload) => this.port.postMessage({kind: 'event', name, bytes: new Uint8Array(encodeJsonValue(payload))}));
    this.window = {resources: this.windowResources, emit: (name, payload) => this.events.emit(name, payload),
      show: async () => {await this.host({name: 'window-show'});}, focus: async () => {await this.host({name: 'window-focus'});}};
    this.runtimePluginPlatform = {
      protocol: {handle: (scheme: string, handler: (request: Request) => Response | Promise<Response>) => {
        if (scheme !== 'ra-workbench-core' || this.resourceHandler !== undefined) throw new Error('CORE_RESOURCE_HANDLER_INVALID');
        this.resourceHandler = handler; this.registration.push(this.host({name: 'register-protocol', scheme}));
      }},
      resourceDirectory: async () => options.paths.resources, appDataDirectory: async () => options.paths.data,
      resolveAsset: async (path: string, https: boolean) => decodeAsset(await this.host({name: 'resolve-asset', path, https})),
      configuredHeaders: undefined,
      report: (message: string) => this.report(message),
    };
  }
  /** Register the Core-owned retained update producer when its full signed
   * download/install adapter is available. Electron registration is insufficient. */
  connectUpdater(updater: ApplicationUpdatePlatform): void {
    if (this.updater !== undefined) throw new Error('CORE_UPDATER_ALREADY_CONNECTED');
    this.updater = updater;
  }
  private commandContext(app: StartupApplication, resources: WindowResources): CommandContext {
    const platform = this;
    const webview: HistoryWaitWebview = {resources, windowResources: this.windowResources};
    const dictionary = app.tryState('DictionaryManager')?.assets ?? this.commandPorts.dictionary;
    return {...this.commandPorts, dictionary, application: app, webview, webviewLifetime: resources.lifetime.signal,
      get updates() {
        if (platform.updater === undefined) throw Object.assign(new Error('CORE_UPDATER_PLATFORM_NOT_CONNECTED'), {code: 'CORE_UPDATER_PLATFORM_NOT_CONNECTED'});
        return platform.updater;
      },
      confirmQuit: () => this.confirmQuit(app),
    };
  }
  private confirmQuit(app: StartupApplication): Promise<void> {
    const quit = this.confirming ??= confirmAppQuit(app, {sessions: app.state('AgentSessionService'),
      pluginData: app.runtime.pluginData, browserConnector: app.state('BrowserConnector'), store: app.state('AppStore')});
    void quit.catch(() => {if (this.confirming === quit) this.confirming = undefined;});
    return quit;
  }
  private host(operation: HostOperation): Promise<unknown> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {this.pending.set(id, {resolve, reject});
      try {this.port.postMessage({kind: 'host', id, operation});} catch (cause) {this.pending.delete(id); reject(cause);}});
  }
  report(message: string) {this.port.postMessage({kind: 'report', message});}
  defaultContext(): unknown {return null;}
  async configureDevelopmentContext(context: unknown): Promise<unknown> {
    if (process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE === '1') return context;
    throw new Error('CORE_ELECTRON_DEVELOPMENT_HOST_NOT_CONNECTED');
  }
  async createDevelopmentWindow(): Promise<void> {
    if (process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE === '1') return;
    throw new Error('CORE_ELECTRON_DEVELOPMENT_HOST_NOT_CONNECTED');
  }
  async startDevelopmentApiHost(): Promise<void> {
    if (process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE === '1') return;
    throw new Error('CORE_ELECTRON_DEVELOPMENT_HOST_NOT_CONNECTED');
  }
  async installTerminationGuard() {await this.host({name: 'install-termination-guard'});}
  async installQuitMenu() {await this.host({name: 'install-quit-menu'});}
  async installOfficialUpdater() {await this.host({name: 'install-updater'}); this.connectUpdater(new ElectronUpdatePlatform(operation => this.host(operation), this.options.version, status => this.events.emit('application-update-status', status as unknown as import('@research-assistant/workbench-backend-sdk/json-wire').JsonValue)));}
  defaultBuilder(runtime: Parameters<DesktopBootstrapPlatform['defaultBuilder']>[0]): DesktopBuilder {
    if (this.runtime !== undefined) throw new Error('CORE_BUILDER_ALREADY_CREATED'); this.runtime = runtime;
    let setup: ((app: StartupApplication) => Promise<void>) | undefined;
    let bindings: Parameters<DesktopBuilder['invokeHandler']>[0] | undefined;
    const builder: DesktopBuilder = {
      plugin: name => {this.registration.push(this.host({name: 'register-plugin', plugin: name})); return builder;},
      onWindowEvent: handler => {this.onWindowEvent = handler; return builder;},
      setup: handler => {setup = handler; return builder;},
      invokeHandler: value => {bindings = value; return builder;},
      build: async () => {
        await Promise.all(this.registration);
        if (setup === undefined || bindings === undefined || bindings.some(binding => typeof binding.handler !== 'function')) throw new Error('CORE_BUILDER_INCOMPLETE');
        const app = createStartupApplication({...this.options, runtimeEvents: this.events}, runtime, {
          emit: (name, payload) => this.events.emit(name, payload), mainWindow: () => this.windowExists ? this.window : null,
          exit: code => {if (code !== 0) throw new Error('CORE_EXIT_CODE_INVALID'); this.ended.resolve();}, report: message => this.report(message),
        });
        this.application = app;
        await setup(app);
        app.tryState('DictionaryManager')?.setBundledAssets(this.commandPorts.dictionary);
        const commandNames = bindings.map(binding => binding.name);
        return {run: async handler => {
          this.onRunEvent = handler;
          if (!this.windowExists) await this.onWindowEvent?.({kind: 'Destroyed', window: this.window});
          this.port.postMessage({kind: 'ready', processId: process.pid, commandNames});
          await this.ended.promise;
        }};
      },
    };
    return builder;
  }
  async receive(value: unknown): Promise<void> {
    if (!record(value)) throw new Error('CORE_PORT_MESSAGE_INVALID');
    if (value.kind === 'host-result' && identifier(value.id)) {
      const pending = this.pending.get(value.id);
      if (pending === undefined) throw new Error('CORE_PORT_RESPONSE_UNKNOWN');
      this.pending.delete(value.id);
      if (value.ok === true) pending.resolve(value.value);
      else if (value.ok === false) {const error = decodeFailure(value.error); pending.reject(Object.assign(new Error(error.message), {code: error.code}));}
      else pending.reject(new Error('CORE_PORT_RESPONSE_INVALID'));
      return;
    }
    if (value.kind === 'update-progress' && typeof value.token === 'string' && typeof value.chunkLength === 'number'
      && (value.totalBytes === null || typeof value.totalBytes === 'number')) {
      if (this.updater instanceof ElectronUpdatePlatform) {
        this.updater.reportProgress(value.token, value.chunkLength, value.totalBytes);
      }
      return;
    }
    const app = this.application;
    if (value.kind === 'resource' && identifier(value.id) && typeof value.url === 'string' && typeof value.method === 'string') {
      if (this.resourceHandler === undefined) throw new Error('CORE_RESOURCE_HANDLER_MISSING');
      const response = await this.resourceHandler(new Request(value.url, {method: value.method, headers: headers(value.headers) as [string, string][]}));
      this.port.postMessage({kind: 'resource-result', id: value.id, status: response.status, headers: headerPairs(response.headers), bytes: new Uint8Array(await response.arrayBuffer())});
      return;
    }
    if (value.kind === 'window-destroyed') {
      this.windowExists = false;
      for (const resources of this.webviews.values()) resources.close();
      this.webviews.clear();
      if (this.onRunEvent !== undefined) await this.onWindowEvent?.({kind: 'Destroyed', window: this.window});
      return;
    }
    if (app === undefined || this.onRunEvent === undefined) throw new Error('CORE_NOT_READY');
    switch (value.kind) {
      case 'webview-open': {
        if (!identifier(value.id) || !identifier(value.webviewId) || !this.windowExists || this.webviews.has(value.webviewId)) break;
        this.webviews.set(value.webviewId, new WindowResources());
        this.port.postMessage({kind: 'webview-opened', id: value.id}); return;
      }
      case 'webview-close': {
        if (!identifier(value.webviewId)) break;
        this.webviews.get(value.webviewId)?.close(); this.webviews.delete(value.webviewId); return;
      }
      case 'command-invoke': {
        if (!identifier(value.id) || !identifier(value.webviewId) || typeof value.command !== 'string' || !(value.bytes instanceof Uint8Array)) break;
        const resources = this.webviews.get(value.webviewId);
        if (resources === undefined || !this.windowExists) throw new Error('CORE_WEBVIEW_UNAVAILABLE');
        const id = value.id, command = value.command, bytes = value.bytes;
        const reply = async () => {
          const result = await dispatchCoreCommand(this.commandContext(app, resources), id, command, bytes);
          if (!this.disposing || command === 'confirm_app_quit') {
            this.port.postMessage({kind: 'command-result', id, reply: result});
          }
        };
        const operation = reply();
        if (command === 'confirm_app_quit') this.quitReplies.add(operation);
        try {await operation;} finally {this.quitReplies.delete(operation);}
        return;
      }
      case 'ping': if (!identifier(value.id)) break; this.port.postMessage({kind: 'pong', id: value.id, processId: process.pid}); return;
      case 'exit-requested': await this.onRunEvent(app, {kind: 'ExitRequested', code: null, preventExit() {}}); return;
      case 'reopen': if (typeof value.hasVisibleWindows !== 'boolean') break; await this.onRunEvent(app, {kind: 'Reopen', hasVisibleWindows: value.hasVisibleWindows}); return;
      case 'confirm-quit': {
        if (!identifier(value.id)) break;
        const quit = this.confirmQuit(app);
        try {await quit;} catch (cause) {this.replyFailure(value.id, cause);}
        return;
      }
    }
    throw new Error('CORE_PORT_MESSAGE_INVALID');
  }
  private replyFailure(id: string, cause: unknown) {
    // Core shutdown failures are already safe, original diagnostics; retain their identity and message.
    this.port.postMessage({kind: 'quit-failed', id, error: failure(cause)});
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.allSettled(this.quitReplies);
    this.disposing = true;
    for (const resources of this.webviews.values()) resources.close(); this.webviews.clear();
    await this.runtime?.catalog[Symbol.asyncDispose]();
  }
}
