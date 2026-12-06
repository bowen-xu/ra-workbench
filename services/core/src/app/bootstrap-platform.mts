import type {WaitResourceTable} from '../agent/history-wait-commands.mts';
// Finite Tauri App/Builder integration input from the original lib.rs run(). Electron assembly binds these operations centrally.
import {NodeApplicationHandle,type AppHandle,type NodeApplicationOptions} from '../runtime/app-handle.mts';
import type {RuntimeComposition, RuntimePluginPlatform} from './runtime-plugins.mts';
import type {QuitPlatform, RunEvent, QuitWindow} from './desktop-lifecycle.mts';
import type {activeCommandBindings} from './command-bindings.mts';
import path from 'node:path';
import {PluginNativeOperationService} from '../runtime-plugins/host-operations/service.mts';
import {executePluginNativeOperation} from '../runtime-plugins/host-operations/executor.mts';
import {PluginCacheService} from '../runtime-plugins/cache/service.mts';
import {PluginCacheStore} from '../runtime-plugins/cache/store.mts';
export interface StartupApplication extends AppHandle, Omit<QuitPlatform, 'emit'> {
  /** Same application resource/path/metadata handle consumed by the original physical adapters. */
  resolveResource(relative: string): string;
  developmentDirectory(): string;
  version(): string;
  runtime: RuntimeComposition;
}
export type WindowDestroyedEvent = {kind: 'Destroyed'; window: QuitWindow & {readonly resources: WaitResourceTable}} | {kind: 'Other'; window: QuitWindow};
/** Matches the original blocking application run: resolve only after the final
 * application exit, so startup-owned SQL and recurring tasks remain live. */
export interface DesktopApplication {run(onEvent: (app: StartupApplication, event: RunEvent) => void | Promise<void>): Promise<void>}
export interface DesktopBuilder {
  plugin(name: 'process' | 'dialog' | 'clipboard-manager' | 'opener'): DesktopBuilder;
  onWindowEvent(handler: (event: WindowDestroyedEvent) => void | Promise<void>): DesktopBuilder;
  setup(handler: (app: StartupApplication) => Promise<void>): DesktopBuilder;
  invokeHandler(bindings: ReturnType<typeof activeCommandBindings>): DesktopBuilder;
  build(context: unknown): Promise<DesktopApplication>;
}
export interface DesktopBootstrapPlatform {
  readonly runtimePluginPlatform: RuntimePluginPlatform;
  defaultContext(): unknown;
  defaultBuilder(runtime: RuntimeComposition): DesktopBuilder;
  configureDevelopmentContext(context: unknown): Promise<unknown>;
  createDevelopmentWindow(app: StartupApplication): Promise<void>;
  installTerminationGuard(app: StartupApplication): Promise<void>;
  installQuitMenu(app: StartupApplication): Promise<void>;
  installOfficialUpdater(app: StartupApplication): Promise<void>;
  startDevelopmentApiHost(app: StartupApplication): Promise<void>;
}

/** Node assembly of the same application handle and the three existing runtime plugin owners. */
export function createStartupApplication(options:NodeApplicationOptions,runtime:RuntimeComposition,platform:QuitPlatform):StartupApplication{
  class StartupNodeApplication extends NodeApplicationHandle implements StartupApplication{
    readonly runtime=runtime;
    async prepareDatabaseShutdown(){await this.tryState('BootstrapResources')?.stopBackground();}
    mainWindow(){return platform.mainWindow();}
    exit(code:number){platform.exit(code);}
    report(message:string){platform.report(message);}
  }
  const app=new StartupNodeApplication(options);
  const nativeOperations = new PluginNativeOperationService();
  nativeOperations.setExecutor(executePluginNativeOperation);
  // Plugin caches are disposable and stay outside the data directory (ADR 0018).
  const pluginCache = new PluginCacheService({store: new PluginCacheStore({root: path.join(options.paths.cache, 'plugins')}), catalog: runtime.catalog});
  app.manage('RuntimePluginCatalog',runtime.catalog);
  app.manage('NativePreviewService',runtime.nativePreview);
  app.manage('LiteratureTraceService',runtime.literatureTrace);
  app.manage('PluginDataService',runtime.pluginData);
  app.manage('PluginNativeOperationService',nativeOperations);
  app.manage('PluginCacheService',pluginCache);
  return app;
}
