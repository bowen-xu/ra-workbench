import type {AppStoreApplication} from './application.mts';
import type {ModelTransformSource} from '../plugin-data/model-transforms.mts';
import type {WritingContextSource} from '../agent/writing-context.mts';
import type {WritingResourceSource} from '../agent/writing-resources.mts';
import type {PaperMetadataSource} from '../agent/paper-metadata.mts';
import type {RetrievalTraceSource} from '../agent/retrieval-context.mts';
import type {RetrievalPreviewSource} from '../runtime-plugins/literature-retrieval/source.mts';
import type {SemanticIndexSource} from '../runtime-plugins/literature-index/source.mts';
import type {PaperPortraitSource} from '../agent/paper-portrait.mts';
import type {ContextCatalogSource} from '../agent/context-catalog.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperGenerationSource} from '../ai/paper-generation-admission.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import type {PaperAnalysisSource} from '../ai/analysis-source.mts';
import type {WritingCompileFeedbackSource} from '../agent/compile-feedback.mts';
import type {WritingWorkspaceSource} from '../agent/writing-workspace.mts';
import type {WritingWorkspaceCompileSource} from '../agent/workspace-compile.mts';
import type {NativeNoteTraceBinding, CandidateRecoverySource} from './migration-execution.mts';
import type {ProjectionRuntime} from '../notes/projection-functions.mts';
import type {ConnectionFactory} from './connection.mts';
import {RuntimeEvents} from '../runtime-events.mts';
import {EditorBarrier} from '../agent/text-tools/editor-barrier.mts';
import {DeliveryTools} from '../agent/writing-delivery-tool.mts';

import type {PluginData} from '../plugin-data/declaration.mts';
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
  nativeNoteTrace?: NativeNoteTraceBinding;
  writingContextSource?: WritingContextSource;
  writingResourceSource?: WritingResourceSource;
  paperMetadataSource?: PaperMetadataSource;
  retrievalTraceSource?: RetrievalTraceSource;
  retrievalPreviewSource?: RetrievalPreviewSource;
  semanticIndexSource?: SemanticIndexSource;
  paperPortraitSource?: PaperPortraitSource;
  contextCatalogSource: ContextCatalogSource;
  generationPolicySource?: GenerationPolicySource;
  paperGenerationSource?: PaperGenerationSource;
  paperReadingSource?: PaperReadingSource;
  paperAnalysisSource?: PaperAnalysisSource;
  candidateRecoverySource?: CandidateRecoverySource;
  writingCompileFeedbackSource?: WritingCompileFeedbackSource;
  writingWorkspaceSource?: WritingWorkspaceSource;
  writingWorkspaceCompileSource?: WritingWorkspaceCompileSource;
  /** Readers for the kinds of context source the selected packages provide. */
  contextSourceProviders?: ContextSourceProviders;
  /** Kinds of submission the selected packages provide, with their instructions. */
  sessionKinds?: SessionKindProviders;
  sessionKindInventory?: SessionKindInventory;
  /** AI task providers declared by the packages selected for this run. */
  aiTasks?: AiTaskProviders;
  /** Agent tools declared by the packages selected for this run. */
  agentToolSource?: PluginToolSource;
  /** Data of the packages selected for this run, migrated after Core's schema. */
  readonly pluginData?: readonly PluginData[];
  /** Whether this run's selected package discovery and data decoding completed. */
  readonly pluginDataSelectionComplete?: boolean;
  /** Selected manifest IDs that were not unique in the same discovery. */
  readonly pluginDataSelectionConflicts?: readonly string[];
}
export interface AppStorePorts extends AppStoreSources {
  readonly events: RuntimeEvents;
  readonly textEditors: EditorBarrier;
  readonly writingDeliveryTools: DeliveryTools;
}
export const AppStorePorts = {
  forApp(app: AppStoreApplication, sources: AppStoreSources): AppStorePorts {
    return AppStorePorts.withEvents(app.runtimeEvents, sources);
  },
  withEvents(events: RuntimeEvents, sources: AppStoreSources): AppStorePorts {
    return {...sources, events, textEditors: EditorBarrier.forEvents(events), writingDeliveryTools: DeliveryTools.forEvents(events)};
  },
};
