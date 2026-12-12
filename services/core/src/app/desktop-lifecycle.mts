// Original save-gated quit/reopen coordinator. Electron assembly supplies the actual platform/menu/window inputs.
import type {AgentSessionService} from '../agent/service.mts';
import type {PluginDataService} from '../plugin-data/service.mts';
import type {BrowserConnector} from '../browser-connector/index.mts';
import type {AppStore} from '../storage/index.mts';
import {DataError} from '../data-interface/error.mts';
import {StorageError} from '../storage/error.mts';
import {OwnedTask} from '../runtime-plugins/native/owned-task.mts';
import {closeCpuWorkers} from '@research-assistant/node-runtime/cpu-worker';
import {DataRuntimeError} from '@research-assistant/data-runtime';
export {installTerminationGuard} from './desktop-lifecycle/macos-termination.mts';
import {APP_QUIT_REQUEST_EVENT} from './desktop-lifecycle/events.mts';
export {APP_QUIT_REQUEST_EVENT} from './desktop-lifecycle/events.mts';
export interface QuitWindow{emit(event:string,payload:null):void|Promise<void>;show():void|Promise<void>;focus():void|Promise<void>}
export interface QuitPlatform{prepareDatabaseShutdown?():Promise<void>;emit(event:string,payload:null):void|Promise<void>;mainWindow():QuitWindow|null;exit(code:number):void;report(message:string):void}
/** Quit consumes the existing shutdown operations, without service internals. */
export interface QuitOwners{pluginData?:Pick<PluginDataService,'shutdown'>;sessions:{shutdown:OmitThisParameter<AgentSessionService['shutdown']>};browserConnector:Pick<BrowserConnector,'shutdown'>;store:Pick<AppStore,'sharedAgentConnection'>}
export {installQuitMenu} from './desktop-lifecycle/menu.mts';
export function shouldDeferExit(code:number|null){return code===null;}
export function shouldRestoreMainWindow(hasVisibleWindows:boolean){return!hasVisibleWindows;}
function recoverableProjectionIo(cause: unknown): boolean {
  const pending: unknown[] = [cause], seen = new Set<object>();
  while (pending.length !== 0) {
    const value = pending.pop();
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    const candidate = value as {readonly code?: unknown; readonly message?: unknown; readonly underlyingCode?: unknown;
      readonly cause?: unknown; readonly original?: unknown};
    if (candidate.code === 'data_projection_failed'
      && typeof candidate.message === 'string'
      && /^data_projection_failed state(?: |$)/u.test(candidate.message)
      && typeof candidate.underlyingCode === 'string'
      && candidate.underlyingCode.startsWith('SQLITE_IOERR')) return true;
    if (candidate.cause !== undefined) pending.push(candidate.cause);
    if (candidate.original !== undefined) pending.push(candidate.original);
    if (value instanceof AggregateError) pending.push(...value.errors);
  }
  return false;
}
function recoveryClosed(cause: DataError): boolean {
  if (cause.kind !== 'Admission') return false;
  if (cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required') return true;
  // A projection can fail while reading or materializing the current SQL
  // state with a SQLite I/O error. Database.close() has already confirmed the
  // physical SQL/log close before returning this direct Admission error, so
  // the durable log remains available for the next startup to replay. Keep
  // the diagnostic visible, but do not strand the user behind a retry-only
  // quit gate once both paired handles are closed.
  return recoverableProjectionIo(cause);
}
export interface ConfirmAppQuitOptions {
  readonly stageTimeoutMs?: number;
}

const DEFAULT_QUIT_STAGE_TIMEOUT_MS = 8_000;

async function runBoundedStage(label: string, action: () => Promise<void>, timeoutMs: number, report: (message: string) => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const work = action();
  // Prevent unhandled rejection if the underlying promise rejects after timeout.
  void work.catch(() => undefined);
  try {
    await Promise.race([
      work,
      new Promise<void>(resolve => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (timedOut) {
    try {report(`退出清理阶段超时（${label}，已超过 ${timeoutMs}ms），将继续安全关闭数据库。`);} catch {}
  }
}

export async function confirmAppQuit(platform:QuitPlatform,owners:QuitOwners,options?:ConfirmAppQuitOptions){
  const stageTimeoutMs = options?.stageTimeoutMs ?? DEFAULT_QUIT_STAGE_TIMEOUT_MS;
  let recoverableFailure = false;
  const tolerateProjectionIo = async (label: string, action: () => Promise<void>, failure: (cause: unknown) => unknown): Promise<void> => {
    try {await runBoundedStage(label, action, stageTimeoutMs, message => platform.report(message));}
    catch (cause) {if (recoverableProjectionIo(cause)) {recoverableFailure = true; return;} throw failure(cause);}
  };
  await tolerateProjectionIo('sessions.shutdown', () => owners.sessions.shutdown(), () => 'Agent 会话尚未完成保存，请稍后重试退出。');
  // Plugin operations hold the connection; they settle before it closes.
  if (owners.pluginData !== undefined) await tolerateProjectionIo('pluginData.shutdown', () => owners.pluginData!.shutdown(), cause => String(cause));
  await tolerateProjectionIo('browserConnector.shutdown', () => owners.browserConnector.shutdown(), cause => cause);
  if (platform.prepareDatabaseShutdown !== undefined) await tolerateProjectionIo('prepareDatabaseShutdown', () => platform.prepareDatabaseShutdown!(), cause => cause);
  // Core owns the shared serializable CPU producer. Join it before releasing
  // the database owner so a started hash/parse task cannot outlive the app.
  await runBoundedStage('closeCpuWorkers', () => closeCpuWorkers(), stageTimeoutMs, message => platform.report(message));
  const database=owners.store.sharedAgentConnection(),task=new OwnedTask(async()=>{try{await database.close();return{Ok:undefined} as const;}catch(cause){if(cause instanceof DataError||cause instanceof StorageError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch(cause){throw`DATA_SHUTDOWN_WORKER: ${cause}`;}if('Err'in result){
    // Database.close() closes the known SQL/log pair even when the coordinator
    // was already fenced for recovery. No database work remains admissible, so
    // leave the process and let the next startup replay the durable suffix.
    // Other close failures retain the original stop gate.
    if (result.Err instanceof DataError && recoveryClosed(result.Err)) {
      const message = recoverableProjectionIo(result.Err)
        ? '数据库关闭时遇到可恢复的 SQLite I/O 错误；应用将退出并在下次启动时检查和恢复。'
        : '数据库已安全关闭，但上次操作需要恢复；应用将退出并在下次启动时恢复。';
      try {platform.report(message);} catch {}
      platform.exit(0); return;
    }
    throw result.Err.toString();
  }
  if (recoverableFailure) {
    try {platform.report('退出期间遇到可恢复的 SQLite I/O 错误；应用将退出并在下次启动时检查和恢复。');} catch {}
  }
  platform.exit(0);
}
export type RunEvent={kind:'ExitRequested';code:number|null;preventExit():void}|{kind:'Reopen';hasVisibleWindows:boolean}|{kind:'Other'};
export async function handleRunEvent(platform:QuitPlatform,event:RunEvent){if(event.kind==='ExitRequested'&&shouldDeferExit(event.code)){event.preventExit();try{await platform.emit(APP_QUIT_REQUEST_EVENT,null);}catch{}return;}if(process.platform==='darwin'&&event.kind==='Reopen'&&shouldRestoreMainWindow(event.hasVisibleWindows)){const window=platform.mainWindow();if(window!==null){try{await window.show();}catch{}try{await window.focus();}catch{}}}}
