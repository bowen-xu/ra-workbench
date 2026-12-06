// Node owner of the original desktop application paths, event transport and managed services.
import path from 'node:path';
import type {BootstrapResources} from '../app/bootstrap-resources.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RuntimeEvents} from '../runtime-events.mts';
import type {AppStoreApplication} from '../storage/application.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {AgentModelResolver} from '../ai/agent-configuration.mts';
import type {EmbeddingAccess} from '../ai/embedding.mts';
import type {AgentSessionService} from '../agent/service.mts';
import type {SqliteConversationCatalog} from '../agent/repository/catalog.mts';
import type {WritingSubmissionService} from '../agent/writing-submission.mts';
import type {AgentChatGptAuthentication} from '../agent/authentication/index.mts';
import type {HookConsentService} from '../agent/compaction-hook-commands.mts';
import type {JsonCredentialStore} from '../ai/credential.mts';
import type {CodexAppServerManager} from '../ai/codex-app-server.mts';
import type {AiRunManager} from '../ai/run-manager/lifecycle.mts';
import type {WordExplanationManager} from '../ai/word-explanation.mts';
import type {DoclingServiceManager} from '../docling/manager.mts';
import type {ApplicationUpdate} from '../application-update.mts';
import type {ContentGcManager} from '../content/gc-manager.mts';
import type {NoteExportAssetReader,NoteIndexManager,NoteTransferManager,NoteAssetManager} from '../notes/index.mts';
import type {NoteExportJobs} from '../note-export/index.mts';
import type {CompileManager} from '../compile-activity.mts';
import type {PaperAnalysisWorkflowManager} from '../runtime-plugins/literature-analysis/manager.mts';
import type {SemanticIndexManager} from '../runtime-plugins/literature-index/manager.mts';
import type {ConceptRetrievalManager} from '../runtime-plugins/literature-retrieval/manager.mts';
import type {ResearchExportManager} from '../runtime-plugins/literature-export/manager.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import type {PluginDataService} from '../plugin-data/service.mts';
import type {NativePreviewService} from '../runtime-plugins/native/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import type {BrowserConnector} from '../browser-connector/index.mts';
import type {PluginNativeOperationService} from '../runtime-plugins/host-operations/service.mts';
import type {PluginCacheService} from '../runtime-plugins/cache/service.mts';

/** Same unique owners registered by the original bootstrap; no renderer-controlled registry. */
export interface ApplicationServices {
  BootstrapResources:BootstrapResources;
  AppStore:AppStore;AgentSessionService:AgentSessionService;SqliteConversationCatalog:SqliteConversationCatalog;
  WritingSubmissionService:WritingSubmissionService;AgentModelResolver:AgentModelResolver;AgentChatGptAuthentication:AgentChatGptAuthentication;
  HookConsentService:HookConsentService;EmbeddingAccess:EmbeddingAccess;JsonCredentialStore:JsonCredentialStore;
  CodexAppServerManager:CodexAppServerManager;DoclingServiceManager:DoclingServiceManager;WordExplanationManager:WordExplanationManager;
  ApplicationUpdate:ApplicationUpdate;AiRunManager:AiRunManager;PaperAnalysisWorkflowManager:PaperAnalysisWorkflowManager;
  SemanticIndexManager:SemanticIndexManager;ConceptRetrievalManager:ConceptRetrievalManager;ResearchExportManager:ResearchExportManager;
  ContentGcManager:ContentGcManager;CompileManager:CompileManager;NoteExportAssetReader:NoteExportAssetReader;
  NoteIndexManager:NoteIndexManager;NoteTransferManager:NoteTransferManager;NoteAssetManager:NoteAssetManager;NoteExportJobs:NoteExportJobs;
  RuntimePluginCatalog:RuntimePluginCatalog;PluginDataService:PluginDataService;PluginNativeOperationService:PluginNativeOperationService;NativePreviewService:NativePreviewService;LiteratureTraceService:LiteratureTraceService;PluginCacheService:PluginCacheService;BrowserConnector:BrowserConnector;
}
export interface AppHandle extends AppStoreApplication {
  appDataDirectory():string;appConfigurationDirectory():string;appConfigDirectory():string;appCacheDirectory():string;
  homeDirectory():string;resolveResource(relative:string):string;developmentDirectory():string;version():string;
  emit(name:string,payload:JsonValue):Promise<void>;
  manage<K extends keyof ApplicationServices>(owner:K,value:ApplicationServices[K]):void;
  state<K extends keyof ApplicationServices>(owner:K):ApplicationServices[K];
  tryState<K extends keyof ApplicationServices>(owner:K):ApplicationServices[K]|null;
}
export interface ApplicationPaths {readonly data:string;readonly configuration:string;readonly cache:string;readonly home:string;readonly resources:string;readonly development:string}
export interface NodeApplicationOptions {
  readonly identifier:string;readonly version:string;readonly isDebugBuild:boolean;readonly usesDevelopmentData:boolean;
  readonly paths:ApplicationPaths;readonly runtimeEvents:RuntimeEvents;
}
export class ApplicationHandleError extends Error {
  constructor(readonly code:'APP_PATH_INVALID'|'APP_RESOURCE_PATH_INVALID'|'APP_STATE_MISSING'|'APP_STATE_ALREADY_MANAGED',readonly owner:string){super(`${code}: ${owner}`);this.name='ApplicationHandleError';}
}
/** The lifecycle assembly owns disposal; this handle retains the exact registered instances. */
export class NodeApplicationHandle implements AppHandle {
  readonly identifier:string;readonly isDebugBuild:boolean;readonly usesDevelopmentData:boolean;readonly runtimeEvents:RuntimeEvents;
  readonly #paths:ApplicationPaths;readonly #version:string;readonly #owners:Partial<ApplicationServices>={};
  constructor(options:NodeApplicationOptions){
    const paths={...options.paths};for(const [name,value] of Object.entries(paths)){if(value.includes('\0')||!path.isAbsolute(value))throw new ApplicationHandleError('APP_PATH_INVALID',name);}
    this.#paths=Object.freeze(paths);this.#version=options.version;this.identifier=options.identifier;this.isDebugBuild=options.isDebugBuild;this.usesDevelopmentData=options.usesDevelopmentData;this.runtimeEvents=options.runtimeEvents;
  }
  appDataDirectory():string{return this.#paths.data;}
  appConfigurationDirectory():string{return this.#paths.configuration;}
  appConfigDirectory():string{return this.appConfigurationDirectory();}
  appCacheDirectory():string{return this.#paths.cache;}
  homeDirectory():string{return this.#paths.home;}
  developmentDirectory():string{return this.#paths.development;}
  version():string{return this.#version;}
  resolveResource(relative:string):string{
    if(relative.includes('\0')||path.isAbsolute(relative))throw new ApplicationHandleError('APP_RESOURCE_PATH_INVALID','resource');
    const resolved=path.resolve(this.#paths.resources,relative),within=path.relative(this.#paths.resources,resolved);
    if(within==='..'||within.startsWith('..'+path.sep)||path.isAbsolute(within))throw new ApplicationHandleError('APP_RESOURCE_PATH_INVALID','resource');return resolved;
  }
  emit(name:string,payload:JsonValue):Promise<void>{return this.runtimeEvents.emit(name,payload);}
  manage<K extends keyof ApplicationServices>(owner:K,value:ApplicationServices[K]):void{if(this.#owners[owner]!==undefined)throw new ApplicationHandleError('APP_STATE_ALREADY_MANAGED',owner);this.#owners[owner]=value;}
  state<K extends keyof ApplicationServices>(owner:K):ApplicationServices[K]{const value=this.#owners[owner];if(value===undefined)throw new ApplicationHandleError('APP_STATE_MISSING',owner);return value;}
  tryState<K extends keyof ApplicationServices>(owner:K):ApplicationServices[K]|null{return this.#owners[owner]??null;}
}
