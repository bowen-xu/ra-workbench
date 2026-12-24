import {BootstrapResources} from './bootstrap-resources.mts';
// Original apps/desktop/src-tauri/src/lib.rs run(), c54f796. Startup order and each unique service owner are preserved.
import {DEBUG_ASSERTIONS, DEVELOPMENT_DATA} from './development-build.mts';
import * as runtimePlugins from './runtime-plugins.mts';
import {sources} from './core-sources.mts';
import {start as startBrowserCapture} from './browser-capture.mts';
import {handleRunEvent} from './desktop-lifecycle.mts';
import {activeCommandBindings} from './command-bindings.mts';
import type {DesktopBootstrapPlatform, StartupApplication} from './bootstrap-platform.mts';
import type {AppStore} from '../storage/index.mts';
import {scheduleEngineIdleWarmup, validateRequiredEngine} from '../semantic-engine/index.mts';
import {schedulePluginBackendWorkerPrewarm} from '../plugin-data/plugin-backend-worker-host.mts';
import {ApplicationUpdate} from '../application-update.mts';
import {installDefaults} from '../agent/skills/bundled.mts';
import {SqliteSteeringStore} from '../agent/repository/steering.mts';
import {recoverOnStartup} from '../agent/repository/subtasks.mts';
import {pauseInterruptedActiveGoalsOnStartup} from '../agent/goal-state.mts';
import {AgentSessionService} from '../agent/service.mts';
import {syncPluginMcpServers} from '../agent/plugin-mcp-sync.mts';
import {SqliteConversationCatalog} from '../agent/repository/catalog.mts';
import {WorkspaceSubmissionService} from '../agent/workspace-submission.mts';
import {AgentChatGptAuthentication} from '../agent/authentication/index.mts';
import {HookConsentService} from '../agent/compaction-hook-commands.mts';
import {scheduleObjectRecovery} from '../agent/workspace-submission/workspace.mts';
import {JsonCredentialStore, CodexAppServerManager, AgentModelResolver, EmbeddingAccess, AiRunManager} from '../ai/index.mts';
import {WordExplanationManager} from '../ai/word-explanation.mts';
import {DoclingServiceManager, DoclingPreparation, scheduleStartupService} from '../docling/index.mts';
import {ContentGcManager, scheduleStartupMaintenance} from '../content/index.mts';
import {NoteExportAssetReader, NoteTransferManager, NoteAssetManager} from '../notes/index.mts';
import {NoteExportJobs} from '../note-export/index.mts';
import {DictionaryManager} from '../dictionary-manager.mts';
const STARTUP_TIMINGS = process.env.RESEARCH_ASSISTANT_STARTUP_TIMINGS === '1';
const startupStarted = performance.now();
function startupMark(name: string): void {if (STARTUP_TIMINGS) console.error(`[core-startup] ${name} ${(performance.now() - startupStarted).toFixed(1)}ms`);}
export async function run(platform: DesktopBootstrapPlatform): Promise<void> {
  await using resources = new BootstrapResources();
  let context = platform.defaultContext();
  if (DEBUG_ASSERTIONS && DEVELOPMENT_DATA) try {context = await platform.configureDevelopmentContext(context);} catch (cause) {throw new Error('failed to configure Workbench API test host', {cause});}
  const runtime = runtimePlugins.configure(platform.runtimePluginPlatform);
  const builder = platform.defaultBuilder(runtime).plugin('process').plugin('dialog').plugin('clipboard-manager').plugin('opener')
    .onWindowEvent(async event => {if (event.kind === 'Destroyed') await import('../agent/history-wait-commands.mts').then(module => module.closeWindow(event.window.resources));})
    .setup(app => setup(platform, app, runtime, resources)).invokeHandler(activeCommandBindings(process.platform));
  let app; try {app = await builder.build(context);} catch (cause) {throw new Error('failed to build Research Assistant', {cause});}
  startupMark('builder-built');
  resources.scheduleProjectionIdleWarmup();
  await app.run(handleRunEvent);
}
async function setup(platform: DesktopBootstrapPlatform, app: StartupApplication, runtime: runtimePlugins.RuntimeComposition, resources: BootstrapResources): Promise<void> {
  app.manage('BootstrapResources',resources);
  if (DEBUG_ASSERTIONS && DEVELOPMENT_DATA) await platform.createDevelopmentWindow(app);
  if (process.platform === 'darwin') {await platform.installTerminationGuard(app); await platform.installQuitMenu(app);}
  await platform.installOfficialUpdater(app);
  startupMark('platform-installed');
  app.manage('ApplicationUpdate', new ApplicationUpdate());
  const engineValidation = validateRequiredEngine().catch(cause => {throw String(cause);});
  await runtimePlugins.attachBundledPackages(runtime);
  startupMark('bundled-packages-attached');
  let store: AppStore;
  try {store = await resources.openStore(app, await runtimePlugins.attachPluginData(runtime, sources()));} catch (cause) {await engineValidation.catch(() => undefined); throw String(cause);}
  await engineValidation;
  startupMark('semantic-engine-validated');
  runtime.pluginData.attach(store);
  startupMark('store-opened');
  app.manage('BrowserConnector', await startBrowserCapture(app, store.clone(), runtime.pluginData));
  startupMark('browser-capture-started');
  await Promise.all([
    installDefaults(store.agentConfigurationDirectory(), store.systemDocuments()).catch(cause => {throw `无法初始化应用内置技能：${cause}`;}),
    SqliteSteeringStore.reconcileStartup(store).catch(cause => {throw `Agent steering startup reconciliation failed: ${cause}`;}),
  ]);
  startupMark('defaults-installed');
  startupMark('steering-reconciled');
  let guard; try {guard = await store.connection();} catch {/* Original optional connection. */}
  if (guard !== undefined) try {try {await recoverOnStartup(guard.raw);} catch (cause) {app.report(`Agent child-task startup reconciliation failed: ${cause}`);} try {await pauseInterruptedActiveGoalsOnStartup(guard.raw);} catch (cause) {app.report(`Agent goal startup reconciliation failed: ${cause}`);}} finally {await guard.close();}
  startupMark('startup-reconciliation-finished');
  startupMark('compile-cleanup-finished');
  let sessions; try {sessions = await AgentSessionService.fromAppStore(store);} catch (cause) {throw String(cause);}
  startupMark('sessions-opened');
  let credentials; try {credentials = await JsonCredentialStore.fromApp(app);} catch (cause) {throw String(cause);}
  // A package backend resolves its MCP credential the same way an approved
  // MCP server does, under its own handle (`mcp:plugin-backend/<plugin id>`).
  runtime.pluginData.setBackendCredentialResolver(credentials);
  startupMark('credentials-opened');
  // Installed and enabled packages that declare an Agent MCP server join the
  // same `agent/mcp.toml` document and approval regime as user-declared ones.
  try {
    await syncPluginMcpServers({catalog: runtime.catalog, store, sessions, credentials,
      pluginData: runtime.pluginData, ...(runtime.startupPackages === undefined ? {} : {packages: runtime.startupPackages}),
      report: message => app.report(message)});
    startupMark('plugin-mcp-synced');
  } catch (cause) {app.report(`插件 MCP 服务器同步失败：${cause instanceof Error ? cause.message : String(cause)}`);}
  let codex; try {codex = await CodexAppServerManager.fromApp(app);} catch (cause) {throw String(cause);}
  startupMark('codex-manager-opened');
  const chatgpt = AgentChatGptAuthentication.new(codex);
  let models = AgentModelResolver.fromAppStore(store, credentials).withChatgpt(chatgpt).withContextMetadata(app);
  app.manage('WordExplanationManager', new WordExplanationManager(store.modelTransforms()));
  if (process.platform !== 'win32') {const hookSettings = HookConsentService.fromAppStore(store); models = models.withNativeCompactionHooks(hookSettings); app.manage('HookConsentService', hookSettings);}
  let docling; try {docling = await DoclingServiceManager.fromApp(app);} catch (cause) {throw String(cause);}
  startupMark('docling-manager-opened');
  if (!store.installDoclingPreparation(DoclingPreparation.new(docling))) throw 'Docling preparation already initialized';
  const startupStore = store.clone(), startupDocling = docling;
  const content = new ContentGcManager(); resources.startBackground(()=>scheduleStartupMaintenance(store.clone(), content.clone()));
  resources.startBackground(() => runtime.catalog.scheduleManagedCollect());
  resources.startBackground(() => scheduleEngineIdleWarmup(message => app.report(message)));
  resources.startBackground(() => schedulePluginBackendWorkerPrewarm());
  if (process.platform !== 'win32') resources.startBackground(()=>scheduleObjectRecovery(store.clone()));
  app.manage('NoteExportAssetReader', NoteExportAssetReader.forStore(store));
  app.manage('AppStore', store); app.manage('AgentSessionService', sessions);
  app.manage('SqliteConversationCatalog', SqliteConversationCatalog.fromAppStore(startupStore));
  app.manage('WorkspaceSubmissionService', WorkspaceSubmissionService.fromAppStore(startupStore).withModelResolver(models));
  app.manage('AgentModelResolver', models); app.manage('AgentChatGptAuthentication', chatgpt);
  const embedding = new EmbeddingAccess(credentials);
  runtime.pluginData.setEmbeddingAccess(embedding);
  app.manage('EmbeddingAccess', embedding); app.manage('JsonCredentialStore', credentials);
  app.manage('CodexAppServerManager', codex); app.manage('DoclingServiceManager', docling);
  app.manage('AiRunManager', new AiRunManager());
  app.manage('ContentGcManager', content);
  app.manage('NoteTransferManager', new NoteTransferManager());
  app.manage('NoteAssetManager', new NoteAssetManager()); app.manage('NoteExportJobs', new NoteExportJobs());
  const dictionary = DictionaryManager.fromApp(app);
  resources.startBackground(() => dictionary.createShutdownDisposable());
  app.manage('DictionaryManager', dictionary);
  scheduleStartupService(startupStore, startupDocling);
  startupMark('setup-complete');
  if (DEBUG_ASSERTIONS && DEVELOPMENT_DATA) await platform.startDevelopmentApiHost(app);
}
