import type {AppStoreApplication} from './application.mts';
import type {ModelTransformSource} from '../plugin-data/model-transforms.mts';
import type {WorkspaceContextSource} from '../agent/workspace-context.mts';
import type {WorkspaceResourceSource} from '../agent/workspace-resources.mts';
import type {RetrievalTraceSource} from '../agent/retrieval-context.mts';
import type {ContextCatalogSource} from '../agent/context-catalog.mts';
import type {ExecutionWorkspaceSource} from '../agent/execution-workspace-capture.mts';
import type {StartupRecoveryHook} from './migration-execution.mts';
import type {ProjectionRuntime} from '../notes/projection-functions.mts';
import type {ConnectionFactory} from './connection.mts';
import {RuntimeEvents} from '../runtime-events.mts';
import {EditorBarrier} from '../agent/text-tools/editor-barrier.mts';
import {DeliveryTools} from '../agent/workspace-delivery-tool.mts';

import type {PluginData} from '../plugin-data/declaration.mts';
import type {PluginSystemDocument} from '../plugin-data/system-documents.mts';
import type {TextResourceProviders} from '../plugin-data/text-resources.mts';
import type {ContextSourceProviders} from '../agent/context-session/source-providers.mts';
import type {SessionKindProviders} from '../agent/session-kinds.mts';
import type {AiTaskProviders} from '../ai/task-providers.mts';
import type {PluginToolSource} from '../agent/plugin-tools.mts';
export type {PluginToolSource} from '../agent/plugin-tools.mts';
export type {ContextSourceProviders} from '../agent/context-session/source-providers.mts';
export type {SessionKindProviders} from '../agent/session-kinds.mts';
export type {AiTaskProviders} from '../ai/task-providers.mts';

export interface AppStorePaths {readonly dataDirectory: string; readonly agentConfigurationDirectory: string;}
/** Evidence from the same startup package selection as sessionKinds. */
export interface SessionKindInventory {readonly complete: boolean; readonly conflicts: readonly string[]}
/** Original App-selected typed providers. No resolver or runtime owner lives here. */
export interface AppStoreSources {
  readonly modelTransforms?: ModelTransformSource;
  /** App-owned physical library/runtime selection; never a plugin capability. */
  readonly sqlConnectionFactory?: ConnectionFactory;
  /** Borrowed App owner; it must outlive every connection and projection callback. */
  readonly noteProjectionRuntime?: ProjectionRuntime;
  workspaceContextSource?: WorkspaceContextSource;
  workspaceResourceSource?: WorkspaceResourceSource;
  retrievalTraceSource?: RetrievalTraceSource;
  contextCatalogSource: ContextCatalogSource;
  startupRecoveryHook?: StartupRecoveryHook;
  executionWorkspaceSource?: ExecutionWorkspaceSource;
  /** Readers for the kinds of context source the selected packages provide. */
  contextSourceProviders?: ContextSourceProviders;
  /** Kinds of submission the selected packages provide, with their instructions. */
  sessionKinds?: SessionKindProviders;
  sessionKindInventory?: SessionKindInventory;
  /** AI task providers declared by the packages selected for this run. */
  aiTasks?: AiTaskProviders;
  /** Agent tools declared by the packages selected for this run. */
  agentToolSource?: PluginToolSource;
  /** System documents and bundled skills declared by selected packages. */
  systemDocuments?: readonly PluginSystemDocument[];
  /** Editable text resources declared by selected packages. */
  textResources?: TextResourceProviders;
  /** Data of the packages selected for this run, migrated after Core's schema. */
  readonly pluginData?: readonly PluginData[];
  /** Whether this run's selected package discovery and data decoding completed. */
  readonly pluginDataSelectionComplete?: boolean;
  /** Whether this run's selected package discovery and manifest ID inspection completed. */
  readonly pluginIdentitySelectionComplete?: boolean;
  /** Selected manifest IDs that were not unique in the same discovery. */
  readonly pluginDataSelectionConflicts?: readonly string[];
}
export interface AppStorePorts extends AppStoreSources {
  readonly events: RuntimeEvents;
  readonly textEditors: EditorBarrier;
  readonly workspaceDeliveryTools: DeliveryTools;
}
export const AppStorePorts = {
  forApp(app: AppStoreApplication, sources: AppStoreSources): AppStorePorts {
    return AppStorePorts.withEvents(app.runtimeEvents, sources);
  },
  withEvents(events: RuntimeEvents, sources: AppStoreSources): AppStorePorts {
    return {...sources, events, textEditors: EditorBarrier.forEvents(events), workspaceDeliveryTools: DeliveryTools.forEvents(events)};
  },
};
