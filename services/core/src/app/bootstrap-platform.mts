// Finite Tauri App/Builder integration input from the original lib.rs run(). Electron assembly binds these operations centrally.
import type {AppStoreApplication} from '../storage/application.mts';
import type {RuntimeComposition, RuntimePluginPlatform} from './runtime-plugins.mts';
import type {QuitPlatform, RunEvent, QuitWindow} from './desktop-lifecycle.mts';
import type {activeCommandBindings} from './command-bindings.mts';
export interface StartupApplication extends AppStoreApplication, QuitPlatform {
  /** Same application resource/path/metadata handle consumed by the original physical adapters. */
  resolveResource(relative: string): string;
  developmentDirectory(): string;
  version(): string;
  manage<T>(owner: string, value: T): void;
  runtime: RuntimeComposition;
}
export interface WindowDestroyedEvent {kind: 'Destroyed' | 'Other'; window: QuitWindow}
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
