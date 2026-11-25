// Original save-gated quit/reopen coordinator. Electron assembly supplies the actual platform/menu/window inputs.
import type {AgentSessionService} from '../agent/service.mts';
import type {NativePreviewService} from '../runtime-plugins/native/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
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
export interface QuitOwners{sessions:{shutdown:OmitThisParameter<AgentSessionService['shutdown']>};nativePreview:Pick<NativePreviewService,'shutdown'>;literatureTrace:Pick<LiteratureTraceService,'shutdown'>;browserConnector:Pick<BrowserConnector,'shutdown'>;store:Pick<AppStore,'sharedAgentConnection'>}
export {installQuitMenu} from './desktop-lifecycle/menu.mts';
export function shouldDeferExit(code:number|null){return code===null;}
export function shouldRestoreMainWindow(hasVisibleWindows:boolean){return!hasVisibleWindows;}
function recoveryClosed(cause: DataError): boolean {
  if (cause.kind !== 'Admission' || !(cause.cause instanceof DataRuntimeError)) return false;
  if (cause.cause.code === 'data_recovery_required') return true;
  // A projection can fail while reading or materializing the current SQL
  // state with a SQLite I/O error. Database.close() has already confirmed the
  // physical SQL/log close before returning this direct Admission error, so
  // the durable log remains available for the next startup to replay. Keep
  // the diagnostic visible, but do not strand the user behind a retry-only
  // quit gate once both paired handles are closed.
  return cause.cause.code === 'data_projection_failed'
    && /^data_projection_failed state(?: |$)/u.test(cause.cause.message)
    && cause.cause.underlyingCode?.startsWith('SQLITE_IOERR') === true;
}
export async function confirmAppQuit(platform:QuitPlatform,owners:QuitOwners){try{await owners.sessions.shutdown();}catch{throw'Agent 会话尚未完成保存，请稍后重试退出。';}try{await owners.nativePreview.shutdown();}catch(cause){throw String(cause);}try{await owners.literatureTrace.shutdown();}catch(cause){throw String(cause);}await owners.browserConnector.shutdown();await platform.prepareDatabaseShutdown?.();
  // Core owns the shared serializable CPU producer. Join it before releasing
  // the database owner so a started hash/parse task cannot outlive the app.
  await closeCpuWorkers();
  const database=owners.store.sharedAgentConnection(),task=new OwnedTask(async()=>{try{await database.close();return{Ok:undefined} as const;}catch(cause){if(cause instanceof DataError||cause instanceof StorageError)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch(cause){throw`DATA_SHUTDOWN_WORKER: ${cause}`;}if('Err'in result){
    // Database.close() closes the known SQL/log pair even when the coordinator
    // was already fenced for recovery. No database work remains admissible, so
    // leave the process and let the next startup replay the durable suffix.
    // Other close failures retain the original stop gate.
    if (result.Err instanceof DataError && recoveryClosed(result.Err)) {
      const message = result.Err.cause instanceof DataRuntimeError && result.Err.cause.code === 'data_projection_failed'
        ? '数据库关闭时遇到可恢复的 SQLite I/O 错误；应用将退出并在下次启动时检查和恢复。'
        : '数据库已安全关闭，但上次操作需要恢复；应用将退出并在下次启动时恢复。';
      try {platform.report(message);} catch {}
      platform.exit(0); return;
    }
    throw result.Err.toString();
  }platform.exit(0);}
export type RunEvent={kind:'ExitRequested';code:number|null;preventExit():void}|{kind:'Reopen';hasVisibleWindows:boolean}|{kind:'Other'};
export async function handleRunEvent(platform:QuitPlatform,event:RunEvent){if(event.kind==='ExitRequested'&&shouldDeferExit(event.code)){event.preventExit();try{await platform.emit(APP_QUIT_REQUEST_EVENT,null);}catch{}return;}if(process.platform==='darwin'&&event.kind==='Reopen'&&shouldRestoreMainWindow(event.hasVisibleWindows)){const window=platform.mainWindow();if(window!==null){try{await window.show();}catch{}try{await window.focus();}catch{}}}}
