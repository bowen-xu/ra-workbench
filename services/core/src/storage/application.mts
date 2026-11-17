import type {RuntimeEvents} from '../runtime-events.mts';
/** Finite replacement of the original desktop AppHandle at its real bootstrap call. */
export interface AppStoreApplication {
  readonly identifier: string;
  readonly isDebugBuild: boolean;
  readonly usesDevelopmentData: boolean;
  appDataDirectory(): string | Promise<string>;
  appConfigurationDirectory(): string | Promise<string>;
  readonly runtimeEvents: RuntimeEvents;
}
