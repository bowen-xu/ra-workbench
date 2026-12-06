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
import {validateRequiredEngine} from '../semantic-engine/index.mts';
import {ApplicationUpdate} from '../application-update.mts';
import {installDefaults} from '../agent/skills/bundled.mts';
import {SqliteSteeringStore} from '../agent/repository/steering.mts';
import {markMissingOnStartup} from '../agent/repository/git-workspaces/startup.mts';
import {recoverOnStartup} from '../agent/repository/subtasks.mts';
import {cleanupExpiredAgentCompileResults} from '../agent/compile-result-commands.mts';
import {AgentSessionService} from '../agent/service.mts';
import {syncPluginMcpServers} from '../agent/plugin-mcp-sync.mts';
import {SqliteConversationCatalog} from '../agent/repository/catalog.mts';
import {WritingSubmissionService} from '../agent/writing-submission.mts';
import {AgentChatGptAuthentication} from '../agent/authentication/index.mts';
import {HookConsentService} from '../agent/compaction-hook-commands.mts';
import {scheduleObjectRecovery} from '../agent/writing-submission/workspace.mts';
import {JsonCredentialStore, CodexAppServerManager, AgentModelResolver, EmbeddingAccess, AiRunManager} from '../ai/index.mts';
import {WordExplanationManager} from '../ai/word-explanation.mts';
import {DoclingServiceManager, DoclingPreparation, scheduleStartupService} from '../docling/index.mts';
import {ContentGcManager, scheduleStartupMaintenance} from '../content/index.mts';
import {NoteExportAssetReader, NoteIndexManager, NoteTransferManager, NoteAssetManager} from '../notes/index.mts';
import {NoteExportJobs} from '../note-export/index.mts';
import {CompileManager} from '../compile-activity.mts';
import {PaperAnalysisWorkflowManager} from '../runtime-plugins/literature-analysis/manager.mts';
import {SemanticIndexManager} from '../runtime-plugins/literature-index/manager.mts';
import {ConceptRetrievalManager} from '../runtime-plugins/literature-retrieval/manager.mts';
import {ResearchExportManager} from '../runtime-plugins/literature-export/manager.mts';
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
  await app.run(handleRunEvent);
}
async function setup(platform: DesktopBootstrapPlatform, app: StartupApplication, runtime: runtimePlugins.RuntimeComposition, resources: BootstrapResources): Promise<void> {
  app.manage('BootstrapResources',resources);
  if (DEBUG_ASSERTIONS && DEVELOPMENT_DATA) await platform.createDevelopmentWindow(app);
  if (process.platform === 'darwin') {await platform.installTerminationGuard(app); await platform.installQuitMenu(app);}
  await platform.installOfficialUpdater(app);
  startupMark('platform-installed');
  app.manage('ApplicationUpdate', new ApplicationUpdate());
  await runtimePlugins.attachBundledPackages(runtime);
  startupMark('bundled-packages-attached');
  try {await validateRequiredEngine();} catch (cause) {throw String(cause);}
  startupMark('semantic-engine-validated');
  let store: AppStore;
  try {store = await resources.openStore(app, await runtimePlugins.attachPluginData(runtime, await runtimePlugins.attachNoteTrace(runtime, sources())));} catch (cause) {throw String(cause);}
  runtime.pluginData.attach(store);
  startupMark('store-opened');
  store = await runtimePlugins.attachWritingContext(runtime, store);
  startupMark('writing-context-attached');
  app.manage('BrowserConnector', await startBrowserCapture(app, store.clone()));
  startupMark('browser-capture-started');
  try {await installDefaults(store.agentConfigurationDirectory());} catch (cause) {throw `无法初始化应用内置技能：${cause}`;}
  startupMark('defaults-installed');
  try {await SqliteSteeringStore.reconcileStartup(store);} catch (cause) {throw `Agent steering startup reconciliation failed: ${cause}`;}
  startupMark('steering-reconciled');
  // Connection acquisition failure is ignored as in the original two independent if-let branches.
  let guard; try {guard = await store.connection();} catch {/* Original optional connection. */}
  if (guard !== undefined) try {try {await markMissingOnStartup(guard.raw);} catch (cause) {app.report(`Git worktree startup reconciliation failed: ${cause}`);}} finally {await guard.close();}
  guard = undefined; try {guard = await store.connection();} catch {/* Original optional connection. */}
  if (guard !== undefined) try {try {await recoverOnStartup(guard.raw);} catch (cause) {app.report(`Agent child-task startup reconciliation failed: ${cause}`);}} finally {await guard.close();}
  startupMark('startup-reconciliation-finished');
  try {await cleanupExpiredAgentCompileResults(store);} catch {/* Original best-effort cleanup. */}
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
      pluginData: runtime.pluginData, report: message => app.report(message)});
    startupMark('plugin-mcp-synced');
  } catch (cause) {app.report(`插件 MCP 服务器同步失败：${cause instanceof Error ? cause.message : String(cause)}`);}
  let codex; try {codex = await CodexAppServerManager.fromApp(app);} catch (cause) {throw String(cause);}
  startupMark('codex-manager-opened');
  const chatgpt = AgentChatGptAuthentication.new(codex);
  let models = AgentModelResolver.fromAppStore(store, credentials).withChatgpt(chatgpt).withContextMetadata(app);
  app.manage('WordExplanationManager', new WordExplanationManager());
  if (process.platform !== 'win32') {const hookSettings = HookConsentService.fromAppStore(store); if (process.platform === 'darwin') models = models.withNativeCompactionHooks(hookSettings); app.manage('HookConsentService', hookSettings);}
  let docling; try {docling = await DoclingServiceManager.fromApp(app);} catch (cause) {throw String(cause);}
  startupMark('docling-manager-opened');
  if (!store.installDoclingPreparation(DoclingPreparation.new(docling))) throw 'Docling preparation already initialized';
  const startupStore = store.clone(), startupDocling = docling;
  try {await runtimePlugins.purgeExpiredTrashOnStartup(runtime, store);} catch (cause) {app.report(`回收站到期清理失败：${cause}`);}
  startupMark('trash-purge-finished');
  const content = new ContentGcManager(); resources.startBackground(()=>scheduleStartupMaintenance(store.clone(), content.clone()));
  if (process.platform !== 'win32') resources.startBackground(()=>scheduleObjectRecovery(store.clone()));
  app.manage('NoteExportAssetReader', NoteExportAssetReader.forStore(store));
  app.manage('AppStore', store); app.manage('AgentSessionService', sessions);
  app.manage('SqliteConversationCatalog', SqliteConversationCatalog.fromAppStore(startupStore));
  app.manage('WritingSubmissionService', WritingSubmissionService.fromAppStore(startupStore).withModelResolver(models));
  app.manage('AgentModelResolver', models); app.manage('AgentChatGptAuthentication', chatgpt);
  app.manage('EmbeddingAccess', new EmbeddingAccess(credentials)); app.manage('JsonCredentialStore', credentials);
  app.manage('CodexAppServerManager', codex); app.manage('DoclingServiceManager', docling);
  app.manage('AiRunManager', new AiRunManager()); app.manage('PaperAnalysisWorkflowManager', new PaperAnalysisWorkflowManager());
  app.manage('SemanticIndexManager', new SemanticIndexManager()); app.manage('ConceptRetrievalManager', new ConceptRetrievalManager());
  app.manage('ContentGcManager', content); app.manage('CompileManager', new CompileManager());
  app.manage('NoteIndexManager', new NoteIndexManager()); app.manage('NoteTransferManager', new NoteTransferManager());
  app.manage('NoteAssetManager', new NoteAssetManager()); app.manage('NoteExportJobs', new NoteExportJobs());
  app.manage('ResearchExportManager', new ResearchExportManager());
  scheduleStartupService(startupStore, startupDocling);
  startupMark('setup-complete');
  if (DEBUG_ASSERTIONS && DEVELOPMENT_DATA) await platform.startDevelopmentApiHost(app);
}
